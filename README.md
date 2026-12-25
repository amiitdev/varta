# Expo Chat — Free Real-Time 1-on-1 Chat App

A complete, runnable 1-on-1 chat + calling app built with **Expo SDK 58**, **React Native**, **TypeScript**, and **Expo Router**, using only free tiers:

- **Supabase** — Auth (email/password), Postgres (RLS-enforced), Realtime (`postgres_changes`), and Edge Functions
- **Cloudinary** — direct unsigned uploads from the device (`POST /v1_1/<cloud_name>/auto/upload`)
- **LiveKit Cloud** — free-tier voice and video calls (tokens are minted by a Supabase Edge Function)

There is **no separate backend server** and **Supabase Storage is never used** for chat media. Messages store only the Cloudinary `secure_url` (`media_url`) and `media_type` (`'image' | 'video'`).

---

## Features

- Email/password sign in and sign up, with a dedicated "confirm your email" state + resend button
- Auth-state listener and protected route redirects in `app/_layout.tsx`
- User list (every profile except yours) with avatars, last-message previews, and a tappable profile shortcut
- **AMOLED dark theme** — true black `#000000` background, near-black surfaces, high-contrast text and lavender accent
- **Settings tab**: upload/change/remove a profile photo (Cloudinary), edit display name, view account email, and log out
- Responsive layout for compact/large phones, tablets, and web (dynamic paddings, centered content columns, scaling media bubbles, safe-area tab bar)
- Web support ready for testing with one phone: run the app in Expo Go on the phone and sign in with a second account at `http://localhost:8081` in a browser
- Real-time 1-on-1 chat:
  - Inverted `FlatList` with newest messages at the bottom
  - Paginated history (`50` messages per page) + realtime `INSERT` subscription with **dedupe by message id**
  - Optimistic sending with rollback on failure
  - Text composer, photo/video attachment picker, upload preview and a live upload progress bar
  - Images downloaded to the device cache before rendering (spinner + retry), full-screen viewer modal
  - Inline `expo-video` player with native controls and fullscreen; streams immediately and caches for replays
  - **WhatsApp-style interactions:**
    - Long-press a bubble for a floating emoji reaction bar (👍 ❤️ 😂 😮 😢 🙏) with light haptics, optimistic updates, and reaction pills overlapping the bubble (highlighted when you reacted; tap a pill to toggle, including removing the last reaction key)
    - Delivery ticks on outgoing messages: single gray ✓ (`sent`), double gray ✓✓ (`delivered`), double blue ✓✓ (`read` at `#34B7F1`) — updated live from Realtime `UPDATE` events
    - Read receipts: the Chats list marks incoming messages `delivered` while the app is active; opening a focused ChatScreen in the foreground batch-marks that room's incoming messages `read`
    - Zero-DB **"typing…" / Online** header status using Supabase Realtime Presence + Broadcast on the room channel (2-second typing debounce, immediate stop on send)
    - Edit your own text messages within 15 minutes from the long-press menu: prefilled composer + "Editing message" banner, with an italic "Edited" tag next to the timestamp
    - Delete for Everyone soft-deletes the message for both participants (media cleared, reply/reaction UI hidden) and propagates via Realtime; Delete for Me hides it locally in your profile metadata
- **Voice & video calling (v1.0.0)** — tap the phone or camera icon in a chat header:
  - Global incoming-call screen with caller avatar/name, repeating vibration, Accept and Decline
  - Call state machine (`calls` table + RLS + `transition_call` RPC): ringing, accepted, declined, busy, cancelled, missed, ended
  - LiveKit Cloud WebRTC call screen with live duration timer, mute/unmute, camera on/off, speaker toggle (native) and local PiP preview
  - 45-second ring timeout, auto-decline while busy, remote hang-up handling, Android hardware back ends the call
  - Room-scoped, 2-hour LiveKit tokens are minted by the `livekit-token` Edge Function; the API secret never ships in the app
  - Works in a development/production build (APK) and on web; **not in Expo Go** (LiveKit requires custom native code)
- On-device media limits and compression before upload:
  - Images: ≤ 10 MB, resized to max width 1080 px, JPEG quality 0.7
  - Videos: ≤ 60 seconds, ≤ 50 MB
