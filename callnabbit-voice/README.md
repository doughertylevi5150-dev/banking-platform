# CallNabbit Voice

A real-time voice AI receptionist for one-person trades businesses (plumbers, HVAC, electricians, detailers).
When the owner is under a sink and can't pick up, CallNabbit answers the call, asks what's wrong, gets the
address or ZIP, how urgent it is, and a callback number, then puts a one-line job summary in the owner's
Control Hub. It never books, quotes, or charges; it hands the owner a ready-to-call lead.

Built for the Twilio Voice AI Hackathon (Track 1: The Voice AI Agent).

## How it works

```
Caller -> Twilio phone number -> "A call comes in" webhook (HTTP POST)
       -> voice function returns TwiML <Connect><ConversationRelay url="wss://.../voice?ws=1">
       -> Twilio ConversationRelay does speech-to-text, text-to-speech and turn-taking
       -> voice function (WebSocket) sends each caller turn to Google Gemini with the business profile
       -> reply streamed back as speech; interruptions trim what the caller actually heard
       -> on wrap-up: Gemini summarizes the call -> Supabase (bot_runs + pending approval for the owner)
```

- Code: [`supabase/functions/voice/index.ts`](../supabase/functions/voice/index.ts) (Deno, Supabase Edge Functions)
- Business profile: `bots` table row `missedcall-bot` (services, area, hours, public prices, safety lines)
- Safety: gas smell, sparks, smoke -> tells the caller to leave and call 911 first
- Spanish callers get Spanish answers

## Run it

1. Deploy: `supabase functions deploy voice --no-verify-jwt` and set `GEMINI_API_KEY`.
2. In the Twilio console, set your number's "A call comes in" webhook to `https://<project>.supabase.co/functions/v1/voice` (HTTP POST).
3. Call the number.

License: MIT (see the repo root `LICENSE`).
