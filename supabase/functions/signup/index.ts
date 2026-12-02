/**
 * signup: public "Start my free trial" for CallNabbit.
 * POST { business, owner, phone, email, trade, website? (honeypot) }
 * Writes a pending row to `approvals` (bot 'callnabbit', kind 'sell', amount 79)
 * so Levi sees the signup in the Control Hub. Never charges, never texts.
 */
import { clientHash, cors, db, json } from '../_shared/hub.ts';

const clean = (v: unknown, n: number) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, n);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(req) });
  if (req.method !== 'POST') return json(req, { error: 'POST only' }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    if (clean(body.website, 200)) return json(req, { ok: true }); // bot trap
    const business = clean(body.business, 120);
    const owner = clean(body.owner, 80);
    const phone = clean(body.phone, 30);
    const email = clean(body.email, 120);
    const trade = clean(body.trade, 60);
    const digits = phone.replace(/\D/g, '');
    if (!business || digits.length < 10) return json(req, { error: 'Please add your business name and a 10-digit phone number.' }, 400);
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json(req, { error: 'That email does not look right.' }, 400);

    const hash = await clientHash(req);
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const { count } = await db().from('bot_runs').select('id', { count: 'exact', head: true })
      .eq('bot', 'missedcall-bot').eq('model', 'signup').eq('client_hash', hash).gte('created_at', since);
    if ((count || 0) >= 5) return json(req, { error: 'Got it already. Levi will reach out soon.' }, 429);

    const summary = `NEW CALLNABBIT TRIAL: ${business}${trade ? ` (${trade})` : ''} · ${owner || 'owner'} · ${phone}${email ? ` · ${email}` : ''} · set up 14-day free trial, then $79/mo`;
    const { data: run } = await db().from('bot_runs')
      .insert({ bot: 'missedcall-bot', input: summary, output: 'signup recorded', source: 'public', client_hash: hash, model: 'signup', ok: true })
      .select('id').single();
    await db().from('approvals')
      .insert({ bot: 'missedcall-bot', kind: 'sell', summary: summary.slice(0, 500), amount: 79, status: 'pending', run_id: run?.id || null });
    return json(req, { ok: true });
  } catch (e) {
    console.error('signup failed', e);
    return json(req, { error: 'Something went wrong. Text Levi at (619) 972-6527.' }, 500);
  }
});
