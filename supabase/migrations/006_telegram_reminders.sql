begin;

create table if not exists public.telegram_reminders (
    user_id uuid primary key references auth.users(id) on delete cascade,
    interval_hours integer not null default 1 check (interval_hours between 1 and 240),
    enabled boolean not null default false,
    last_visit timestamptz not null default clock_timestamp(),
    notified_at timestamptz,
    chat_id bigint unique,
    link_token uuid unique,
    link_expires timestamptz
);
create table if not exists public.telegram_reminder_credentials (
    singleton boolean primary key check (singleton),
    key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$')
);
alter table public.telegram_reminders enable row level security;
alter table public.telegram_reminder_credentials enable row level security;
revoke all on public.telegram_reminders, public.telegram_reminder_credentials from public, anon, authenticated;
create index if not exists telegram_reminders_pending
    on public.telegram_reminders(last_visit) where enabled and chat_id is not null and notified_at is null;

create or replace function public.telegram_reminder_profile(
    operation text default 'read',
    hours integer default null,
    want_enabled boolean default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    owner_id uuid := auth.uid();
    settings public.telegram_reminders;
begin
    if not public.has_practice_profile() then
        raise exception 'A registered profile is required' using errcode = '42501';
    end if;
    if operation = 'visit' then
        update public.telegram_reminders set last_visit = clock_timestamp(), notified_at = null
        where user_id = owner_id and
            (notified_at is not null or last_visit < clock_timestamp() - interval '30 seconds');
        return null;
    end if;
    if operation not in ('read', 'save', 'link', 'unlink') or operation is null then
        raise exception 'Invalid operation' using errcode = '22023';
    end if;
    insert into public.telegram_reminders(user_id) values (owner_id) on conflict do nothing;
    if operation = 'save' then
        if hours is null or hours < 1 or hours > 240 or want_enabled is null then
            raise exception 'Invalid reminder settings' using errcode = '22023';
        end if;
        update public.telegram_reminders
        set interval_hours = hours, enabled = want_enabled and chat_id is not null
        where user_id = owner_id;
    elsif operation = 'link' then
        if hours is null or hours < 1 or hours > 240 then
            raise exception 'Invalid reminder interval' using errcode = '22023';
        end if;
        update public.telegram_reminders
        set interval_hours = hours, link_token = gen_random_uuid(), link_expires = clock_timestamp() + interval '30 minutes'
        where user_id = owner_id;
    elsif operation = 'unlink' then
        update public.telegram_reminders
        set enabled = false, chat_id = null, link_token = null, link_expires = null
        where user_id = owner_id;
    end if;
    select * into settings from public.telegram_reminders where user_id = owner_id;
    return jsonb_build_object(
        'hours', settings.interval_hours,
        'enabled', settings.enabled,
        'linked', settings.chat_id is not null,
        'link_token', case when operation = 'link' then settings.link_token else null end
    );
end;
$$;

create or replace function public.telegram_reminder_worker(worker_key text, operation text, payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    binding public.telegram_reminders;
    expected_username text;
    telegram_chat bigint;
    jobs jsonb;
begin
    if worker_key is null or not exists (
        select 1 from public.telegram_reminder_credentials
        where key_hash = encode(sha256(convert_to(worker_key, 'UTF8')), 'hex')
    ) then
        raise exception 'Invalid worker credential' using errcode = '42501';
    end if;
    if operation = 'bind' then
        select * into binding from public.telegram_reminders
        where link_token = (payload ->> 'token')::uuid and link_expires > clock_timestamp()
        for update;
        if not found then return '{"state":"expired"}'; end if;
        select lower(raw_app_meta_data ->> 'demo_profile_telegram') into expected_username
        from auth.users where id = binding.user_id;
        if expected_username is not null and expected_username is distinct from lower(payload ->> 'username') then
            return '{"state":"username_mismatch"}';
        end if;
        telegram_chat := (payload ->> 'chat_id')::bigint;
        if telegram_chat is null or telegram_chat <= 0 then return '{"state":"invalid_chat"}'; end if;
        begin
            update public.telegram_reminders
            set enabled = true, chat_id = telegram_chat, link_token = null, link_expires = null,
                last_visit = clock_timestamp(), notified_at = null
            where user_id = binding.user_id;
        exception when unique_violation then
            return '{"state":"chat_in_use"}';
        end;
        return '{"state":"linked"}';
    elsif operation = 'claim' then
        with due as (
            select user_id from public.telegram_reminders
            where enabled and chat_id is not null and notified_at is null
              and last_visit + make_interval(hours => interval_hours) <= clock_timestamp()
            order by last_visit limit 20 for update skip locked
        ), reserved as (
            update public.telegram_reminders r set notified_at = clock_timestamp()
            from due where r.user_id = due.user_id
            returning r.chat_id::text as chat_id, r.notified_at as reservation
        )
        select coalesce(jsonb_agg(to_jsonb(reserved)), '[]'::jsonb) into jobs from reserved;
        return jobs;
    elsif operation in ('release', 'blocked') then
        update public.telegram_reminders
        set notified_at = null, enabled = enabled and operation <> 'blocked'
        where chat_id = (payload ->> 'chat_id')::bigint
          and notified_at = (payload ->> 'reservation')::timestamptz;
        return null;
    end if;
    raise exception 'Invalid operation' using errcode = '22023';
end;
$$;

revoke all on function public.telegram_reminder_profile(text, integer, boolean) from public, anon, authenticated;
grant execute on function public.telegram_reminder_profile(text, integer, boolean) to authenticated;
revoke all on function public.telegram_reminder_worker(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.telegram_reminder_worker(text, text, jsonb) to anon;

commit;
