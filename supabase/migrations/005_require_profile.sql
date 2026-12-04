begin;

create or replace function public.has_practice_profile()
returns boolean language sql stable set search_path = '' as $$
    select auth.uid() is not null
       and coalesce(auth.jwt() ->> 'is_anonymous', 'true') = 'false'
       and coalesce(auth.jwt() -> 'app_metadata' ->> 'demo_nickname', '') <> '';
$$;

revoke all on function public.has_practice_profile() from public, anon, authenticated;
grant execute on function public.has_practice_profile() to authenticated;

alter policy practice_runs_read_own on public.practice_runs
    using ((select auth.uid()) = user_id and (select public.has_practice_profile()));

create or replace function public.start_practice(run_id uuid, selected_concern text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    owner_id uuid := auth.uid();
    run public.practice_runs;
begin
    if not public.has_practice_profile() then
        raise exception 'A registered profile is required' using errcode = '42501';
    end if;

    insert into public.practice_runs (id, user_id, concern)
    values (run_id, owner_id, selected_concern)
    on conflict (id) do nothing;

    select * into run from public.practice_runs
    where id = run_id and user_id = owner_id and concern = selected_concern;
    if not found then
        raise exception 'Practice could not be started' using errcode = 'P0002';
    end if;

    return to_jsonb(run) - 'user_id';
end;
$$;

create or replace function public.finish_practice(run_id uuid, was_helpful boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    owner_id uuid := auth.uid();
    run public.practice_runs;
begin
    if not public.has_practice_profile() then
        raise exception 'A registered profile is required' using errcode = '42501';
    end if;

    update public.practice_runs
    set completed_at = greatest(clock_timestamp(), started_at), helpful = was_helpful
    where id = run_id and user_id = owner_id and completed_at is null;

    select * into run from public.practice_runs where id = run_id and user_id = owner_id;
    if not found then
        raise exception 'Practice was not found' using errcode = 'P0002';
    end if;

    return to_jsonb(run) - 'user_id';
end;
$$;

create or replace function public.practice_demo_metrics()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.has_practice_profile() then
        raise exception 'A registered profile is required' using errcode = '42501';
    end if;

    return (select jsonb_build_object(
        'started', count(*) filter (where event_name = 'practice_started'),
        'completed', count(*) filter (where event_name = 'practice_completed'),
        'rated', count(*) filter (where event_name = 'helpfulness_recorded'),
        'helpful', count(*) filter (where event_name = 'helpfulness_recorded' and helpful)
    )
    from public.practice_events where dataset = 'demo');
end;
$$;

revoke execute on function public.practice_demo_metrics() from anon;

commit;
