begin;

create table if not exists public.practice_runs (
    id uuid primary key,
    user_id uuid not null references auth.users(id) on delete cascade,
    concern text not null check (concern in ('thoughts', 'day')),
    dataset text not null default 'demo' check (dataset in ('demo', 'actual')),
    started_at timestamptz not null default now(),
    completed_at timestamptz,
    helpful boolean,
    check (completed_at is null or completed_at >= started_at),
    check (completed_at is not null or helpful is null)
);

create index if not exists practice_runs_user_started_idx
    on public.practice_runs(user_id, started_at desc);

alter table public.practice_runs enable row level security;
revoke all on public.practice_runs from public, anon, authenticated;
grant select on public.practice_runs to authenticated;

do $policy$ begin
    if not exists (select 1 from pg_policies where schemaname='public' and tablename='practice_runs' and policyname='practice_runs_read_own') then
        create policy practice_runs_read_own on public.practice_runs
            for select to authenticated using ((select auth.uid()) = user_id);
    end if;
end $policy$;

create or replace view public.practice_events with (security_invoker = true) as
    select id as run_id, dataset, 'practice_started' as event_name,
           started_at as event_at, null::boolean as helpful
      from public.practice_runs
    union all
    select id, dataset, 'practice_completed', completed_at, null::boolean
      from public.practice_runs where completed_at is not null
    union all
    select id, dataset, 'helpfulness_recorded', completed_at, helpful
      from public.practice_runs where helpful is not null;

revoke all on public.practice_events from public, anon, authenticated;

create or replace function public.start_practice(run_id uuid, selected_concern text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    owner_id uuid := auth.uid();
    run public.practice_runs;
begin
    if owner_id is null then
        raise exception 'A signed-in session is required' using errcode = '42501';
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
    if owner_id is null then
        raise exception 'A signed-in session is required' using errcode = '42501';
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
returns jsonb language sql stable security definer set search_path = '' as $$
    select jsonb_build_object(
        'started', count(*) filter (where event_name = 'practice_started'),
        'completed', count(*) filter (where event_name = 'practice_completed'),
        'rated', count(*) filter (where event_name = 'helpfulness_recorded'),
        'helpful', count(*) filter (where event_name = 'helpfulness_recorded' and helpful)
    )
    from public.practice_events where dataset = 'demo';
$$;

revoke all on function public.start_practice(uuid, text) from public, anon, authenticated;
revoke all on function public.finish_practice(uuid, boolean) from public, anon, authenticated;
revoke all on function public.practice_demo_metrics() from public, anon, authenticated;
grant execute on function public.start_practice(uuid, text) to authenticated;
grant execute on function public.finish_practice(uuid, boolean) to authenticated;
grant execute on function public.practice_demo_metrics() to anon, authenticated;

commit;
