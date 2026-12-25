// Supabase Edge Function: cleanup-cloudinary
//
// OPTIONAL — only needed if you want deleting old messages to also delete the
// Cloudinary assets they point to. The default `supabase_setup.sql` pg_cron job
// removes database rows only.
//
// What it does:
//   1. Authenticates the caller with the CRON_SECRET bearer token.
//   2. Loads messages older than 30 days.
//   3. Parses the Cloudinary public_id out of each `media_url` and destroys the
//      asset through the Cloudinary Admin/Upload API (signed with API secret).
//   4. Deletes the message rows whose assets were removed (or already gone).
//
// Required function secrets:
//   supabase secrets set \
//     CLOUDINARY_CLOUD_NAME=your_cloud_name \
//     CLOUDINARY_API_KEY=123456789012345 \
//     CLOUDINARY_API_SECRET=your_api_secret \
//     CRON_SECRET=a-long-random-string
//
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected automatically by the
// Edge Runtime. Deploy with:
//   supabase functions deploy cleanup-cloudinary --no-verify-jwt
// (`--no-verify-jwt` lets pg_cron call it with our own CRON_SECRET instead of a
// user JWT. The function rejects any request without the right secret.)

import { createClient } from 'npm:@supabase/supabase-js@2';

const BATCH_SIZE = 500;
const MAX_BATCHES_PER_RUN = 10; // at most 5,000 messages per invocation
const RETENTION_DAYS = 30;

const CLOUDINARY_CLOUD_NAME = Deno.env.get('CLOUDINARY_CLOUD_NAME') ?? '';
const CLOUDINARY_API_KEY = Deno.env.get('CLOUDINARY_API_KEY') ?? '';
const CLOUDINARY_API_SECRET = Deno.env.get('CLOUDINARY_API_SECRET') ?? '';
const CRON_SECRET = Deno.env.get('CRON_SECRET') ?? '';
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

type MessageRow = {
  id: string;
  media_url: string | null;
  media_type: 'image' | 'video' | null;
};

type CloudinaryTarget = {
  resourceType: 'image' | 'video';
  /** Candidate public_ids to try (videos may or may not include the extension). */
  candidates: string[];
};

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function isAuthorized(request: Request): boolean {
  if (!CRON_SECRET) return false;
  const header = request.headers.get('Authorization') ?? '';
  return header === `Bearer ${CRON_SECRET}`;
}

/**
 * Extracts the Cloudinary resource type and public_id from a delivery URL.
 *
 * Example:
 *   https://res.cloudinary.com/demo/image/upload/v1700000000/chat-media/abc123.jpg
 *   -> { resourceType: 'image', candidates: ['chat-media/abc123'] }
 */
function parseCloudinaryTarget(mediaUrl: string, mediaType: string | null): CloudinaryTarget | null {
  try {
    const url = new URL(mediaUrl);
    if (url.hostname !== 'res.cloudinary.com') return null;

    const segments = url.pathname.split('/').filter(Boolean);
    if (segments.length < 4) return null;

    const resourceType = segments[1];
    if (resourceType !== 'image' && resourceType !== 'video') return null;
    if (mediaType === 'image' && resourceType !== 'image') return null;
    if (mediaType === 'video' && resourceType !== 'video') return null;

    const uploadIndex = segments.indexOf('upload');
    if (uploadIndex < 0) return null;

    const afterUpload = segments.slice(uploadIndex + 1).filter((segment) => {
      // Skip version segments (v1234567890) and transformation components.
      if (/^v\d+$/.test(segment)) return false;
      if (segment.includes(',')) return false;
      if (/^[a-z]{1,3}_[^/]+$/.test(segment)) return false;
      return true;
    });

    if (afterUpload.length === 0) return null;
    const path = afterUpload.join('/');
    const lastSlash = path.lastIndexOf('/');
    const lastDot = path.lastIndexOf('.');
    const hasExtension = lastDot > lastSlash;
    const withoutExtension = hasExtension ? path.slice(0, lastDot) : path;

    // Cloudinary public_ids do not include the file extension. Keep the other
    // form as a fallback for older assets / destroy-API edge cases.
    const candidates =
      resourceType === 'video'
        ? hasExtension
          ? [withoutExtension, path]
          : [path]
        : [withoutExtension];

    return { resourceType, candidates };
  } catch {
    return null;
  }
}

