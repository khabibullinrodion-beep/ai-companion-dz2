begin;

create or replace function public.demo_profile_alias_taken(p_alias text)
returns boolean language sql stable security definer set search_path = '' as $$
    select exists (select 1 from auth.users where email = p_alias);
$$;

revoke all on function public.demo_profile_alias_taken(text) from public, anon, authenticated;
grant execute on function public.demo_profile_alias_taken(text) to service_role;

commit;
