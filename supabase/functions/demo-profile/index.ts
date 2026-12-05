import { createClient } from 'npm:@supabase/supabase-js@2.89.0';

declare const EdgeRuntime: { waitUntil(task: Promise<void>): void } | undefined;

const url = Deno.env.get('SUPABASE_URL')!;
const publicKey = Deno.env.get('SUPABASE_ANON_KEY')!;
const adminKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const aliasSecret = Deno.env.get('DEMO_PROFILE_ALIAS_SECRET')!;
const clientOptions = { auth: { persistSession: false, autoRefreshToken: false } };
const website = 'https://khabibullinrodion-beep.github.io';
const nicknamePattern = /^[\p{Script=Latin}\p{Script=Cyrillic}0-9_-]{3,24}$/u;
const telegramPattern = /^[a-z][a-z0-9_]{2,31}$/i;
const encoder = new TextEncoder();

async function internalEmail(nickname: string) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(aliasSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const hash = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(nickname.toLocaleLowerCase('ru'))));
  const prefix = Array.from(hash.slice(0, 24), byte => byte.toString(16).padStart(2, '0')).join('');
  return `demo-${prefix}@example.invalid`;
}

async function notifyRegistration(webhook: string, key: string, userId: string) {
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(webhook)) {
    console.warn('Telegram registration notification: invalid Apps Script URL');
    return;
  }

  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(`registration:${userId}`)));
  const eventId = `registration-${Array.from(hash.slice(0, 16), byte => byte.toString(16).padStart(2, '0')).join('')}`;
  const body = JSON.stringify({
    key,
    event_id: eventId,
    data: { text: 'В приложении «Вдох-выдох» зарегистрирован новый профиль.' },
  });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const signal = AbortSignal.timeout(20_000);
    let response: Response;
    try {
      response = await fetch(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        redirect: 'manual',
        signal,
      });
      if (response.status === 302 || response.status === 303) {
        const location = response.headers.get('Location');
        if (!location?.startsWith('https://script.googleusercontent.com/')) break;
        // Apps Script serves only the response body at this one-time URL.
        response = await fetch(location, { redirect: 'error', signal });
      }
    } catch {
      continue;
    }
    if (response.status === 429 || response.status >= 500) continue;
    if (!response.ok) break;

    const result = await response.json().catch(() => null);
    if (result?.ok === true && result.event_id === eventId && Number.isInteger(result.result?.message_id)) {
      console.info('Telegram registration notification delivered', eventId);
      return;
    }
    if (result?.code !== 'BUSY' && result?.code !== 'JOURNAL_UNAVAILABLE') break;
  }
  console.warn('Telegram registration notification could not be confirmed', eventId);
}

Deno.serve(async (request) => {
  const origin = request.headers.get('Origin');
  const allowed = origin === website || /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(origin ?? '');
  const headers = {
    'Access-Control-Allow-Origin': allowed ? origin! : website,
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  };
  const reply = (body: object, status = 200) => Response.json(body, { headers, status });

  if (origin && !allowed) return reply({ error: 'forbidden' }, 403);
  if (request.method === 'OPTIONS') return new Response(null, { headers, status: 204 });
  if (request.method !== 'POST') return reply({ error: 'method' }, 405);
  if (!url || !publicKey || !adminKey || !aliasSecret) return reply({ error: 'unavailable' }, 503);

  let action: unknown;
  let nickname: unknown;
  let password: unknown;
  let name: unknown;
  let telegram: unknown;
  try {
    const text = await request.text();
    if (text.length > 2048) return reply({ error: 'invalid_input' }, 400);
    ({ action, nickname, password, name, telegram } = JSON.parse(text));
  } catch {
    return reply({ error: 'invalid_input' }, 400);
  }
  const login = typeof nickname === 'string' ? nickname.normalize('NFKC').trim() : '';
  if ((action !== 'register' && action !== 'login') || !nicknamePattern.test(login) ||
      typeof password !== 'string' || Array.from(password).length < 6 || encoder.encode(password).length > 72) {
    return reply({ error: 'invalid_input' }, 400);
  }
  const displayName = typeof name === 'string' ? name.normalize('NFKC').trim() : '';
  const telegramHandle = typeof telegram === 'string' ? telegram.normalize('NFKC').trim().replace(/^@/, '') : '';
  if (action === 'register') {
    if (!displayName || displayName.length > 80 || /\p{C}/u.test(displayName)) return reply({ error: 'invalid_name' }, 400);
    if (!telegramPattern.test(telegramHandle)) return reply({ error: 'invalid_telegram' }, 400);
  }

  const token = request.headers.get('Authorization')?.match(/^Bearer (.+)$/i)?.[1];
  if (!token) return reply({ error: 'session_required' }, 401);

  try {
    const auth = createClient(url, publicKey, clientOptions);
    const { data: { user: actor }, error: actorError } = await auth.auth.getUser(token);
    if (actorError || !actor) return reply({ error: 'session_required' }, 401);

    const admin = createClient(url, adminKey, clientOptions);
    const { data: canProceed, error: limitError } = await admin.rpc('take_demo_profile_attempt', {
      p_actor_id: actor.id, p_action_name: action,
    });
    if (limitError) return reply({ error: 'unavailable' }, 503);
    if (!canProceed) return reply({ error: 'rate_limit' }, 429);

    const email = await internalEmail(login);
    if (action === 'register') {
      if (!actor.is_anonymous) return reply({ error: 'profile_exists' }, 409);
      const { data: taken, error: lookupError } = await admin.rpc('demo_profile_alias_taken', { p_alias: email });
      if (lookupError) return reply({ error: 'unavailable' }, 503);
      if (taken) return reply({ error: 'nickname_taken' }, 409);
      const { error } = await admin.auth.admin.updateUserById(actor.id, {
        email, password, email_confirm: true,
        app_metadata: { demo_nickname: login, demo_profile_name: displayName, demo_profile_telegram: telegramHandle },
      });
      if (error) {
        if (error.code === 'email_exists' || error.code === 'user_already_exists' || error.code === 'identity_already_exists') {
          return reply({ error: 'nickname_taken' }, 409);
        }
        if (error.code === 'weak_password' || error.code === 'validation_failed') return reply({ error: 'invalid_input' }, 400);
        const { data: claimed } = await admin.rpc('demo_profile_alias_taken', { p_alias: email });
        if (claimed) return reply({ error: 'nickname_taken' }, 409);
        return reply({ error: 'unavailable' }, 503);
      }
      const webhook = Deno.env.get('TELEGRAM_APPS_SCRIPT_URL');
      const integrationKey = Deno.env.get('TELEGRAM_INTEGRATION_KEY');
      if (webhook && integrationKey) {
        const notification = notifyRegistration(webhook, integrationKey, actor.id).catch(() => {
          console.warn('Telegram registration notification failed');
        });
        if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(notification);
        else await notification;
      }
    }

    const { data, error } = await auth.auth.signInWithPassword({ email, password });
    if (error?.status === 429) return reply({ error: 'rate_limit' }, 429);
    if (error || !data.session) {
      if (action === 'register') return reply({ error: 'profile_created_login_needed' }, 409);
      if (error?.code === 'invalid_credentials') return reply({ error: 'invalid_credentials' }, 400);
      return reply({ error: 'unavailable' }, 503);
    }
    return reply({ access_token: data.session.access_token, refresh_token: data.session.refresh_token });
  } catch {
    return reply({ error: 'unavailable' }, 503);
  }
});
