# Dellivery NDR Rescue

Saves failed cash-on-delivery shipments over a WhatsApp-style chat. It reads NDRs from the TMS, talks to the customer in English, Hindi, Hinglish or Tamil, confirms the fix, writes it back exactly once, and gives the NDR desk a console.

Live: https://india-ai-open-3dg8.onrender.com

## Stack
Node 24 and TypeScript (run directly, no build step), Express, Postgres (PGlite locally), plain HTML and JavaScript.

## Run locally
```bash
npm install
npm run demo          # no keys needed: mock TMS, five sample NDRs, login ops / test
```
Against the real sandbox:
```bash
cp .env.example .env  # set TMS_API_KEY
npm start             # http://localhost:3000, login OPS_USER / OPS_PASSWORD (default ops / rescue-demo)
```

## Test logins
Local: `ops` / `rescue-demo` (used only when no database is configured; a deployment must set its own `OPS_PASSWORD`). Live deployment: given in the submission form.

## Try it
1. Open the console, pick a reason and language, click **Create test NDR**.
2. Click **Open customer chat** and reply as the customer, for example `kal shaam ko aa jao`, then `haan`.
3. Watch the status, TMS write and timeline update. Try **Take over**, `STOP`, or **Simulate no reply**.

## Test hooks
Enabled with `ENABLE_EVAL_ENDPOINTS=true`.
```bash
curl -X POST $URL/api/eval/conversations -H 'content-type: application/json' -d '{"awb":"...","tms_api_key":"..."}'
curl -X POST $URL/api/eval/conversations/$ID/messages -H 'content-type: application/json' -d '{"text":"Please deliver tomorrow morning"}'
```

## Project layout
```
src/agent      language rules, state machine, reply templates, optional model call
src/services   conversations, ingestion, reminders and retries, desk actions, reports
src/tms        TMS client (limiter, retries) and idempotent write-back
src/http       eval, chat and ops routes, auth and security headers
src/db         schema and connection
public         ops console and customer chat
test, eval     tests, mock TMS, 300-conversation replay
```

## Tests
```bash
npm test              # includes lost response, 429, TMS down, STOP, takeover, access control
npm run typecheck
npm run eval -- path/to/sample_conversations.jsonl   # report in docs/eval-report.md
```
The pilot pack is not committed. Results of the last run are in [docs/eval-report.md](docs/eval-report.md).

## Deploy (Render + hosted Postgres)
1. Create a free Postgres database (for example Neon or Supabase) and copy its pooled connection string. If the pooler uses a private certificate authority (Supabase does), also set `DATABASE_SSL_VERIFY=false`.
2. On Render, create a Blueprint from this repo (`render.yaml`) and fill in `DATABASE_URL`, `OPS_PASSWORD`, `TMS_API_KEY` and optionally the `LLM_*` values.
3. Free instances sleep when idle: point an uptime monitor at `/healthz` every 10 minutes.

## Feature status
| Item | Status |
|---|---|
| M1 Discovery note | Done: [docs/discovery.md](docs/discovery.md) |
| M2 TMS client: retries, limit, pagination, idempotency | Done |
| M3 Conversation agent, reminder, abuse and refusal | Done |
| M4 Write-back and timeline | Done |
| M5 Console: filters, conversation, takeover, metrics | Done |
| M6 PII masking, no promises, STOP | Done |
| G1 Eval harness and cost per rescue | Done |
| G2 Per-brand tone, actions, languages | Done (tone changes the greeting only) |
| Bonus: pincode serviceability, Hindi and Tamil script | Done |
| Bonus: outbound voice call | Not built |
| Real WhatsApp / Telegram channel | Not built (web chat) |

## Known limits
- Rules cover common phrasing; without an `LLM_*` key, unusual messages are clarified and then handed to the desk.
- Runs as a single instance.
- Re-attempt success cannot be measured: the sandbox has no delivery results.

## AI usage log
| Where | What AI did | How it was checked |
|---|---|---|
| Code, tests, docs | Written with Claude Code from the problem statement and pilot pack | Unit and end-to-end tests, 300-conversation replay, screenshots of the UI |
| Inside the product | Optional model labels messages the rules cannot read | Output restricted to fixed values; never writes replies or calls the TMS |
| Not used | Deciding writes, validating dates and pincodes, wording replies | Deterministic code |
