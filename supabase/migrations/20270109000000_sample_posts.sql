-- Sample posts: written by Todbook, marked "Sample:", to fill empty states and categories.
-- Needs 20270103000000. The source starts switched off; nothing is published because of this file. Safe to re-run.
begin;

insert into public.ingest_adapters (key, name, generic, schedulable) values ('samples', 'Todbook sample posts', false, true)
on conflict (key) do nothing;

insert into public.ingest_sources (key, name, kind, homepage, adapter, adapter_config, source_type, recommended_mode, interval_minutes, preferred_time, max_items,
  rights_state, credential_status, allowed_tags, attribution_text, notes) values
  ('samples', 'Sample posts', 'automatic', 'https://todbook.com/', 'samples', '{"per_category": 4}', 'html_adapter', 'auto_publish', 1440, '06:00', 1000,
    'pending_permission', 'not_required', '{event,game,fitness,job,biz,notice,around,shop,food,service,learn,travel,space,beauty,auto}', 'Todbook sample post',
    'Random posts written by Todbook, marked as samples. Fills each state in Regions up to per_category live posts per category; real posts count first. Never alert, health or help')
on conflict (key) do nothing;

insert into public.ingest_source_arenas (source_key, arena)
select 'samples', a from unnest('{news,sports,events,jobs,trade,offers}'::text[]) a
on conflict (source_key, arena) do nothing;

-- One button: stops the source, hides every live sample and clears the waiting ones. Returns how many were hidden.
create or replace function public.remove_sample_posts()
returns integer language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  if not public.is_admin() then raise exception 'not authorized' using errcode = '42501'; end if;
  -- Off first: a run in progress sees it before it saves (ingest_lease_ok) or publishes (_publish_ingested_item).
  update public.ingest_sources set enabled = false, schedule_enabled = false, approval_mode = 'manual', updated_at = now() where key = 'samples';
  with gone as (
    update public.ingested_items set review_status = 'withdrawn', withdrawn_at = now(), updated_at = now(), rejection_reason = 'samples removed'
      where source = 'samples' and review_status = 'approved' returning id, tag_id, revision
  ), hidden as (
    update public.tags t set publish_status = 'draft' from gone where t.id = gone.tag_id
  ), logged as (
    insert into public.ingest_publication_events (item_id, tag_id, action, method, actor, revision, reason)
      select id, tag_id, 'withdrawn', 'manual', auth.uid(), revision, 'samples removed' from gone on conflict do nothing
  ) select count(*) into v_n from gone;
  update public.ingested_items set review_status = 'rejected', reviewed_by = auth.uid(), reviewed_at = now(), updated_at = now(), rejection_reason = 'samples removed'
    where source = 'samples' and review_status = 'pending';
  return v_n;
end $$;
revoke all on function public.remove_sample_posts() from public, anon;
grant execute on function public.remove_sample_posts() to authenticated;

commit;

notify pgrst, 'reload schema';
