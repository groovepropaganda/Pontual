create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  full_name text not null,
  role text not null default 'provider' check (role in ('admin', 'provider')),
  hourly_rate numeric(10, 2) not null default 0 check (hourly_rate >= 0),
  monthly_target numeric(6, 2) not null default 0 check (monthly_target between 0 and 744),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index profiles_email_lower_key on public.profiles (lower(email));

create table public.app_state (
  singleton boolean primary key default true check (singleton),
  data jsonb not null default '{"entries":[],"sessions":{}}'::jsonb,
  revision bigint not null default 1,
  updated_at timestamptz not null default now()
);

insert into public.app_state (singleton) values (true)
on conflict (singleton) do nothing;

create table public.audit_log (
  id uuid primary key,
  actor_id uuid not null references public.profiles (id),
  text text not null check (length(text) between 1 and 2000),
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.app_state enable row level security;
alter table public.audit_log enable row level security;

revoke all on public.profiles, public.app_state, public.audit_log from public, anon, authenticated;

create or replace function public.create_profile_for_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(nullif(new.raw_user_meta_data ->> 'full_name', ''), split_part(coalesce(new.email, ''), '@', 1))
  )
  on conflict (id) do update
  set email = excluded.email;
  return new;
end;
$$;

create trigger on_auth_user_created_profile
after insert on auth.users
for each row execute function public.create_profile_for_auth_user();

create or replace function public.sync_profile_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.email is distinct from old.email then
    update public.profiles set email = coalesce(new.email, ''), updated_at = now()
    where id = new.id;
  end if;
  return new;
end;
$$;

create trigger on_auth_user_email_updated
after update of email on auth.users
for each row execute function public.sync_profile_email();

create or replace function public.get_app_data()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_role text;
  v_active boolean;
  v_confirmed_at timestamptz;
  v_state jsonb;
  v_revision bigint;
  v_profile jsonb;
  v_people jsonb;
  v_entries jsonb;
  v_sessions jsonb;
  v_audit jsonb;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  select p.role, p.active, u.email_confirmed_at
  into v_role, v_active, v_confirmed_at
  from public.profiles p
  join auth.users u on u.id = p.id
  where p.id = v_user_id;

  if v_role is null or not v_active or v_confirmed_at is null then
    raise exception 'Active, email-confirmed profile required' using errcode = '42501';
  end if;

  select s.data, s.revision into v_state, v_revision
  from public.app_state s where s.singleton = true;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'name', p.full_name,
    'email', p.email,
    'rate', p.hourly_rate,
    'target', p.monthly_target,
    'active', p.active,
    'emailConfirmed', (u.email_confirmed_at is not null)
  ) order by p.full_name), '[]'::jsonb)
  into v_people
  from public.profiles p
  join auth.users u on u.id = p.id
  where (v_role = 'admin' and p.role = 'provider')
    or (v_role <> 'admin' and p.id = v_user_id);

  select jsonb_build_object(
    'id', p.id,
    'name', p.full_name,
    'email', p.email,
    'rate', p.hourly_rate,
    'target', p.monthly_target,
    'active', p.active,
    'emailConfirmed', (u.email_confirmed_at is not null),
    'role', p.role
  )
  into v_profile
  from public.profiles p
  join auth.users u on u.id = p.id
  where p.id = v_user_id;

  if v_role = 'admin' then
    v_entries := coalesce(v_state -> 'entries', '[]'::jsonb);
    v_sessions := coalesce(v_state -> 'sessions', '{}'::jsonb);
    select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb)
    into v_audit
    from (
      select jsonb_build_object(
        'id', a.id,
        'text', a.text,
        'at', a.created_at
      ) as item, a.created_at
      from public.audit_log a
    ) logs;
  else
    select coalesce(jsonb_agg(entry), '[]'::jsonb)
    into v_entries
    from jsonb_array_elements(coalesce(v_state -> 'entries', '[]'::jsonb)) entry
    where entry ->> 'person' = v_user_id::text;

    if coalesce(v_state -> 'sessions', '{}'::jsonb) ? v_user_id::text then
      v_sessions := jsonb_build_object(v_user_id::text, v_state -> 'sessions' -> v_user_id::text);
    else
      v_sessions := '{}'::jsonb;
    end if;
    v_audit := '[]'::jsonb;
  end if;

  return jsonb_build_object(
    'role', v_role,
    'revision', v_revision,
    'profile', v_profile,
    'data', jsonb_build_object(
      'people', v_people,
      'entries', v_entries,
      'sessions', v_sessions,
      'audit', v_audit
    )
  );
end;
$$;

