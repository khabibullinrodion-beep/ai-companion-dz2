begin;

create table if not exists public.demo_profile_attempts (
    actor_id uuid not null references auth.users(id) on delete cascade,
    action_name text not null check (action_name in ('register', 'login')),
    window_ends timestamptz not null,
    attempts integer not null check (attempts > 0),
    primary key (actor_id, action_name)
);

alter table public.demo_profile_attempts enable row level security;
revoke all on public.demo_profile_attempts from public, anon, authenticated;

create or replace function public.take_demo_profile_attempt(p_actor_id uuid, p_action_name text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
    now_at timestamptz := clock_timestamp();
    window_size interval := case when p_action_name = 'register' then interval '5 seconds' else interval '1 minute' end;
    max_attempts integer := case when p_action_name = 'register' then 1 else 6 end;
begin
    if p_action_name is null or p_action_name not in ('register', 'login') then
        return false;
    end if;

    insert into public.demo_profile_attempts as recent (actor_id, action_name, window_ends, attempts)
    values (p_actor_id, p_action_name, now_at + window_size, 1)
    on conflict (actor_id, action_name) do update
    set attempts = case when recent.window_ends <= now_at then 1 else recent.attempts + 1 end,
        window_ends = case when recent.window_ends <= now_at then now_at + window_size else recent.window_ends end
    where recent.window_ends <= now_at or recent.attempts < max_attempts;

    return found;
end;
$$;

revoke all on function public.take_demo_profile_attempt(uuid, text) from public, anon, authenticated;
grant execute on function public.take_demo_profile_attempt(uuid, text) to service_role;

commit;
