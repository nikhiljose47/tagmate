# Data retention: automatic cleanup of expired content

> **Migration `20270101000000` pauses the daily delete job.** While it is paused, expired posts are hidden by the app but not deleted. Resume it deliberately.

Decided by the owner on 2026-12-22. Implemented in
`supabase/migrations/20261224000000_cleanup_expired_content.sql`.

## Rules

| What | Kept until | Where it is visible meanwhile |
|---|---|---|
| Imported posts (Todbook system account, from the admin app) | **1 day after they expire**, then deleted | Feed hides them once expired |
| User posts | **90 days after they expire**, then deleted | Author's profile shows them as *Expired* |
| Hot-now posts | 2 hours after creation (unchanged) | - |
| Admin queue: rejected / expired review items | **30 days**, then deleted | Admin Rejected / Expired tabs |
| Admin queue: approved review items | Kept (record of what was published) | Admin Approved tab; link to the post is cleared when the post is deleted |
| Expired business offers | Deleted daily (unchanged) | - |

A post expires at `created_at + expires_in` minutes. Deletion is permanent.

**Protected accounts:** posts by users listed in `public.retention_exempt_users` are **never** deleted (owner decision 2026-12-22: two accounts). Manage in the SQL editor:

```sql
select * from public.retention_exempt_users;
insert into public.retention_exempt_users (user_id, note) values ('<user uuid>', 'why');
delete from public.retention_exempt_users where user_id = '<user uuid>';
```

## Schedule

All jobs run inside Supabase with **pg_cron**. pg_cron is included in every Supabase plan, so there is **no extra cost**. On the Free plan, jobs stop while a project is paused for inactivity.

| Job name | Schedule | What it does |
|---|---|---|
| `cleanup-expired-content` | daily 03:00 IST (`30 21 * * *` UTC) | `select public.cleanup_expired_content()` (rules above) |
| `delete-expired-hot-now-tags` | every 15 min | deletes hot-now posts older than 2 h |
| `expire-business-offers` | daily 00:00 UTC | deletes offers past `valid_until` |
| `expire-oauth-states` | hourly | deletes stale Instagram OAuth state |
| (pre-existing, not in migrations) | - | marks expired posts `current_status = 'closed'` |

## Operating it (SQL editor)

```sql
-- All jobs and their schedules
select jobname, schedule, command, active from cron.job order by jobname;

-- Last runs of the cleanup (status, message, duration)
select status, return_message, start_time, end_time
from cron.job_run_details
where jobid = (select jobid from cron.job where jobname = 'cleanup-expired-content')
order by start_time desc limit 10;

-- Run it now (returns counts: system_posts, user_posts, queue_items)
select public.cleanup_expired_content();

-- Preview how many rows the next run would delete (no changes)
select
  count(*) filter (where user_id = (select system_user_id::text from ingest_config where id)
                   and created_at + make_interval(mins => expires_in) + interval '1 day' < now()) as system_posts,
  count(*) filter (where user_id is distinct from (select system_user_id::text from ingest_config where id)
                   and created_at + make_interval(mins => expires_in) + interval '90 days' < now()
                   and user_id not in (select user_id from retention_exempt_users)) as user_posts
from public.tags;

-- Change a retention period: re-schedule with explicit arguments, e.g. keep user posts 180 days
select cron.unschedule('cleanup-expired-content');
select cron.schedule('cleanup-expired-content', '30 21 * * *',
  $$select public.cleanup_expired_content(interval '1 day', interval '180 days', interval '30 days')$$);

-- Pause / resume
update cron.job set active = false where jobname = 'cleanup-expired-content';
update cron.job set active = true  where jobname = 'cleanup-expired-content';
```

## Safety

- One transaction per run: if any delete is blocked (for example a table referencing `tags` without `ON DELETE CASCADE / SET NULL`), **nothing** is deleted and the error appears in `cron.job_run_details`.
- The function is not callable by app users (execute revoked from `anon` / `authenticated`).
- Before first enabling, check which tables reference posts and how they behave on delete:

```sql
select conrelid::regclass as table_name, conname,
       case confdeltype when 'c' then 'cascade' when 'n' then 'set null' when 'a' then 'no action (blocks)' when 'r' then 'restrict (blocks)' else confdeltype::text end as on_delete
from pg_constraint
where confrelid = 'public.tags'::regclass and contype = 'f';
```

Rows with `blocks` must be changed to cascade / set null (or cleaned first), otherwise the job fails safely and deletes nothing.