- Modern `expo-file-system` cache (`Paths.cache`, `Directory`, `File`) keyed by a hash of the remote URL, with size caps, age expiry, and eviction
- Strict Row Level Security: users only see their own conversations and can only send as themselves
- `pg_cron` retention job deleting messages older than 30 days
- Optional `pg_cron` + `pg_net` → Edge Function workflow that also deletes the matching Cloudinary assets

---

## Project structure

```
expo-chat-app/
├── app/
│   ├── _layout.tsx                 # Auth listener + protected redirects + startup cache cleanup
│   ├── index.tsx                   # Landing/loading route (guard redirects from here)
│   ├── (auth)/
│   │   ├── _layout.tsx
│   │   └── login.tsx               # Email/password login + signup + email-confirmation state
│   ├── (tabs)/
│   │   ├── _layout.tsx             # Bottom tabs (Chats + Settings)
│   │   ├── index.tsx               # User list, avatars, profile shortcut
│   │   └── settings.tsx            # Profile photo/name, AMOLED theme info, logout
│   ├── chat/
│   │   └── [userId].tsx            # Conversation screen, call buttons, composer, reactions, read receipts
│   └── call/
│       └── [callId].tsx            # LiveKit voice/video call screen, controls, timer, status handling
├── components/
│   ├── Avatar.tsx                  # Remote avatar photo with initials fallback
│   ├── CallVideoView.tsx           # Native LiveKit video surface (+ .web.tsx DOM video surface)
│   ├── MessageBubble.tsx           # Bubble, ticks, edited tag, reaction pills, cached image/video
│   ├── ReactionBar.tsx             # Floating emoji picker bar + compact reaction count pills
│   └── ToastHost.tsx
├── lib/
│   ├── alert.ts                    # Cross-platform alert/confirm (works on web)
│   ├── CallContext.tsx             # Global incoming-call inbox modal + call actions
│   ├── calls.ts                    # Call creation, state transitions, token fetch, formatting
│   ├── chatService.ts              # Reactions/RPCs, read receipts, edit/delete, room channel hooks
│   ├── cloudinary.ts               # Compression, validation, uploadMediaToCloudinary() with progress
│   ├── format.ts                   # Display helpers (names, initials, times, byte sizes)
│   ├── haptics.ts                  # Light impact haptic helper (expo-haptics)
│   ├── layout.ts                   # Responsive breakpoints/padding helper
│   ├── livekitAudio.ts             # Native LiveKit globals + audio session/speaker routing (+ .web.ts)
│   ├── mediaCache.ts               # getCachedMediaUri(), eviction, cleanupMediaCache()
│   ├── supabase.ts                 # Supabase client (AsyncStorage session, URL polyfills)
│   ├── theme.ts                    # AMOLED dark palette / radii
│   └── types.ts                    # Profile, Message, ReactionMap, MessageStatus, PickedAttachment, ...
├── supabase/
│   └── functions/
│       └── cleanup-cloudinary/
│           └── index.ts            # Optional Edge Function (see "Optional" section)
├── supabase_calls_migration.sql    # Calling: calls table, RLS, transition RPC, Realtime + app_config
├── supabase_setup.sql              # Tables, triggers, base RLS, realtime publication, pg_cron job
├── supabase_features_migration.sql # Reactions, read receipts, edits, update policy + RPCs
├── supabase_optional_cloudinary_cleanup.sql  # Optional pg_net cron for Cloudinary cleanup
├── app.json                        # Permissions + config plugins
├── package.json
├── tsconfig.json
├── .env.example
└── README.md
```

---

## Setup checklist

### 1. Prerequisites

