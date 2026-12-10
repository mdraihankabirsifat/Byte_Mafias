# Night Watch — Byte_Mafias

**Byte City AI Hackathon, Mission 01 · RUET CSE Fest 2K27**

Night Watch is a real-time fraud decision API for the fictional Byte City Bank. It buffers out-of-order deliveries, processes events in sequence within each session, and returns decisions based on the active ruleset. Each session maintains its own balances, reservations, freezes, history and cached replies.

- **Public HTTPS base URL** [byte-mafias.onrender.com](https://byte-mafias.onrender.com)
- **Live health check** [GET /health](https://byte-mafias.onrender.com/health)
- **Source repository** [mdraihankabirsifat/Byte_Mafias](https://github.com/mdraihankabirsifat/Byte_Mafias)

[Design decisions](#design-decisions) · [Setup](#setup-and-run) · [API](#api) · [Worked example](#worked-example) · [Architecture](#architecture-and-stack) · [Testing](#testing) · [Deployment and submission](#deployment-and-submission) · [Credits](#ai-disclosure-and-credits)

## Design decisions

These three implementation choices cover cases the official documents leave open or describe differently.

| Case | What Night Watch does |
|---|---|
| **Multiple rules match (D2)** | The last match reached before evaluation ends supplies the decision. For example, a `HOLD` rule that allows evaluation to continue can be followed by a matching `DECLINE` rule, yielding `DECLINE`. Reason codes follow match order. Duplicate codes and redundant `NONE` values are removed. |
| **Consecutive sequences are missing** | One configured timeout covers the entire consecutive gap. If sequence 5 is waiting for 3 and 4 and both remain missing when the timer expires, the service processes 5. A valid later delivery of 3 or 4 receives `409 STALE_SEQ`. |
| **Optional fields used by history features** | The rule language refers to `LOGIN.amount` and `MFS_CASHOUT.device_id`, which the event schema omits. A valid whole-Taka amount contributes to `f.cust_amt_60m`, and a string device ID lets an eligible cash-out contribute to `f.dev_big_60m`. Missing, null, or incorrectly typed values are ignored for those calculations. |

[Full design decisions and specification references](night-watch/docs/DECISIONS.md)

## Setup and run

Install Node.js 18 or newer and npm. From the repository root, run the following commands. On Windows PowerShell, use `npm.cmd` if the shell blocks the npm PowerShell script.

```sh
cd night-watch
npm ci
npm test
npm start
```

Open [Night Watch locally](http://localhost:3000/) and select **Run Night 0 demonstration**. The dashboard replays the official synthetic events through the local API in a fresh session. It shows delivery order, HTTP status, decisions and balances, with expandable JSON for each successful response.

| Environment variable | Default or purpose |
|---|---|
| `PORT` | `3000` locally. Render supplies its own port. |
| `LLM_API_KEY` | Optional OpenAI API key for rule translation fallback. |
| `LLM_MODEL` | Optional fallback model supporting Chat Completions with JSON-object output and temperature 0. |

Set environment variables in the shell or hosting dashboard. The deterministic parser works without model credentials. [.env.example](night-watch/.env.example)

Use `BASE_URL` to point the replay, chaos and load tools at a different service. The tools default to `http://127.0.0.1:3000`.

## API

| Method and route | Behavior |
|---|---|
| `GET /health` | Returns HTTP 200 with `{"status":"ok"}`. |
| `POST /decide` | Accepts one event as a JSON object and returns one synchronous response. Successful control and history events return `ACK`. Money events return `APPROVE`, `HOLD` or `DECLINE` with reason codes, matched rule IDs, actions, available balance and an explanation. Events that reach rule evaluation include the requested facts. |

Each request has a `session_id`, a `seq`, a `type`, an event time `ts` and a receipt time `received_at`. Sequence 1 starts the session. The processor uses `seq` for ordering and `ts` for feature windows and analyst capacity. An identical retry receives the original response. [Specification map](night-watch/docs/SPEC_NOTES.md)

| HTTP | Error codes | When it happens |
|---|---|---|
| 400 | `MALFORMED_JSON`, `MISSING_FIELD`, `INVALID_FIELD`, `UNKNOWN_TYPE`, `UNKNOWN_SESSION`, `UNKNOWN_ACCOUNT` | Request or session validation fails. The sequence stays available for a corrected delivery. |
| 409 | `PAYLOAD_MISMATCH` | A sequence already exists with a different payload. |
| 409 | `STALE_SEQ` | The session advanced past a missing sequence before the delivery arrived. |
| 422 | `COMPILATION_FAILED` | A start or update could not compile. The sequence is consumed. A failed start keeps its configured default with no compiled rules, and a failed update keeps the previous ruleset. |

From a second terminal, check the service and replay the published Night 0 fixture.

```sh
cd night-watch
curl --fail http://127.0.0.1:3000/health
node tools/replay.js
```

Use `curl.exe` in Windows PowerShell.

### Worked example

Start a synthetic night with one account holding 1,000 Taka. Save this request as `session-start.json`.

```json
{
  "session_id": "README-DEMO-01",
  "seq": 1,
  "type": "SESSION_START",
  "ts": "2026-12-10T22:00:00+06:00",
  "received_at": "2026-12-10T22:00:00+06:00",
  "config": {
    "night_start": "2026-12-10T22:00:00+06:00",
    "night_end": "2026-12-11T02:00:00+06:00",
    "hold_capacity_per_hour": 1,
    "gap_timeout_ms": 1500,
    "accounts": [
      {"account_id": "A-DEMO", "customer_id": "C-DEMO", "balance": 1000}
    ],
    "rules": {
      "version": "demo-v1",
      "default": {"decision": "APPROVE", "reason": "NONE"},
      "rules": [
        {
          "id": "R-DEMO",
          "priority": 10,
          "enabled": true,
          "text": "If both the available balance is at least 300 Taka and the amount is at least 300 Taka, hold it as mule activity and keep checking the rest."
        }
      ]
    }
  }
}
```

Save this 300 Taka transfer as `transfer.json` and send it after the start receives its ACK.

```json
{
  "session_id": "README-DEMO-01",
  "seq": 2,
  "type": "TRANSFER",
  "ts": "2026-12-10T22:01:00+06:00",
  "received_at": "2026-12-10T22:01:00+06:00",
  "customer": {
    "id": "C-DEMO",
    "segment": "SALARIED",
    "age_band": "26-35",
    "account_age_days": 365,
    "last_active_days": 1,
    "avg_monthly_out": 1000,
    "home_geo": "Dhaka"
  },
  "account_id": "A-DEMO",
  "amount": 300,
  "rail": "NPSB",
  "device_id": "D-DEMO",
  "geo": "Dhaka",
  "counterparty": {
    "account_id": "X-DEMO",
    "bank": "Example Bank",
    "name": "Example Payee",
    "first_seen": null
  }
}
```

```sh
curl --fail -H "Content-Type: application/json" --data-binary '@session-start.json' http://127.0.0.1:3000/decide
curl --fail -H "Content-Type: application/json" --data-binary '@transfer.json' http://127.0.0.1:3000/decide
```

The transfer returns HTTP 200 and reserves 300 Taka. The reported fact is the 1,000 Taka available **before** the decision. The response balance is the 700 Taka still available **after** the hold.

```json
{
  "decision": "HOLD",
  "reason_codes": ["MULE_ACTIVITY"],
  "matched_rules": ["R-DEMO"],
  "actions": [],
  "balance_after": 700,
  "facts": {"account.balance": 1000},
  "explanation": "HOLD (MULE_ACTIVITY) after applying R-DEMO. Facts: {\"account.balance\":1000}."
}
```

Resend the same transfer to observe idempotency. To start a fresh demo, change `session_id` in both files.

## Architecture and stack

The service uses JavaScript (CommonJS), Node.js, Express and an in-memory store in one serving process.

```mermaid
flowchart LR
    Input["HTTP event"] --> Schema["Validate shape and session"]
    Schema --> Queue["Order by sequence and check retries"]
    Queue --> Pipeline["Apply decision pipeline"]
    Rules["Active ruleset and processed history"] --> Pipeline
    Pipeline --> Ledger["Apply ledger and hold updates"]
    Ledger --> Cache["Store and return response"]
```

| Module | Responsibility |
|---|---|
| `server.js` and `validate.js` | HTTP routes, event schemas and public error responses |
| `session.js` | Session isolation, sequence ordering, gap expiry and original-response replay |
| `compiler.js`, `keywords.js` and `evaluator.js` | English-rule translation, published vocabulary and typed condition evaluation |
| `features.js` and `timeutil.js` | History-based facts and inclusive event-time windows in Bangladesh time |
| `pipeline.js` | Credits, debits, holds, freeze actions, analyst verdicts and settlement |

Rule updates replace the active ruleset and retain prior history. Duplicate deliveries return the original response, including after a rules update. Internally, a hold reserves funds until an analyst releases or captures it. [Module interfaces](night-watch/docs/INTERFACES.md)

### Decision pipeline

1. Credit salary and remittance events immediately, including credits to frozen accounts.
2. Decline money-out from a frozen account.
3. Decline money-out that exceeds available funds.
4. Evaluate the enabled rules in priority order, then by rule ID for ties. Use the active ruleset’s default when no rule matches.
5. Enforce the event’s Dhaka-hour hold limit. An overflow hold becomes an approval with `HOLD_CAPACITY_EXCEEDED`.
6. Apply a freeze when the final decision and matched rules meet the freeze conditions.
7. Apply ledger effects and cache the response under the event’s sequence.

An approved internal transfer credits the receiver immediately. A held internal transfer credits the receiver on a `LEGIT` verdict. A `FRAUD` verdict releases an open hold and flags the payee of an applicable transfer. Resolving a hold leaves the hour’s consumed capacity unchanged. [Ledger rules in the problem statement](Problem%20statement/Night_Watch_Problem_Statement.pdf#page=13)

### Rule translation and facts

The compiler parses spoken rules into typed conditions, validates the resulting trees, and caches successful translations. OpenAI fallback is available when both optional model variables are set. Facts are read from event fields, ledger state and processed session history. The service uses event timestamps for inclusive historical windows and returns required built-in and historical facts, including null for missing values. [Rule Language](Problem%20statement/Night_Watch_Rule_Language.pdf)

## Testing

`npm test` runs the official Night 0 cases first, then the curated and deep fixtures in `night-watch/Edge Cases/`, then the remaining unit and integration tests. It starts temporary HTTP servers as needed. Git ignores the separate root `Edge Cases/` copy.

Run the standalone tools from `night-watch/` with the server running.

```sh
node tools/replay.js
node tools/chaos.js
node tools/loadgen.js
```

Replay checks the seven official deliveries and verifies that a duplicate gets its original response. Add `--json` for machine-readable results. Chaos exercises out-of-order delivery, gaps, conflicts, concurrent payments and isolated sessions. The load test reports failures and p50, p95 and maximum latency. [Grader audit](night-watch/docs/AUDIT.md) · [Follow-up audit](night-watch/docs/FOLLOW_UP_AUDIT.md)

| Local suite | Workload |
|---|---|
| Official Night 0 | 7 published deliveries plus a duplicate check |
| Curated fixtures | 31 deliveries across 7 nights |
| Deep fixtures | 372 deliveries across 61 nights using the checked-in expectation corrections |
| Remaining tests | Compiler variants, ledger effects, validation, deadlines, isolation and HTTP behavior |

### PowerShell output

The screenshot shows the earlier 420-test run, including the 31 curated and 372 deep deliveries. The current suite also checks that the dashboard serves the Night 0 inputs without exposing the answer key.

![PowerShell test output showing Night 0 first, followed by the edge fixtures and remaining tests, with zero failures](night-watch/docs/screenshots/powershell-tests.png)

The local health endpoint returned `{"status":"ok"}` and all seven official Night 0 responses matched.

![PowerShell output showing a successful local health check and seven matching Night 0 responses](night-watch/docs/screenshots/powershell-night0.png)

### Replay the deep edge cases

```powershell
node tools/replay.js --fixture "Edge Cases/Night_Watch_Deep_Edge_Cases.json" --allow-optional-facts
node tools/replay.js --fixture "Edge Cases/Night_Watch_Deep_Edge_Cases.json" --expectations "Edge Cases/Night_Watch_Deep_Expectation_Corrections.json" --allow-optional-facts
```

The first command checks the supplied expectations. The second applies the companion corrections in memory to reconcile fixture discrepancies with the published rules. The optional-facts flag accepts the official equivalence between omitted facts and an empty object on responses that skip rule evaluation.

## Deployment and submission

Render builds from `night-watch/` with `npm ci` and starts the process with `npm start`. One serving instance keeps the in-memory sessions together. Record the exact commit shown by the hosting dashboard when preparing the submission. [Render configuration](render.yaml) · [Public health endpoint](https://byte-mafias.onrender.com/health)

To check the public deployment from `night-watch/` in PowerShell, run the same tools with `BASE_URL` set to the Render origin.

```powershell
$env:BASE_URL = 'https://byte-mafias.onrender.com'
curl.exe --fail "$env:BASE_URL/health"
node tools/replay.js
node tools/chaos.js
node tools/loadgen.js
```

The competition expects the public health endpoint to become ready within 90 seconds and each `POST /decide` request to finish within 8 seconds, including any gap waiting or compilation. Keep the same serving process available during evaluation because a restart clears the session state. [Problem statement timing and reliability](Problem%20statement/Night_Watch_Problem_Statement.pdf#page=15)

## AI disclosure and credits

| Tool or source | Use |
|---|---|
| OpenAI Codex | Assisted with implementation, test coverage, debugging and documentation. |
| OpenAI Chat Completions API | Optional runtime fallback for translating spoken rules. The operator selects the model through `LLM_MODEL` when enabling the fallback. |
| Node.js and its standard libraries | JavaScript runtime, HTTP client, hashing and test runner. |
| Express | HTTP routing and request handling. [Express project](https://expressjs.com/) |
| Render | HTTPS hosting. [Render](https://render.com/) |
| Department of CSE, RUET | Competition problem statement, rule language and official Night 0 fixture. [Problem statement](Problem%20statement/Night_Watch_Problem_Statement.pdf) · [Rule Language](Problem%20statement/Night_Watch_Rule_Language.pdf) · [Night 0 fixture](night-watch/fixtures/night0.json) |

**Team Byte_Mafias** — Sajib, Sifat, Ifat and Atul.

The Mission 01 submission materials are the public HTTPS URL, the repository and deployed commit hash, and the explanation video specified in the Night Watch statement. [Byte City official rulebook §3.1 and §4.1](https://csefest.ruet.ac.bd/media/documents/2026-12/968f6c68-e94f-43de-a58d-06efd47c7ff7.pdf#page=5) · [Night Watch submission instructions §13](Problem%20statement/Night_Watch_Problem_Statement.pdf#page=15)
