alter table public.profiles
  add column if not exists invitation_verified boolean not null default false;

update public.profiles p
set invitation_verified = u.invited_at is not null,
    active = case when u.invited_at is null then false else p.active end,
    updated_at = now()
from auth.users u
where u.id = p.id;

create or replace function public.create_profile_for_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (
    id, email, full_name, active, password_setup_complete, invitation_verified
  )
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(nullif(new.raw_user_meta_data ->> 'full_name', ''), split_part(coalesce(new.email, ''), '@', 1)),
    false,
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
  if not new.password_setup_complete or not new.invitation_verified then
    new.active := false;
  end if;
  return new;
end;
$$;

drop trigger if exists enforce_password_setup_before_activation on public.profiles;
create trigger enforce_password_setup_before_activation
before insert or update of active, password_setup_complete, invitation_verified on public.profiles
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
  v_invitation_verified boolean;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  select
    u.email_confirmed_at is not null,
    p.password_setup_complete and coalesce(u.encrypted_password, '') <> '',
    p.active,
    p.invitation_verified
  into v_email_confirmed, v_password_complete, v_active, v_invitation_verified
  from auth.users u
  join public.profiles p on p.id = u.id
  where u.id = auth.uid();

  if v_email_confirmed is null then
    raise exception 'Profile not found' using errcode = 'P0002';
  end if;

  return jsonb_build_object(
    'emailConfirmed', v_email_confirmed,
    'passwordSetupComplete', v_password_complete,
    'active', v_active,
    'invitationVerified', v_invitation_verified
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
  v_invitation_verified boolean;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  select u.email_confirmed_at, u.encrypted_password, p.password_setup_complete, p.invitation_verified
  into v_email_confirmed_at, v_encrypted_password, v_password_setup_complete, v_invitation_verified
  from auth.users u
  join public.profiles p on p.id = u.id
  where u.id = auth.uid() and p.active = false;

  if v_password_setup_complete is null then
    raise exception 'Pending password setup profile not found' using errcode = '42501';
  end if;
  if not v_invitation_verified then
    raise exception 'A valid invitation is required to activate this account' using errcode = '42501';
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

revoke all on function public.create_profile_for_auth_user() from public, anon, authenticated;
revoke all on function public.enforce_password_setup_before_activation() from public, anon, authenticated;
revoke all on function public.get_auth_setup_status() from public, anon;
revoke all on function public.complete_password_setup() from public, anon;
grant execute on function public.get_auth_setup_status() to authenticated;
grant execute on function public.complete_password_setup() to authenticated;
