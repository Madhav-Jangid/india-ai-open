# Discovery note: NDR rescue pilot

## Users
| User | What they need |
|---|---|
| Customer with a failed delivery (COD) | Fix it in under a minute, in their own language, with no app to install. Be able to say no. |
| NDR desk executive (40 people, Gurugram) | See which cases need a person, read the history, take over, record the outcome. |
| Head of Last-Mile Operations (sponsor) | RTO rate, rescued shipments, cost per rescue, no broken promises. |
| TMS team | A client that stays inside 30 requests per minute and never double-books a courier. |

## Today's process
About 18% of COD shipments fail the first attempt. The desk calls from a spreadsheet, reaches about 35% of customers, and often after the parcel is already marked for return. Each return costs Rs 150 to 200.

The gap is **reach and speed**, not persuasion. So the pilot contacts every customer quickly on chat and automates the four things that have a TMS write: new slot, corrected address, prepaid switch, confirmed return.

## Success metrics (4 weeks, pilot brands)
| Metric | Today | Target | How it is measured |
|---|---|---|---|
| RTO rate | 31% | below 24% | returns / NDR shipments, compared with non-pilot brands over the same weeks |
| Re-attempt success | not given | above 70% | delivered / re-attempts booked by the agent |
| Median time to resolve | not given | below 2 h | resolution time minus failed-attempt time |
| Reach within 30 min | about 35% ever reached | every customer contacted | first message time minus failed-attempt time |
| Cost per rescue | unknown | at or below Rs 10 | model and message spend / rescued shipments |

"Rescued" means a re-attempt, address change or prepaid switch was confirmed by the TMS. A booked re-attempt is not a delivery: the sandbox has no delivery-outcome feed, so re-attempt success cannot be measured yet.

## Scope
- Ingest NDRs by polling, with the webhook as an extra signal.
- Chat in English, Hindi, Hinglish and Tamil, one flow per NDR reason.
- Confirm before every write. Idempotent write-back. Per-shipment timeline.
- One reminder, then the desk. STOP opts the customer out.
- Desk console with takeover, filters, metrics and simple per-brand settings.

## Not in scope, and why
| Left out | Reason |
|---|---|
| Real WhatsApp Business integration | Needs business verification and template approval, not possible in 5 days. The web chat uses the same service calls a WhatsApp webhook would. |
| Outbound voice calls | Chat and correct write-backs matter more. Next candidate for no-reply cases. |
| Free-form generated replies | A generated sentence can promise a discount. Templates cannot. |
| Discounts, refunds, delivery-fee waivers | Forbidden by the client. |
| Taking payment | The TMS sends the payment link. We only switch the payment mode. |
| Fraud or repeat-refuser scoring | No outcome history to learn from yet. |

## Risks
| Risk | Effect | Mitigation |
|---|---|---|
| TMS loses the response to a successful write | Courier gets the parcel twice | One stored idempotency key per decision, reused on every retry |
| Agent misreads a date or address | Wrong reschedule, lost trust | Read back and require a yes; validate date window and pincode; timeline shows what was said and sent |
| Unexpected phrasing or language | Case stalls | Model fallback, then desk handoff after three unclear messages |
| 2,000-event backlog against 30 requests per minute | First sync is slow; writes could starve | Polling is capped at half of the budget, and a quarter is kept for customer writes |
| Personal data leaving our systems | Legal breach | Masked logs; addresses never sent to the model |
| Someone else replies from the customer's phone | Wrong RTO | Confirmation step; "did not order" is re-asked once |
| Free hosting sleeps | Reminders and polling stop | External uptime ping on the health check |

## Week 1 of a real rollout
Reply rate within 30 minutes by brand and language; share of conversations that reach a confirmed outcome without a person; wrong-action complaints (target zero); unconfirmed or failed writes; handoff reasons, read by hand daily; delivery result of agent-booked re-attempts against desk-booked ones.
