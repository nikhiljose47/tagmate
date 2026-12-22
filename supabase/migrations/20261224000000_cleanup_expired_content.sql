-- Daily cleanup of expired content (pg_cron, free on every Supabase plan).
-- Policy (owner decision 2026-12-22; see docs/data-retention.md):
--   * Imported posts (Todbook system account, ingest_config.system_user_id):
--     hard-deleted 1 day after they expire.
--   * User posts: stay visible as "expired" on the author's profile, then
--     hard-deleted 90 days after they expire.
--   * Hot-now posts: unchanged (existing 'delete-expired-hot-now-tags' job, 2 h).
--   * Admin review queue: rejected/expired ingested_items older than 30 days
--     are deleted; approved items are kept as the publication record
--     (their tag_id becomes NULL when the post is deleted - on delete set null).
-- A post expires at created_at + expires_in minutes.
-- The whole run is one transaction: if anything blocks a delete (e.g. a
-- foreign key without ON DELETE), nothing is deleted and the error shows in
-- cron.job_run_details.

begin;

create or replace function public.cleanup_expired_content(
  p_system_grace interval default interval '1 day',
  p_user_grace interval default interval '90 days',
  p_queue_keep interval default interval '30 days'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_system uuid;
  v_system_posts int := 0;
  v_user_posts int := 0;
  v_queue int := 0;
begin
  select system_user_id into v_system from public.ingest_config where id;

  if v_system is not null then
    delete from public.tags
      where user_id::text = v_system::text
        and created_at + make_interval(mins => expires_in) + p_system_grace < now();
    get diagnostics v_system_posts = row_count;
  end if;

  delete from public.tags
    where user_id::text is distinct from v_system::text
      and created_at + make_interval(mins => expires_in) + p_user_grace < now();
  get diagnostics v_user_posts = row_count;

  delete from public.ingested_items
    where review_status in ('rejected', 'expired')
      and coalesce(reviewed_at, updated_at, collected_at) + p_queue_keep < now();
  get diagnostics v_queue = row_count;

  return jsonb_build_object('system_posts', v_system_posts, 'user_posts', v_user_posts, 'queue_items', v_queue, 'at', now());
end;
$$;
-- Only the scheduler (postgres) and owners may run it.
revoke all on function public.cleanup_expired_content(interval, interval, interval) from public, anon, authenticated;

-- Daily at 03:00 IST (21:30 UTC). Skipped where pg_cron is absent (tests).
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'cleanup-expired-content') then
      perform cron.unschedule('cleanup-expired-content');
    end if;
    perform cron.schedule('cleanup-expired-content', '30 21 * * *', 'select public.cleanup_expired_content()');
  end if;
end $$;

commit;
