-- Single admin system: is_admin() now uses the app's existing trusted
-- mechanism, Auth app_metadata.role = 'admin' (same as the Angular /admin
-- guard). app_metadata is writable only with the service role / SQL, never
-- by users themselves (unlike user_metadata, which is ignored here).
-- Replaces the interim public.admin_users allowlist, which is dropped.
--
-- Grant admin (as owner, SQL editor); the user must sign in again so the
-- JWT carries the new claim:
--   update auth.users
--     set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role":"admin"}'
--     where id = '<uuid>';

begin;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'admin';
$$;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

drop table if exists public.admin_users;

commit;