create or replace function public.save_app_data(p_data jsonb, p_expected_revision bigint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_role text;
  v_active boolean;
  v_confirmed_at timestamptz;
  v_state jsonb;
  v_revision bigint;
  v_new_revision bigint;
  v_people jsonb;
  v_entries jsonb;
  v_sessions jsonb;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  select p.role, p.active, u.email_confirmed_at
  into v_role, v_active, v_confirmed_at
  from public.profiles p
  join auth.users u on u.id = p.id
  where p.id = v_user_id;

  if v_role is null or not v_active or v_confirmed_at is null then
    raise exception 'Active, email-confirmed profile required' using errcode = '42501';
  end if;
  if jsonb_typeof(p_data) is distinct from 'object'
    or jsonb_typeof(p_data -> 'people') is distinct from 'array'
    or jsonb_typeof(p_data -> 'entries') is distinct from 'array'
    or jsonb_typeof(p_data -> 'sessions') is distinct from 'object' then
    raise exception 'Invalid application data' using errcode = '22023';
  end if;

  select s.data, s.revision into v_state, v_revision
  from public.app_state s where s.singleton = true for update;

  if p_expected_revision is distinct from v_revision then
    raise exception 'Application data version was changed by another session; reload before saving'
      using errcode = '40001';
  end if;

  if v_role = 'admin' then
    if exists (
      select 1
      from jsonb_array_elements(p_data -> 'entries') entry
      where not exists (
        select 1 from public.profiles p where p.id = (entry ->> 'person')::uuid
      )
    ) then
      raise exception 'An entry refers to an unknown provider' using errcode = '22023';
    end if;

    if exists (
      select 1
      from jsonb_each(p_data -> 'sessions') session
      where not exists (
        select 1 from public.profiles p where p.id = session.key::uuid
      )
    ) then
      raise exception 'An active session refers to an unknown provider' using errcode = '22023';
    end if;

    for v_people in select value from jsonb_array_elements(p_data -> 'people')
    loop
      update public.profiles p set
        full_name = left(v_people ->> 'name', 100),
        hourly_rate = (v_people ->> 'rate')::numeric,
        monthly_target = (v_people ->> 'target')::numeric,
        active = coalesce((v_people ->> 'active')::boolean, true),
        updated_at = now()
      where p.id = (v_people ->> 'id')::uuid
        and p.role = 'provider';
    end loop;

    v_entries := p_data -> 'entries';
    v_sessions := p_data -> 'sessions';
  else
    if jsonb_array_length(p_data -> 'people') <> 1
      or p_data -> 'people' -> 0 ->> 'id' is distinct from v_user_id::text then
      raise exception 'Providers cannot change profile records' using errcode = '42501';
    end if;
    if exists (
      select 1 from jsonb_array_elements(p_data -> 'entries') entry
      where entry ->> 'person' is distinct from v_user_id::text
    ) then
      raise exception 'Providers can only change their own entries' using errcode = '42501';
    end if;
    if exists (
      select 1 from jsonb_each(p_data -> 'sessions') session
      where session.key <> v_user_id::text
    ) then
      raise exception 'Providers can only change their own sessions' using errcode = '42501';
    end if;

    select coalesce(jsonb_agg(entry), '[]'::jsonb)
    into v_entries
    from (
      select entry
      from jsonb_array_elements(coalesce(v_state -> 'entries', '[]'::jsonb)) entry
      where entry ->> 'person' <> v_user_id::text
      union all
      select entry
      from jsonb_array_elements(p_data -> 'entries') entry
    ) retained;

    v_sessions := (coalesce(v_state -> 'sessions', '{}'::jsonb) - v_user_id::text)
      || (p_data -> 'sessions');
  end if;

  v_new_revision := v_revision + 1;
  update public.app_state set
    data = jsonb_build_object('entries', coalesce(v_entries, '[]'::jsonb), 'sessions', coalesce(v_sessions, '{}'::jsonb)),
    revision = v_new_revision,
    updated_at = now()
  where singleton = true;

  return jsonb_build_object('revision', v_new_revision);
end;
$$;

create or replace function public.add_audit_log(p_id uuid, p_text text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_confirmed_at timestamptz;
begin
  select u.email_confirmed_at into v_confirmed_at
  from auth.users u
  join public.profiles p on p.id = u.id
  where u.id = auth.uid() and p.active = true;

  if auth.uid() is null or v_confirmed_at is null then
    raise exception 'Active, email-confirmed profile required' using errcode = '42501';
  end if;
  if p_text is null or length(trim(p_text)) not between 1 and 2000 then
    raise exception 'Audit message must contain between 1 and 2000 characters' using errcode = '22023';
  end if;

  insert into public.audit_log (id, actor_id, text)
  values (p_id, auth.uid(), trim(p_text))
  on conflict (id) do nothing;
end;
$$;

revoke all on function public.create_profile_for_auth_user() from public, anon, authenticated;
revoke all on function public.sync_profile_email() from public, anon, authenticated;
revoke all on function public.get_app_data() from public, anon;
revoke all on function public.save_app_data(jsonb, bigint) from public, anon;
revoke all on function public.add_audit_log(uuid, text) from public, anon;
grant execute on function public.get_app_data() to authenticated;
grant execute on function public.save_app_data(jsonb, bigint) to authenticated;
grant execute on function public.add_audit_log(uuid, text) to authenticated;
