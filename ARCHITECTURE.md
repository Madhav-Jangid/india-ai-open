# Architecture

One Node process serves the API, the chat, the console and three background loops. Postgres holds all state.

```mermaid
flowchart LR
  TMS[Dellivery TMS] -- poll every 5 min --> ING[Ingestion]
  TMS -- ndr.created webhook --> ING
  ING --> DB[(Postgres)]
  CHAT[Customer chat / eval hooks] --> SVC[services]
  SVC --> AG[agent/machine.ts]
  AG --> NLU[agent/nlu.ts rules]
  AG -. only if rules fail, masked text .-> LLM[Model API]
  AG -- confirmed action --> WB[tms/writeback.ts]
  WB -- Idempotency-Key --> CL[tms/client.ts]
  CL --> TMS
  SVC --> DB
  CONSOLE[Ops console] --> SVC
  LOOPS[reminders / reconcile / poll] --> SVC
```

## Components
| Path | Responsibility |
|---|---|
| `src/tms/client.ts` | Every TMS call: per-key rate limiter, timeout, retry with backoff and jitter, `Retry-After` |
| `src/tms/writeback.ts` | Operations, idempotency keys, write status |
| `src/agent/nlu.ts`, `address.ts` | Language, intent, date, slot and address parsing |
| `src/agent/machine.ts` | State machine: state and message in, replies and at most one confirmed action out |
| `src/agent/replies.ts` | All customer-facing text in four languages |
| `src/agent/llm.ts` | Optional classifier for messages the rules cannot read |
| `src/services/` | Conversations, ingestion, reminders and retries, desk actions, masked reports |
| `src/http/` | Routes, auth, security headers |
| `src/server.ts` | Startup and background loops |

## The rule the design follows
The model may only label a message. Code validates, authorises and writes. A customer hears "done" only after the TMS accepted the write.

## Conversation lifecycle
`active` → `confirming` → `writing` → `resolved`. Side exits: `closed` (abuse), `handoff` (no reply after reminder, unclear three times, action not allowed, write rejected), `opted_out`, `superseded` (conversation restarted). `owner` (`ai` or `human`) is separate from status.

## Data model
| Table | Key | Holds |
|---|---|---|
| `tenants` | hash of TMS key | the key, encrypted with AES-256-GCM |
| `shipments` | (tenant, awb) | NDR fields, customer, address, `recovery_status` |
| `conversations` | id | agent state (JSON), owner, reminder and resolve times, token counts |
| `messages` | id | sender and text |
| `operations` | (tenant, idempotency key) | action, `pending` / `confirmed` / `unknown` / `failed` / `superseded` |
| `events` | id | append-only per-shipment timeline |
| `opt_outs` | (tenant, hash of phone) | customers who said STOP |
| `brands` | name | tone, allowed actions, languages, reminder on/off |

## Ingestion
Polling walks `next_page` until it is null. The webhook body is treated only as a hint: the NDR is read back from the TMS. An NDR already stored is skipped, so polling and webhook cannot create duplicates. Each sweep contacts up to `AUTO_START_LIMIT` uncontacted shipments, newest first.

## Rate limiting
A sliding one-minute window per API key, 29 requests. Polling may use only 60% of it. A `429` pauses every caller of that key for `Retry-After`.

## Idempotent write-back
1. Build the key `ndr:<ndr_id>:<action>:v<n>` and store the operation **before** sending.
2. Retry 5xx and network errors with the **same** key.
3. Still unconfirmed: mark `unknown`, tell the customer it is not confirmed, and let the reconcile loop re-send the same key.
4. The same decision repeated returns the existing operation, so no second request.
5. A changed decision gets the next version and marks older unfinished ones `superseded`, so a late retry cannot overwrite the newer choice.

The same path serves the chat, the eval hooks and the desk.

## Human takeover and concurrency
Messages, takeover and reminders for one conversation run through one in-memory queue, so they cannot interleave. While `owner = human` the agent stores customer messages and stays silent. STOP is still honoured.

## Security and PII
- Logs go through one function that removes phone numbers, pincodes, emails and keys.
- The model is never called in the address flow or for text that looks like an address; other text is masked first.
- The console API returns masked name, phone and address. Chat history is shown with numbers redacted.
- Console uses Basic auth over HTTPS, JSON-only writes (blocks cross-site form posts). Chat links carry an HMAC token. Webhook URL carries a secret path.
- Every response carries a content security policy, `nosniff`, `no-referrer` and HSTS headers.
- The desk can only open conversations of its own TMS account.
- A TMS key sent to the eval hooks is stored only after the TMS accepts it.
- A deployment refuses to start without its own secrets.
- The eval hooks take no login, as the test contract requires; they exist only when `ENABLE_EVAL_ENDPOINTS=true` and need a valid TMS key.

## Trade-offs
| Choice | Gain | Cost |
|---|---|---|
| Rules first, model as fallback | Predictable, free, testable, no PII to the model for common cases | Unusual phrasing needs the model or a person |
| Template replies | No false promises, exact translations | Stiffer conversation |
| Single process, in-memory locks and limiter | Simple and correct at pilot size | Cannot run two instances; would need a shared limiter and row locks |
| Postgres tables as the queue (no broker) | One dependency | Loops poll the database |
| Database certificate check can be switched off | Works with free-tier poolers | Weaker against interception when off; pin the CA in production |
| Customer PII stored in our database in clear | Needed to run conversations and match opt-outs | Needs disk encryption and retention limits |

## What I would do next
Real WhatsApp channel, voice call for no-reply cases, delivery-outcome feed to measure re-attempt success, shared rate limiter for more than one instance, data retention job.
