-- Users whose posts are never deleted by the daily cleanup
-- (owner decision 2026-12-22: two accounts are kept; see docs/data-retention.md).
-- Add / remove an account:
--   insert into public.retention_exempt_users (user_id, note) values ('<user uuid>', 'why');
--   delete from public.retention_exempt_users where user_id = '<user uuid>';

begin;

create table if not exists public.retention_exempt_users (
  user_id text primary key,
  note text check (length(note) <= 200),
  created_at timestamptz not null default now()
);
alter table public.retention_exempt_users enable row level security;
revoke all on public.retention_exempt_users from anon, authenticated;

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
    delete from public.tags t
      where t.user_id::text = v_system::text
        and t.created_at + make_interval(mins => t.expires_in) + p_system_grace < now()
        and not exists (select 1 from public.retention_exempt_users e where e.user_id = t.user_id::text);
    get diagnostics v_system_posts = row_count;
  end if;

  delete from public.tags t
    where t.user_id::text is distinct from v_system::text
      and t.created_at + make_interval(mins => t.expires_in) + p_user_grace < now()
      and not exists (select 1 from public.retention_exempt_users e where e.user_id = t.user_id::text);
  get diagnostics v_user_posts = row_count;

  delete from public.ingested_items
    where review_status in ('rejected', 'expired')
      and coalesce(reviewed_at, updated_at, collected_at) + p_queue_keep < now();
  get diagnostics v_queue = row_count;

  return jsonb_build_object('system_posts', v_system_posts, 'user_posts', v_user_posts, 'queue_items', v_queue, 'at', now());
end;
$$;
revoke all on function public.cleanup_expired_content(interval, interval, interval) from public, anon, authenticated;

commit;
