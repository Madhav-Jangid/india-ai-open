# Dellivery NDR Rescue

Saves failed cash-on-delivery shipments over a WhatsApp-style chat. It reads NDRs from the TMS, talks to the customer in English, Hindi, Hinglish or Tamil, confirms the fix, writes it back exactly once, and gives the NDR desk a console.

Live: https://india-ai-open-3dg8.onrender.com (console login `ops` / `ndr-demo-2026`)

![CI](https://github.com/Madhav-Jangid/india-ai-open/actions/workflows/ci.yml/badge.svg)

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
npm start             # http://localhost:3000, login ops / rescue-demo
```

## Test logins
| Where | User | Password |
|---|---|---|
| Live console | `ops` | `ndr-demo-2026` |
| Local, `npm start` | `ops` | `rescue-demo` |
| Local, `npm run demo` | `ops` | `test` |

The live login is public on purpose. It opens sandbox data only, and names, phone numbers and street addresses are masked. Customers need no login: each chat link carries its own signed token.

## Try it
1. Open the console, pick a reason and language, click **Create test NDR**.
2. Click **Open the customer chat** and reply as the customer, for example `kal shaam ko aa jao`, then `haan`.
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
npm test              # under 30 seconds
npm run typecheck
npm run eval -- path/to/sample_conversations.jsonl   # report in docs/eval-report.md
```
| File | Checks |
|---|---|
| `test/conversations.txt` | 844 conversations in four languages, one per line, compared with what reached the TMS |
| `test/flow.test.ts` | Lost response, 429, 422, TMS down, two answers at once, STOP, return then re-book, access control |
| `test/console.test.ts` | Desk actions, metrics, filters, brand settings |
| `test/nlu.test.ts`, `test/privacy.test.ts` | Single functions, PII masking |

The pilot pack is not committed. Results of its last replay are in [docs/eval-report.md](docs/eval-report.md).

## Deploy (Render + hosted Postgres)
1. Create a free Postgres database (for example Neon or Supabase) and copy its pooled connection string. `render.yaml` sets `DATABASE_SSL_VERIFY=false` because Supabase's pooler uses a private certificate authority. Set it to `true` for a database with a public certificate.
2. On Render, create a Blueprint from this repo (`render.yaml`) and fill in `DATABASE_URL`, `OPS_PASSWORD`, `TMS_API_KEY` and optionally the `LLM_*` values.
3. Free instances sleep when idle. `.github/workflows/keep-awake.yml` calls `/healthz` every 10 minutes; change the address in it for your own deployment.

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
| G2 Per-brand tone, actions, languages, reminder | Done (tone changes the greeting only) |
| Bonus: pincode serviceability, Hindi and Tamil script | Done |
| Bonus: outbound voice call | Not built |
| Real WhatsApp / Telegram channel | Not built (web chat) |

## Known limits
- Rules cover common phrasing. In the last blind round, 221 of 240 conversations written by testers who had not seen the rules were right the first time (92%); the misses were then fixed and added to the tests. The live deployment runs without a model key, so an unusual message is asked again and, after three, handed to the desk.
- Runs as a single instance.
- Running cost is ₹0: web chat, free hosting and no model key. For a paid channel or model, set the rates in `.env.example` and the console works out the cost per rescue.
- In the sandbox every test NDR has the same phone number, so there a STOP covers one shipment. For all other NDRs it covers the phone number.
- Re-attempt success cannot be measured: the sandbox has no delivery results.

## AI usage log
| Where | What AI did | How it was checked |
|---|---|---|
| Code, tests, docs | Written with Claude Code from the problem statement and pilot pack | Unit and end-to-end tests, 300-conversation replay, full chats against the real sandbox, the console driven in a browser |
| Finding faults | Separate AI sessions audited the code and wrote customer conversations without seeing the rules | Every reported fault was reproduced before it was fixed; the cases are now in `test/conversations.txt` |
| Inside the product | Optional model labels messages the rules cannot read | Output restricted to fixed values; never writes replies or calls the TMS |
| Not used | Deciding writes, validating dates and pincodes, wording replies | Deterministic code |