async function sha1Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-1', bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

async function destroyCloudinaryAsset(
  resourceType: 'image' | 'video',
  publicId: string,
): Promise<'ok' | 'not_found'> {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const invalidate = 'true';

  // Cloudinary signature: SHA-1 of alphabetically sorted params + API secret.
  // `api_key`, `file`, `cloud_name`, `resource_type` and `signature` are not signed.
  const toSign = `invalidate=${invalidate}&public_id=${publicId}&timestamp=${timestamp}`;
  const signature = await sha1Hex(`${toSign}${CLOUDINARY_API_SECRET}`);

  const body = new URLSearchParams({
    public_id: publicId,
    api_key: CLOUDINARY_API_KEY,
    timestamp,
    invalidate,
    signature,
  });

  const response = await fetch(
    `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/${resourceType}/destroy`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    },
  );

  const payload = (await response.json().catch(() => ({}))) as { result?: string; error?: { message?: string } };
  if (!response.ok) {
    throw new Error(payload.error?.message ?? `Cloudinary destroy failed (HTTP ${response.status})`);
  }
  if (payload.result === 'ok' || payload.result === 'not found') {
    return payload.result === 'ok' ? 'ok' : 'not_found';
  }
  throw new Error(`Unexpected Cloudinary destroy result: ${JSON.stringify(payload)}`);
}

async function deleteMediaAsset(row: MessageRow): Promise<'ok' | 'not_found' | 'skipped'> {
  if (!row.media_url) return 'skipped';
  const target = parseCloudinaryTarget(row.media_url, row.media_type);
  if (!target) return 'skipped'; // Unknown URL format — do not block row deletion forever.

  let lastError: unknown = null;
  for (const publicId of target.candidates) {
    try {
      return await destroyCloudinaryAsset(target.resourceType, publicId);
    } catch (error) {
      lastError = error;
      // Try the next candidate (only videos have more than one).
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Cloudinary destroy failed');
}

Deno.serve(async (request) => {
  if (request.method !== 'POST' && request.method !== 'GET') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  if (!isAuthorized(request)) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }

  if (
    !SUPABASE_URL ||
    !SUPABASE_SERVICE_ROLE_KEY ||
    !CLOUDINARY_CLOUD_NAME ||
    !CLOUDINARY_API_KEY ||
    !CLOUDINARY_API_SECRET
  ) {
    return jsonResponse({ error: 'Function secrets are not fully configured.' }, 500);
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();

  const summary = {
    cutoff,
    batches: 0,
    messagesDeleted: 0,
    assetsDeleted: 0,
    assetsAlreadyGone: 0,
    assetsFailed: 0,
    skippedMedia: 0,
  };

  for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch += 1) {
    const { data, error } = await supabase
      .from('messages')
      .select('id, media_url, media_type')
      .lt('created_at', cutoff)
      .order('created_at', { ascending: true })
      .limit(BATCH_SIZE);

    if (error) {
      return jsonResponse({ error: `Failed to load messages: ${error.message}`, ...summary }, 500);
    }

    const rows = (data ?? []) as MessageRow[];
    if (rows.length === 0) break;
    summary.batches += 1;

    const deletableIds: string[] = [];

    for (const row of rows) {
      if (!row.media_url) {
        deletableIds.push(row.id);
        continue;
      }

      try {
        const result = await deleteMediaAsset(row);
        if (result === 'ok') {
          summary.assetsDeleted += 1;
        } else if (result === 'not_found') {
          summary.assetsAlreadyGone += 1;
        } else {
          summary.skippedMedia += 1;
        }
        deletableIds.push(row.id);
      } catch (cleanupError) {
        summary.assetsFailed += 1;
        console.error(`[cleanup-cloudinary] Failed for message ${row.id}:`, cleanupError);
        // Leave this row in the table so a later run can retry.
      }
    }

    if (deletableIds.length > 0) {
      const { error: deleteError, count } = await supabase
        .from('messages')
        .delete({ count: 'exact' })
        .in('id', deletableIds);

      if (deleteError) {
        return jsonResponse({ error: `Failed to delete messages: ${deleteError.message}`, ...summary }, 500);
      }
      summary.messagesDeleted += count ?? deletableIds.length;
    }

    if (rows.length < BATCH_SIZE) break;
  }

  return jsonResponse({ ok: true, ...summary });
});
