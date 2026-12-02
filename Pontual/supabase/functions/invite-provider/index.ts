import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const allowedOrigins = (Deno.env.get('APP_ORIGINS') || 'http://localhost:8001')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

function responseHeaders(origin: string) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Content-Type': 'application/json',
    'Vary': 'Origin',
  };
}

function respond(origin: string, status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: responseHeaders(origin) });
}

Deno.serve(async (request) => {
  const origin = request.headers.get('Origin') || '';
  if (!allowedOrigins.includes(origin)) {
    return new Response('Origin not allowed', { status: 403 });
  }
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: responseHeaders(origin) });
  }
  if (request.method !== 'POST') {
    return respond(origin, 405, { error: 'Method not allowed' });
  }

  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) {
    return respond(origin, 401, { error: 'Authentication required' });
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData.user || !userData.user.email_confirmed_at) {
    return respond(origin, 401, { error: 'A confirmed account is required' });
  }

  const { data: actor, error: actorError } = await adminClient
    .from('profiles')
    .select('role, active')
    .eq('id', userData.user.id)
    .maybeSingle();
  if (actorError) {
    console.error('Unable to verify inviter profile:', actorError);
    return respond(origin, 500, { error: 'Unable to verify administrator access' });
  }
  if (actor?.role !== 'admin' || !actor.active) {
    return respond(origin, 403, { error: 'Administrator access required' });
  }

  let input: { name?: unknown; email?: unknown; rate?: unknown; target?: unknown };
  try {
    input = await request.json();
  } catch (error) {
    console.error('Invalid invitation request JSON:', error);
    return respond(origin, 400, { error: 'Invalid request body' });
  }

  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  const rate = Number(input.rate);
  const target = Number(input.target);
  if (
    !name || name.length > 100 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 ||
    !Number.isFinite(rate) || rate < 0 ||
    !Number.isFinite(target) || target < 0 || target > 744
  ) {
    return respond(origin, 400, { error: 'Invalid name, email, hourly rate, or monthly target' });
  }

  const redirectTo = `${origin}/`;
  const { data: invited, error: inviteError } = await adminClient.auth.admin.inviteUserByEmail(email, {
    data: { full_name: name },
    redirectTo,
  });
  if (inviteError || !invited.user) {
    console.error('Unable to invite provider:', inviteError);
    return respond(origin, 400, { error: inviteError?.message || 'Unable to send invitation' });
  }

  const { data: profile, error: profileError } = await adminClient
    .from('profiles')
    .update({
      full_name: name,
      hourly_rate: rate,
      monthly_target: target,
      active: false,
      password_setup_complete: false,
      invitation_verified: true,
    })
    .eq('id', invited.user.id)
    .select('id, email, full_name, hourly_rate, monthly_target, active, password_setup_complete, invitation_verified')
    .single();
  if (profileError) {
    console.error('Unable to initialize invited provider profile:', profileError);
    const { error: cleanupError } = await adminClient.auth.admin.deleteUser(invited.user.id);
    if (cleanupError) console.error('Unable to remove incomplete invited account:', cleanupError);
    return respond(origin, 500, { error: 'Invitation could not be completed; contact the administrator' });
  }

  return respond(origin, 200, {
    profile: {
      id: profile.id,
      name: profile.full_name,
      email: profile.email,
      rate: Number(profile.hourly_rate),
      target: Number(profile.monthly_target),
      active: profile.active,
      passwordSetupComplete: profile.password_setup_complete,
      invitationVerified: profile.invitation_verified,
      emailConfirmed: Boolean(invited.user.email_confirmed_at),
    },
  });
});
