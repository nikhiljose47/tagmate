-- "Telengana" is a common spelling of Telangana that the first list missed.
update public.india_states set aliases = '{"TG","Telengana"}' where code = 'TS';
update public.tags set state = 'TS' where state ilike 'telengana' and country = 'India';