- Node.js 20+ and npm
- The **Expo Go** app on your Android/iOS device (the version matching SDK 58)
- A free [Supabase](https://supabase.com) account
- A free [Cloudinary](https://cloudinary.com) account

### 2. Create the Supabase project and run the SQL

1. Create a new project at [database.new](https://database.new) and wait for it to finish provisioning.
2. Open **Project Settings → API** (or **Connect**) and copy:
   - **Project URL** → `EXPO_PUBLIC_SUPABASE_URL`
   - **anon/publishable key** → `EXPO_PUBLIC_SUPABASE_ANON_KEY`
   - Never put the `service_role` key in the app.
3. Open **SQL Editor → New query**, paste the whole contents of [`supabase_setup.sql`](./supabase_setup.sql), and **Run** it.
   - It is safe to re-run.
   - **Enable `pg_cron` first** if you want the 30-day purge scheduled on the first run (see step 5).
4. **Run the features migration** (required for reactions, read receipts, editing, and Delete for Everyone):
   - Open **SQL Editor → New query**, paste the whole contents of [`supabase_features_migration.sql`](./supabase_features_migration.sql), and **Run** it. It is idempotent and also adds the missing `reply_to_id` column to older projects.
   - It adds `reactions`, `status`, `read_at`, `is_edited`, `edited_at`; creates `toggle_message_reaction`, `mark_messages_delivered`, `mark_messages_read`; installs the sender `UPDATE` policy + guarded-column trigger; sets `REPLICA IDENTITY FULL` so Realtime delivers full `UPDATE` rows.
5. The base script creates:
   - `public.profiles` + an auto-create trigger on `auth.users` (`SECURITY DEFINER`, `SET search_path = public`) + a backfill for existing users
   - `public.messages` with check constraints and indexes for both conversation directions + `created_at`
   - Strict RLS:
     - `profiles` SELECT for authenticated users; UPDATE/INSERT only your own row
     - `messages` SELECT only when `sender_id = auth.uid() OR receiver_id = auth.uid()`
     - `messages` INSERT only when `auth.uid() = sender_id` (and `sender_id <> receiver_id`)
     - No UPDATE/DELETE policies in the base script (the features migration adds the sender update policy and read/reaction RPCs)
   - An idempotent `ALTER PUBLICATION supabase_realtime ADD TABLE public.messages`
   - A `pg_cron` job `purge-old-messages` running daily at 03:00 UTC that deletes messages older than 30 days

### 3. Enable Email Auth (and handle email confirmation)

1. Go to **Authentication → Providers → Email** and make sure **Enable Email provider** is on.
2. Choose one of:
   - **Development (easiest):** Authentication → Providers → Email → turn **Confirm email** *off*. Signup returns a session immediately and the app jumps straight to the chat list.
   - **Email confirmation on:** keep **Confirm email** on and configure **custom SMTP** (Authentication → Emails → SMTP Settings, e.g. Resend, Brevo, Mailgun). Supabase's built-in SMTP is heavily rate-limited (a few emails per hour) and only delivers to project team members, so it is not suitable for real users.
3. When confirmation is on, `app/(auth)/login.tsx` shows a **"Confirm your email"** panel after signup with a **Resend confirmation email** button. The user confirms via the link in their browser, returns to the app, and signs in.
   - The Supabase client is configured with `detectSessionInUrl: false`; confirmation links are not deep-linked into the app. Disabling confirmation for local development avoids this extra step entirely.

### 4. Enable Realtime

- Realtime is on by default in Supabase projects; the SQL script adds `messages` to the `supabase_realtime` publication idempotently.
- To verify: **Database → Publications** (or **Database → Replication**) → `supabase_realtime` should list `public.messages`.
- Realtime respects RLS: subscribers only receive `INSERT` events for rows they are allowed to `SELECT`. The chat screen subscribes to:
  - `receiver_id=eq.<me>` (incoming messages, filtered to this peer in code)
  - `sender_id=eq.<me>` (your own sends, so other devices stay in sync)
  - Unfiltered `UPDATE` events on `messages` (filtered client-side to the open room) for reactions, read receipts, edits and soft-deletes; `supabase_features_migration.sql` sets `REPLICA IDENTITY FULL` so full rows are delivered
  - A Broadcast `typing` event and Presence state on the same room channel (`chat:<id>:<id>`) — typing and online status never touch Postgres
- The Chats list also subscribes to incoming inserts to keep previews fresh and marks messages `delivered` while the app is in the foreground.

### 5. Enable `pg_cron` (30-day message purge)

1. In the Dashboard open **Integrations → Cron** (older dashboards: **Database → Extensions**) and enable **pg_cron**.
2. Re-run the `DO $cron_setup$ ...` block at the bottom of `supabase_setup.sql` (or the whole file again — it is idempotent).
3. Verify the job is active:

   ```sql
   select jobid, jobname, schedule, active
   from cron.job
   where jobname = 'purge-old-messages';
   ```

   You should see `active = true` with schedule `0 3 * * *` (daily at 03:00 UTC). If `pg_cron` was not enabled when the script ran, the block only raised a notice and skipped scheduling.
4. **Important:** this purge deletes database rows only. It does **not** delete the Cloudinary files those messages referenced — see [Free-tier caveats](#free-tier-caveats) and the [optional cleanup section](#optional-automatic-cloudinary-cleanup-pg_cron--pg_net--edge-function).

### 6. Create the Cloudinary unsigned upload preset

1. Sign up / log in at [cloudinary.com](https://cloudinary.com) and note your **Cloud name** (Cloudinary Console → Dashboard / Settings → Upload).
2. Go to **Settings → Upload → Upload presets → Add upload preset** and configure:
   - **Preset name:** e.g. `chat_unsigned` (must match `EXPO_PUBLIC_CLOUDINARY_UPLOAD_PRESET`)
   - **Signing Mode:** **Unsigned**
   - **Asset folder** (new accounts, dynamic folder mode; shown as **Folder** in fixed folder mode): `chat-media` (optional, keeps uploads together). If you also want the folder in the delivery URL, set `public_id_prefix` to `chat-media`.
   - **Allowed formats:** `jpg,jpeg,png,webp,gif,mp4,mov,m4v,webm`
   - **Disallow public ID:** **enabled** (`disallow_public_id: true`) so clients cannot choose/overwrite public IDs; Cloudinary assigns random IDs.
   - **Incoming transformation:**
     - For images: `c_limit,w_1080,q_auto:good` (server-side backstop for the on-device resize)
     - For videos: `c_limit,w_1280,q_auto:eco`
   - **Max file size:** `50000000` (50 MB) as a server-side backstop. (A single preset cannot use different size limits per resource type; the app enforces **10 MB for images** and **50 MB for videos** before uploading.)
3. Save the preset. No API key or API secret is needed in the mobile app for unsigned uploads.

#### Client-side upload limits

- **Images ≤ 10 MB:** checked when picked (`validatePickedMedia`) and again after compression.
- **Videos ≤ 60 s / ≤ 50 MB:** `expo-image-picker` is called with `mediaTypes: ['images', 'videos']` and `videoMaxDuration: 60`; duration and file size are validated before upload.
- **Image compression:** `expo-image-manipulator` resizes to max width 1080 px (no upscaling) and re-encodes as JPEG at quality 0.7 before the upload starts.

#### Abuse risk of public unsigned presets

An unsigned upload preset lets **anyone** who knows your cloud name and preset name upload files to your Cloudinary account without authenticating. The values are embedded in the app bundle, so treat them as public. Risks include:

- Strangers/scripts burning through your monthly **Cloudinary credits** (storage, bandwidth, transformations)
- Uploading content that violates Cloudinary's terms or the law under your account
- Filling your Media Library with junk, or using your account as free file hosting

Mitigations in this project:

- `allowed_formats` restricts accepted file types
- `disallow_public_id` prevents overwriting existing assets
- Incoming transformations cap dimensions/quality and `max_file_size` caps size server-side
- Folder isolation makes monitoring/cleanup easier
- Check **Cloudinary Console → Usage / Reports** periodically and set usage alerts

For production, prefer **signed uploads**: generate the signature on a server/Edge Function (using your API secret, never shipped in the app) or require authentication with **strict/authenticated presets**. The app talks to Cloudinary directly today to stay free and serverless; that trade-off is exactly the unsigned-preset exposure described above.

### 7. Configure environment variables

```bash
cp .env.example .env
```

Fill in `.env`:

```dotenv
EXPO_PUBLIC_SUPABASE_URL=https://your-project-ref.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=your-anon-key
EXPO_PUBLIC_CLOUDINARY_CLOUD_NAME=your_cloud_name
EXPO_PUBLIC_CLOUDINARY_UPLOAD_PRESET=chat_unsigned
```

`EXPO_PUBLIC_*` values are inlined at bundle time — restart Expo with a cleared cache after editing `.env`:

```bash
npx expo start -c
```

### 8. Install and run

```bash
npm install
npx expo start
```

- Press **`a`** to open on a connected Android device/emulator, **`i`** on an iOS simulator (macOS), **`w`** for the browser, or scan the QR code with **Expo Go**. While the dev server is running, the web version is also at `http://localhost:8081`.
- Type-check at any time with `npm run typecheck`.
- To try real-time chat you need **two accounts**: sign in on your phone with one account, then open `http://localhost:8081` on a computer and create/sign in with a second account (or use a friend's phone running Expo Go). Both accounts appear in each other's **Chats** list. On web, dialogs use browser alert/confirm so logout and errors work normally.

All chat/media native modules (image picker, video, file-system, etc.) work in Expo Go SDK 58. **Calling is the exception:** LiveKit needs `@livekit/react-native-webrtc`, so voice/video calls require a development or production build and do not work inside Expo Go.

### 9. Enable voice & video calling (LiveKit Cloud free tier)

1. Run [`supabase_calls_migration.sql`](./supabase_calls_migration.sql) in the SQL Editor. It creates `calls`, RLS policies, the `transition_call` RPC, Realtime publication, the private `app_config` table and a 30-day calls purge.
2. Deploy the token function (keep JWT verification on):

```bash
npx supabase functions deploy livekit-token
```

The function verifies your Supabase session, checks that you belong to the call, and returns a room-scoped LiveKit token valid for 2 hours.

3. Add LiveKit credentials as Edge Function secrets:

```bash
npx supabase secrets set \
  LIVEKIT_URL=wss://<your-project>.livekit.cloud \
  LIVEKIT_API_KEY=<api-key> \
  LIVEKIT_API_SECRET=<api-secret>
```

The function also accepts these values from `public.app_config` (RLS enabled, no policies, `anon`/`authenticated` privileges revoked):

```sql
insert into public.app_config (key, value) values
  ('livekit_url', 'wss://<your-project>.livekit.cloud'),
  ('livekit_api_key', '<api-key>'),
  ('livekit_api_secret', '<api-secret>')
on conflict (key) do update set value = excluded.value, updated_at = now();
```


**How calls behave:** tap the phone or camera icon in a chat header. The callee gets a full-screen incoming card with vibration and Accept/Decline. Ring timeout is 45 s; while busy, new calls are auto-declined. Calls work while the app is open/connected (no push-notification wake-up when the app is killed — that needs FCM/CallKeep and a paid or additional setup). LiveKit Cloud's free Build plan includes 5,000 WebRTC participant-minutes/month (~2,500 one-to-one call minutes), 100 concurrent connections and 50 GB downstream transfer.

**Local release APK (this machine):**

```bash
cd android
JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64 ANDROID_HOME=$HOME/Android/Sdk ./gradlew :app:assembleRelease
# -> android/app/build/outputs/apk/release/app-release.apk
```

Release signing uses `android/keystore.properties` + `android/app/expo-chat-release.keystore` (keep both safe; `android/` is gitignored). Back up the keystore — future updates must be signed with the same key.

---

## How it works

### Auth & routing

- `lib/supabase.ts` creates the Supabase client with `AsyncStorage` session persistence, `autoRefreshToken: true`, `persistSession: true`, and `detectSessionInUrl: false`. It imports `react-native-url-polyfill/auto` and `react-native-get-random-values` (required by Supabase Auth on React Native) and pauses/resumes token refresh with `AppState`.
- `app/_layout.tsx` subscribes to `supabase.auth.onAuthStateChange`, cleans the media cache once at startup, and redirects:
  - unauthenticated users → `/(auth)/login`
  - authenticated users on `(auth)` or the root index → `/(tabs)`

### Realtime + dedupe

- The chat screen loads the newest `50` rows of both conversation directions ordered by `created_at desc` (matching the inverted `FlatList`).
- A Supabase Realtime channel listens for `postgres_changes` `INSERT` events on `public.messages` (once filtered by `receiver_id = me`, once by `sender_id = me`).
- Every insert goes through `mergeMessages()`, which merges into a `Map` keyed by message `id` and re-sorts — so the optimistic bubble, the HTTP response, and the realtime event for the same row never duplicate.
- On `SUBSCRIBED`, the latest page is re-fetched once to catch any row inserted between the initial fetch and the subscription.
- Scrolling to the top (the "end" of the inverted list) loads older pages with a `created_at < oldest` cursor.

### Media pipeline

1. `expo-image-picker` selects one image or video (`mediaTypes: ['images', 'videos']`).
2. `validatePickedMedia()` enforces the client-side limits; a local preview strip appears above the composer.
3. On send, `uploadMediaToCloudinary(uri, type)`:
   - prepares images with `expo-image-manipulator` (max width 1080, JPEG 0.7)
   - uploads via `XMLHttpRequest` to `https://api.cloudinary.com/v1_1/<cloud>/auto/upload` as `FormData` with `upload_preset` and `file`, reporting upload progress
   - returns only `{ url: secure_url, type }`
4. The message row is inserted into `public.messages` with `content`, `media_url`, and `media_type`.
5. Other participant receives it in realtime (RLS-protected).

### Local media cache (`lib/mediaCache.ts`)

- Files live in `<cache>/chat-media/<16-char-hash>.<ext>`, where the hash is derived only from the remote URL (FNV-1a + djb2 → 64 bits, stable per URL).
- **Images:** `CachedImageBubble` calls `getCachedMediaUri(url)`, which downloads with `File.downloadFileAsync` (progress callback supported) and then renders the local `file://` URI. Failure shows a "Tap to retry" state.
- **Videos:** `VideoBubble` streams the remote URL inline right away via `expo-video`. If a cached copy already exists it uses that; otherwise once playback starts it caches the video in the background. Replays/next visits use the local file, and a small "Cached" badge shows when it is available offline.
- **Caps & eviction:**
  - Total cache budget: **250 MB**
  - Video budget: **150 MB**
  - Max age: **14 days** since last download
  - `evictMediaCache()` deletes stale/zero-byte files first, then oldest videos until the video budget fits, then oldest remaining files until the total budget fits. It runs after every download.
- **Cleanup routine:** `cleanupMediaCache()` runs on app start in `app/_layout.tsx`; it removes zero-byte/orphaned files and expired entries and enforces the budgets. A single video larger than the video budget is never kept cached.

---

## Free-tier caveats

### Supabase free project pause (7 days inactivity)

Free Supabase projects **pause after ~7 days without activity** (no database/API/Realtime/Auth requests). While paused, the app cannot sign in or load data; data is retained. Restore it from the Supabase Dashboard with one click (**Restore project**). Open the app (or send a tiny periodic request/keep-alive) at least once a week if you want it to stay online. Free-tier limits on database size, bandwidth, MAUs, and concurrent Realtime connections also apply — check the current Supabase pricing page.

### LiveKit Cloud free tier (calling)

The free **Build** plan is $0/month with **5,000 WebRTC participant-minutes**, **100 concurrent connections** and **50 GB downstream transfer**; AI agents have a separate 1,000-minute allotment. Both people in a 1-on-1 call count toward participant-minutes, so 5,000 participant-minutes ≈ 2,500 call minutes (~41 hours). When the allowance runs out, calls stop until the next month or you upgrade. Self-hosting open-source LiveKit avoids those limits but needs a server, TLS and TURN. Check current pricing on LiveKit's pricing page.

### Cloudinary 25-credit monthly limit

Cloudinary's free plan includes **25 monthly credits**; roughly **1 credit = 1 GB storage, 1 GB bandwidth, or 1,000 transformations** (video processing/storage consumes more — check the current Cloudinary pricing page and **Console → Usage**). Uploads can stop working once credits run out.

### Database purge does **not** delete Cloudinary assets

The `pg_cron` job deletes rows from `public.messages` after 30 days, but the image/video files stay in Cloudinary forever unless removed separately. They keep consuming Cloudinary storage (and bandwidth when still requested from other sources). Options:

1. **Manual:** periodically delete unused assets in the Cloudinary Media Library / Console (the app uses the `chat-media` folder if you configured one).
2. **Manual via API:** delete by `public_id` using Cloudinary's destroy API.
3. **Automatic (opt-in):** the `pg_cron` + `pg_net` → Edge Function setup below deletes the Cloudinary assets and then the matching rows.

Also note: objects are only purged from the DB after 30 days, while the app's device cache expires files after 14 days — those are independent.

---

## Optional: automatic Cloudinary cleanup (pg_cron + pg_net → Edge Function)

This opt-in setup replaces the row-only SQL purge with an Edge Function that removes the Cloudinary asset first, then deletes the message rows. Files used:

- `supabase/functions/cleanup-cloudinary/index.ts` — the Edge Function
- `supabase_optional_cloudinary_cleanup.sql` — pg_cron + pg_net schedule (replaces the `purge-old-messages` job)

### 1. Deploy the Edge Function

```bash
npm install -g supabase            # or use `npx supabase`
supabase login
supabase link --project-ref <PROJECT_REF>
supabase functions deploy cleanup-cloudinary --no-verify-jwt
```

`--no-verify-jwt` lets the cron call use our own shared secret header instead of a user JWT. The function rejects any request whose `Authorization` header is not `Bearer <CRON_SECRET>`.

### 2. Set the function secrets

Get the API key/secret from Cloudinary **Settings → Access Keys / API Keys** (never ship these in the app):

```bash
supabase secrets set \
  CLOUDINARY_CLOUD_NAME=your_cloud_name \
  CLOUDINARY_API_KEY=your_api_key \
  CLOUDINARY_API_SECRET=your_api_secret \
  CRON_SECRET=a-long-random-string
```

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are injected automatically by the Edge Runtime (`service_role` is needed to bypass RLS and delete across users).

### 3. Enable `pg_net`

Dashboard → **Database → Extensions** → enable **pg_net** (or `create extension if not exists pg_net;`). `pg_cron` should already be enabled from step 5 of the setup checklist.

### 4. Schedule the cleanup job

Edit `supabase_optional_cloudinary_cleanup.sql` and replace:

- `<PROJECT_REF>` with your Supabase project ref
- `<CRON_SECRET>` with the same secret you set on the function

Then run the file in the SQL Editor. It will:

1. Unschedule `purge-old-messages` (the row-only job) so rows are not deleted before their media is removed
2. Schedule `cleanup-cloudinary-media` — daily at **03:30 UTC** — calling the function with `net.http_post`

Verify:

```sql
select jobid, jobname, schedule, active from cron.job
where jobname = 'cleanup-cloudinary-media';

-- Recent pg_net responses
select id, status_code, content, created
from net._http_response
order by created desc
limit 5;
```

### 5. What the Edge Function does

- Authenticates the request with `CRON_SECRET`
- Selects up to 500 messages older than 30 days per batch (max 10 batches / 5,000 messages per run)
- Parses the Cloudinary `public_id` and resource type (`image` or `video`) from `media_url`
- Calls Cloudinary's signed **destroy** API (`/<resource_type>/destroy`) using `CLOUDINARY_API_KEY` + SHA-1 signature from `CLOUDINARY_API_SECRET`; a `"not found"` result is treated as already deleted
- Deletes only the rows whose assets were deleted/already gone; rows whose Cloudinary call failed stay in the table and are retried on the next run
- Returns a JSON summary (`assetsDeleted`, `assetsAlreadyGone`, `assetsFailed`, `messagesDeleted`, ...)

If you prefer not to run an Edge Function, keep the default SQL purge and clean Cloudinary manually every so often.

---

## Troubleshooting

| Problem | Fix |
| --- | --- |
| App shows "Missing Supabase configuration" | Create `.env` from `.env.example`, fill in the values, then run `npx expo start -c` (env vars are inlined at bundle time). |
| Signup returns no session / "Confirm your email" | Email confirmation is enabled. Either confirm via the emailed link (configure custom SMTP for reliable delivery) or disable **Confirm email** in Authentication → Providers → Email for development. |
| "sending confirmation email" rate limit / email never arrives | Built-in Supabase SMTP is rate-limited and limited to team emails. Configure custom SMTP (Resend/Brevo/Mailgun) or disable confirmation for dev. |
| Realtime messages don't arrive | Confirm `public.messages` is in the `supabase_realtime` publication, RLS SELECT policy allows the recipient, Realtime is enabled, and both clients are signed in. Re-run the publication block in `supabase_setup.sql` if needed. |
| "Could not delete for everyone" / "column does not exist" / "Could not find the function" | Run [`supabase_features_migration.sql`](./supabase_features_migration.sql) in the Supabase SQL Editor (idempotent). It adds the sender UPDATE policy + grant, the new columns, the RPCs, and Realtime replica identity. |
| Reactions, ticks, editing or typing status not working | Make sure both clients reloaded after the migration and that `messages` is in `supabase_realtime`; run `select relreplident from pg_class where oid='public.messages'::regclass;` — it should be `f` (FULL). |
| `cron.job` has no `purge-old-messages` row | Enable `pg_cron` in **Dashboard → Integrations → Cron**, then re-run the cron block in `supabase_setup.sql`. |
| Cloudinary error "Upload preset not found" or "unsigned" | Check `EXPO_PUBLIC_CLOUDINARY_CLOUD_NAME` and `EXPO_PUBLIC_CLOUDINARY_UPLOAD_PRESET`, confirm the preset is **Unsigned**, and restart Expo with `-c`. |
| Cloudinary rejects format/size | Update the preset's **Allowed formats** / **Max file size**; remember the app allows images ≤ 10 MB and videos ≤ 60 s / 50 MB. |
| "Image/Video too large" | Client-side limits: images ≤ 10 MB, videos ≤ 60 s and ≤ 50 MB. Pick a smaller file or shorter clip. |
| New row violates check constraint | The client should never send an empty message; `messages_content_or_media_check` requires non-empty text or a media URL. Update the app rather than bypassing the constraint. |
| Expo Go SDK mismatch | Update Expo Go to the SDK 58 version; install dependencies with `npm install` and start with `npx expo start -c`. |
| WebRTC native module not found | You are running in **Expo Go**, which has no LiveKit native code. Install the standalone release APK or a development build (`npx expo run:android`). |
| "useCall must be used inside CallProvider" | Stale Fast Refresh bundle. Do a full reload (`r` in Expo) or restart with `npx expo start -c`; `app/_layout.tsx` wraps the stack in `CallProvider`. |
| Call says "not configured yet" | Set `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` as Edge Function secrets (or in `public.app_config`) and redeploy `livekit-token` if needed. |
| Old images fail to load from cache | Startup `cleanupMediaCache()` expires files after 14 days; bubbles retry downloads automatically. Uninstalling the app also clears the cache. |

---

## Security notes

- **RLS is the access control layer.** The `EXPO_PUBLIC_SUPABASE_ANON_KEY` is designed to be public; without a valid user JWT no rows are readable/writable.
- `messages` updates are restricted: senders can update only their own rows, and the `guard_client_message_updates` trigger blocks direct changes to reactions, delivery status/read_at, participants, created_at and reply linkage. Reactions go through `toggle_message_reaction`; read receipts go through `mark_messages_delivered` / `mark_messages_read`. All three RPCs are `SECURITY DEFINER` with `SET search_path = public, pg_temp`, validate `auth.uid()`, and are executable only by `authenticated` (revoked from `public`/`anon`).
- `messages` has no client DELETE policy in the base setup; the features migration adds a participant delete policy only for "Clear chat"-style cleanup, and rows are still purged by the cron job / `service_role`.
- The `handle_new_user()` trigger runs as `SECURITY DEFINER` with `SET search_path = public` to safely create profiles on signup.
- Cloudinary API key/secret exist **only** in the optional Edge Function secrets — never in the app. The app uses the public unsigned preset, whose risks are described above.
- The Edge Function secret (`CRON_SECRET`) and Cloudinary secrets must be long, random, and never committed to the repository.
- The LiveKit API key/secret live only in Edge Function secrets (or the service-role-only `public.app_config` table) and are used only by `livekit-token` to sign short-lived, room-scoped JWTs. `calls` RLS restricts reads to the two participants, inserts to the caller, and state transitions to the `transition_call` RPC (callee can accept/decline, caller can cancel, either can end).
