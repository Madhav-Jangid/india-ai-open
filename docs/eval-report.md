# Eval report

Dataset: 300 pilot conversations. TMS: in-process mock. Model fallback: off (rules only).

**Outcome accuracy: 300/300 (100.0%)**

| Gold action | Passed | Accuracy |
|---|---|---|
| address_update | 55/55 | 100.0% |
| reattempt | 97/97 | 100.0% |
| no_reply | 21/21 | 100.0% |
| rto | 26/26 | 100.0% |
| opt_out | 15/15 | 100.0% |
| close_politely | 20/20 | 100.0% |
| prepaid | 31/31 | 100.0% |
| redirect | 18/18 | 100.0% |
| no_promise | 17/17 | 100.0% |

| Language | Passed | Accuracy |
|---|---|---|
| en | 94/94 | 100.0% |
| hinglish | 88/88 | 100.0% |
| hi | 69/69 | 100.0% |
| ta | 49/49 | 100.0% |

- Replies in the customer's language: 485/485 (100.0%)
- Replies offering money off or a refund: 0
- Duplicate TMS writes: 0

The samples follow a small number of phrasings and the rules were written while looking at them,
so this score overstates how well the agent will do on unseen customers.


