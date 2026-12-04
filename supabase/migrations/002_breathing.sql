begin;

do $migration$
begin
    if not exists (
        select 1 from pg_constraint
        where conrelid = 'public.practice_runs'::regclass
          and conname = 'practice_runs_supported_concern_check'
    ) then
        alter table public.practice_runs
            add constraint practice_runs_supported_concern_check
            check (concern in ('thoughts', 'day', 'breathing'));
    end if;
end;
$migration$;

alter table public.practice_runs
    drop constraint if exists practice_runs_concern_check;

commit;
