alter table public.profiles
  add column if not exists password_setup_complete boolean not null default true;

update public.profiles p
set password_setup_complete = false,
    active = false,
    updated_at = now()
from auth.users u
where u.id = p.id
  and coalesce(u.encrypted_password, '') = '';

create or replace function public.create_profile_for_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name, active, password_setup_complete)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(nullif(new.raw_user_meta_data ->> 'full_name', ''), split_part(coalesce(new.email, ''), '@', 1)),
    false,
    false
  )
  on conflict (id) do update
  set email = excluded.email;
  return new;
end;
$$;

create or replace function public.enforce_password_setup_before_activation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not new.password_setup_complete then
    new.active := false;
  end if;
  return new;
end;
$$;

drop trigger if exists enforce_password_setup_before_activation on public.profiles;
create trigger enforce_password_setup_before_activation
before insert or update of active, password_setup_complete on public.profiles
for each row execute function public.enforce_password_setup_before_activation();

create or replace function public.get_auth_setup_status()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email_confirmed boolean;
  v_password_complete boolean;
  v_active boolean;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  select
    u.email_confirmed_at is not null,
    p.password_setup_complete and coalesce(u.encrypted_password, '') <> '',
    p.active
  into v_email_confirmed, v_password_complete, v_active
  from auth.users u
  join public.profiles p on p.id = u.id
  where u.id = auth.uid();

  if v_email_confirmed is null then
    raise exception 'Profile not found' using errcode = 'P0002';
  end if;

  return jsonb_build_object(
    'emailConfirmed', v_email_confirmed,
    'passwordSetupComplete', v_password_complete,
    'active', v_active
  );
end;
$$;

create or replace function public.complete_password_setup()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email_confirmed_at timestamptz;
  v_encrypted_password text;
  v_password_setup_complete boolean;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  select u.email_confirmed_at, u.encrypted_password, p.password_setup_complete
  into v_email_confirmed_at, v_encrypted_password, v_password_setup_complete
  from auth.users u
  join public.profiles p on p.id = u.id
  where u.id = auth.uid() and p.active = false;

  if v_password_setup_complete is null then
    raise exception 'Pending password setup profile not found' using errcode = '42501';
  end if;
  if v_email_confirmed_at is null then
    raise exception 'Confirm your email before setting a password' using errcode = '42501';
  end if;
  if coalesce(v_encrypted_password, '') = '' then
    raise exception 'Set a password before completing account setup' using errcode = '42501';
  end if;
  if v_password_setup_complete then
    raise exception 'Password setup is already complete' using errcode = '55000';
  end if;

  update public.profiles
  set password_setup_complete = true, active = true, updated_at = now()
  where id = auth.uid();

  return jsonb_build_object('complete', true);
end;
$$;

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
  v_email_confirmed_at timestamptz;
  v_password_setup_complete boolean;
  v_encrypted_password text;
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

  select p.role, p.active, u.email_confirmed_at, p.password_setup_complete, u.encrypted_password
  into v_role, v_active, v_email_confirmed_at, v_password_setup_complete, v_encrypted_password
  from public.profiles p
  join auth.users u on u.id = p.id
  where p.id = v_user_id;

  if v_role is null or not v_active or v_email_confirmed_at is null
    or not v_password_setup_complete or coalesce(v_encrypted_password, '') = '' then
    raise exception 'Active, email-confirmed account with a password is required' using errcode = '42501';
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
    'emailConfirmed', (u.email_confirmed_at is not null),
    'passwordSetupComplete', p.password_setup_complete and coalesce(u.encrypted_password, '') <> ''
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
    'passwordSetupComplete', p.password_setup_complete and coalesce(u.encrypted_password, '') <> '',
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

revoke all on function public.create_profile_for_auth_user() from public, anon, authenticated;
revoke all on function public.enforce_password_setup_before_activation() from public, anon, authenticated;
revoke all on function public.get_auth_setup_status() from public, anon;
revoke all on function public.complete_password_setup() from public, anon;
revoke all on function public.get_app_data() from public, anon;
grant execute on function public.get_auth_setup_status() to authenticated;
grant execute on function public.complete_password_setup() to authenticated;
grant execute on function public.get_app_data() to authenticated;
