-- ============================================================================
-- OPTIONAL: delete Cloudinary assets when old messages are purged
-- ============================================================================
-- Run this ONLY if you deployed the `cleanup-cloudinary` Edge Function and set
-- its secrets (see README.md -> "Optional: automatic Cloudinary cleanup").
--
-- Why: the default `purge-old-messages` pg_cron job deletes rows from
-- `public.messages` after 30 days, but it does NOT delete the Cloudinary files
-- those rows pointed to. Those files keep using Cloudinary storage/bandwidth
-- credits until you delete them manually or via this Edge Function.
--
-- What this script does:
--   1. Unschedule the row-only SQL purge job (the Edge Function deletes rows
--      itself, after removing the matching Cloudinary assets).
--   2. Schedule a pg_cron job that calls the Edge Function through pg_net.
--
-- Prerequisites:
--   - pg_cron enabled (Dashboard -> Integrations -> Cron)
--   - pg_net enabled (Dashboard -> Database -> Extensions -> pg_net)
--   - Edge Function `cleanup-cloudinary` deployed with secrets:
--       CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET,
--       CRON_SECRET
--   - The pg_cron job can reach pg_net and the function URL below.
-- ============================================================================

-- 1. Stop the row-only purge so rows are not deleted before their media is.
do $unschedule$
begin
  if exists (select 1 from cron.job where jobname = 'purge-old-messages') then
    perform cron.unschedule('purge-old-messages');
  end if;

  if exists (select 1 from cron.job where jobname = 'cleanup-cloudinary-media') then
    perform cron.unschedule('cleanup-cloudinary-media');
  end if;
end
$unschedule$;

-- 2. Schedule the Edge Function daily at 03:30 UTC.
--    Replace <PROJECT_REF> and <CRON_SECRET> before running.
select cron.schedule(
  'cleanup-cloudinary-media',
  '30 3 * * *',
  $job$
  select net.http_post(
    url := 'https://<PROJECT_REF>.supabase.co/functions/v1/cleanup-cloudinary',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer <CRON_SECRET>'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $job$
);

-- Verify:
--   select jobid, jobname, schedule, active from cron.job
--   where jobname = 'cleanup-cloudinary-media';
--
-- Inspect recent pg_net responses:
--   select id, status_code, content, created
--   from net._http_response
--   order by created desc
--   limit 5;
