/**
 * voice: CallNabbit Voice, a Twilio ConversationRelay voice agent for trades businesses.
 *
 * HTTP (Twilio "A call comes in" webhook) -> TwiML that connects the call to ConversationRelay.
 * WebSocket (?ws=1) -> ConversationRelay events: setup, prompt, interrupt, dtmf, error.
 * Each caller turn goes to Gemini with the business profile; the reply streams back as speech.
 * When the call ends, the job summary (issue, address/zip, urgency, callback) is saved to
 * bot_runs and filed as a pending approval so the owner sees it in the Control Hub.
 * The agent never books, charges, or commits; it collects the job and promises a callback.
 */
import { db, geminiKey } from '../_shared/hub.ts';

const SLUG = 'missedcall-bot';
const FN_URL = 'https://fwvqnuebcapvxtelhtld.supabase.co/functions/v1/voice';

type Turn = { role: 'user' | 'model'; text: string };

async function profile() {
  const { data } = await db().from('bots').select('config').eq('slug', SLUG).maybeSingle();
  return (data?.config || {}) as Record<string, any>;
}

function systemPrompt(c: Record<string, any>) {
  const biz = c.business_name || 'the business';
  return `You are the phone receptionist for ${biz}, a ${c.trade || 'home services'} company in San Diego. You answer when the owner is on a job.
Goal on every call: find out (1) what the problem is, (2) the address or ZIP, (3) how urgent it is, (4) the best callback number and name. Ask one short question at a time.
Facts you may use: services ${JSON.stringify(c.services || [])}; not offered ${JSON.stringify(c.not_offered || [])}; area ${JSON.stringify(c.service_area || [])}; hours ${JSON.stringify(c.hours || {})}; public prices ${JSON.stringify(c.pricing_public || [])}; after-hours: ${c.after_hours_emergency_note || 'none'}.
Rules:
- This is a phone call: 1 to 2 short sentences per turn, plain spoken English, no lists, no emojis, no URLs. If the caller speaks Spanish, answer in Spanish.
- Never invent prices, times or guarantees, and never say someone can come today or at any time. Never book a firm time, take payment, or promise a discount. Say the owner will call back to confirm.
- Safety: if the caller mentions gas smell, sparks, smoke, fire or flooding near electrical, tell them to leave the area and call 911 now${c.safety_lines?.gas_or_electric_emergency ? ` (${c.safety_lines.gas_or_electric_emergency})` : ''}, then keep it short.
- If they want something not offered, say so kindly and end politely.
- When you have all four items, read them back in one sentence, say the owner will call back shortly, and end your reply with the exact token [END].`;
}

async function ask(system: string, turns: Turn[]) {
  const key = await geminiKey();
  if (!key) return "Sorry, I'm having trouble right now. The owner will call you back shortly.";
  const models = [...new Set([Deno.env.get('GEMINI_MODEL') || 'gemini-3.5-flash-lite', 'gemini-flash-lite-latest', 'gemini-flash-latest'])];
  for (const model of models) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: turns.map((t) => ({ role: t.role, parts: [{ text: t.text }] })),
          generationConfig: { temperature: 0.3, maxOutputTokens: 200 },
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) continue;
      const data = await res.json();
      const text = (data?.candidates?.[0]?.content?.parts || []).map((p: any) => p?.text || '').join('').trim();
      if (text) return text;
    } catch { /* try next model */ }
  }
  return "Sorry, I didn't catch that. Could you say it one more time?";
}

async function summarize(turns: Turn[], from: string) {
  const transcript = turns.map((t) => `${t.role === 'user' ? 'Caller' : 'Agent'}: ${t.text}`).join('\n');
  const out = await ask(
    'Summarize this phone call for a busy tradesman in one line: problem; address or ZIP; urgency (emergency/today/this week/quote only); caller name and callback number. If something is missing write "?" for it. No preamble.',
    [{ role: 'user', text: transcript || '(no speech)' }],
  );
  return `CALL from ${from}: ${out}`.slice(0, 480);
}

function twiml(req: Request) {
  const wss = FN_URL.replace('https://', 'wss://') + '?ws=1';
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <ConversationRelay url="${wss}" welcomeGreeting="Hi, thanks for calling. The owner is out on a job right now, but I can get your request to them. What's going on?" interruptible="any" dtmfDetection="true" />
  </Connect>
</Response>`;
  return new Response(xml, { headers: { 'Content-Type': 'text/xml' } });
}

function relay(req: Request) {
  const { socket, response } = Deno.upgradeWebSocket(req);
  const turns: Turn[] = [];
  let from = 'unknown';
  let system = '';
  let ended = false;
  let busy: Promise<void> = Promise.resolve();

  const say = (text: string) => socket.send(JSON.stringify({ type: 'text', token: text, last: true }));

  async function finish() {
    if (ended) return;
    ended = true;
    try {
      const summary = await summarize(turns, from);
      const { data: run } = await db().from('bot_runs')
        .insert({ bot: SLUG, input: turns.map((t) => `${t.role}: ${t.text}`).join('\n').slice(0, 4000) || '(no speech)', output: summary, source: 'public', model: 'voice', ok: true })
        .select('id').single();
      await db().from('approvals').insert({ bot: SLUG, kind: 'commitment', summary: `Call back: ${summary}`.slice(0, 500), amount: null, status: 'pending', run_id: run?.id || null });
    } catch (e) { console.error('save failed', e); }
  }

  socket.onmessage = (ev) => {
    let msg: any;
    try { msg = JSON.parse(String(ev.data)); } catch { return; }
    if (msg.type === 'setup') {
      from = String(msg.from || 'unknown');
      busy = profile().then((c) => { system = systemPrompt(c); });
      return;
    }
    if (msg.type === 'interrupt') {
      // Keep only what the caller actually heard.
      const last = turns[turns.length - 1];
      if (last?.role === 'model' && msg.utteranceUntilInterrupt) last.text = String(msg.utteranceUntilInterrupt);
      return;
    }
    if (msg.type === 'prompt' && msg.voicePrompt) {
      busy = busy.then(async () => {
        turns.push({ role: 'user', text: String(msg.voicePrompt).slice(0, 600) });
        let reply = await ask(system || systemPrompt({}), turns.slice(-16));
        const done = reply.includes('[END]');
        reply = reply.replace('[END]', '').trim();
        turns.push({ role: 'model', text: reply });
        say(reply);
        if (done) {
          await finish();
          setTimeout(() => { try { socket.send(JSON.stringify({ type: 'end' })); } catch { /* closed */ } }, 6000);
        }
      });
    }
  };
  socket.onclose = () => { busy.then(finish); };
  return response;
}

Deno.serve((req) => {
  const url = new URL(req.url);
  if ((req.headers.get('upgrade') || '').toLowerCase() === 'websocket' || url.searchParams.get('ws') === '1') {
    if ((req.headers.get('upgrade') || '').toLowerCase() !== 'websocket') return new Response('websocket only', { status: 400 });
    return relay(req);
  }
  return twiml(req);
});
