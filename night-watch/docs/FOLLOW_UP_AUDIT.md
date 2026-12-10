# Follow-up specification audit

## Baseline before changes

The existing project runs as one CommonJS Node.js process with Express, an isolated in-memory store per session, a deterministic compiler and an optional model fallback. The Render blueprint selects one instance. Baseline commit fa9c962 passed 314 automated tests.

| Requirement | Baseline classification | Evidence |
|---|---|---|
| HTTP routes and validation | COMPLETE AND VERIFIED | integration.test.js, validate.test.js and the existing HTTP chaos tool |
| Single-process ordering and gap handling | COMPLETE AND VERIFIED | session.test.js covers ordered commit, timeout and stale delivery. The official input sends start first. The multi-gap assumption remains documented. |
| Session isolation | PARTIALLY IMPLEMENTED | Basic balance and sequence isolation verified. Freeze state, payee flags, histories and hold capacity lacked a combined test. |
| Idempotency | PARTIALLY IMPLEMENTED | Existing tests cover pending duplicates, canonical hashing and hold capture. Cached responses after rules replacement and freeze lacked combined coverage. |
| Rule engine and compiler | INCORRECT | The deterministic compiler silently drops a clause in a flat conjunction with a historical fact. A direct audit run translated a 10-minute outgoing count and an amount check into a single outgoing-count comparison against the amount. |
| Facts and features | COMPLETE AND VERIFIED | Window and missing-value tests exercise all registered recipes. The inventory in the new prompt has three differences from the official table. Retain f.dev_people_60m, include the current transfer for f.cp_senders_30m, and limit f.cust_amt_60m to TRANSFER and LOGIN. |
| Ledger, holds, verdicts, capacity | PARTIALLY IMPLEMENTED | Capture, release, freeze, and fraudulent payees were tested. Zero capacity, midnight and mixed money races lacked targeted coverage. |
| Night 0 regression | PARTIALLY IMPLEMENTED | Seven expected responses and trace checked. A machine-readable report and an explicit post-processing duplicate check were missing. |
| Operations and restarts | ARCHITECTURALLY RISKY | State belongs to the process and a restart clears it. There was no process restart test or fixed-message logging for unexpected request failures. |
| Production HTTPS, provider call and 48-hour uptime | IMPLEMENTED BUT NOT VERIFIED | Render setup and the optional compiler integration exist. No confirmed deployment URL or provider credentials are available in this checkout. |

## Design and order of work

Keep the existing modules and public API. Fix condition grouping before leaf recognition so a historical comparison cannot swallow an adjacent clause. Exercise known feature definitions with independent inputs. Extend the replay tool to report fixture matches and duplicate checks as JSON while retaining the human-readable CLI. Add targeted tests around the existing session queue and ledger. Verify actual process startup and restart with isolated local ports. Use fixed diagnostic messages for unexpected failures.

The official sources remain authoritative. Keep the documented assumption for the final decision when multiple rules match. Keep all banking state process-local, which requires a single uninterrupted instance through evaluation. The optional model is only used during ruleset compilation.

## Verification after changes

| Dimension | Marks | Implementation status | Test evidence | Remaining risk |
|---|---:|---|---|---|
| Facts and Features | 18 | COMPLETE AND VERIFIED locally | features.test.js checks each recipe's keys, event types, boundaries and current-event behavior. pipeline.test.js checks the facts after a rules update. | Hidden fixtures are unavailable. Extreme derived balances still depend on JavaScript JSON number precision. |
| Rule Engine | 14 | COMPLETE AND VERIFIED for supported phrases | compiler.night0.test.js and compiler.variants.test.js verify exact trees, including compounded history conditions and unambiguous lists. evaluator.test.js verifies types and order. | Other paraphrases may need the optional model. The real provider and the grader's multi-match interpretation are unverified. |
| Concurrency | 12 | COMPLETE AND VERIFIED locally | adversarial.test.js covers mixed money events, holds and verdicts. chaos.js verifies a 30-payment race. | Live host latency and capacity are unverified. |
| Out-of-order Handling | 12 | COMPLETE AND VERIFIED locally | session.test.js, adversarial.test.js and replay.js cover gaps, stale requests, the 4→3 delivery wave and cross-midnight delivery. | The multi-gap assumption remains documented in DECISIONS.md. |
| Consequences | 12 | IMPLEMENTED BUT NOT VERIFIED against graded nights | pipeline.test.js and adversarial.test.js cover freeze, hold decisions and FRAUD payee propagation. The replay compares all published response fields. | Scored Taka outcomes require official labelled grader nights. |
| Ledger | 10 | COMPLETE AND VERIFIED locally | pipeline.test.js and adversarial.test.js verify exact balances and reservations for capacity, approval, capture, release, and internal settlement. | Runtime state is lost if the host restarts. |
| Idempotency | 9 | COMPLETE AND VERIFIED locally | session.test.js tests pending and completed requests. The replay checks the exact duplicate response, and adversarial.test.js checks the response after rules and balances change. | Cached replies are process-local. |
| Validation | 7 | COMPLETE AND VERIFIED locally | validate.test.js, integration.test.js and chaos.js check public codes and invalid-slot recovery. | Official requests with multiple simultaneous schema faults have no published error precedence. |
| Isolation | 6 | COMPLETE AND VERIFIED locally | adversarial.test.js separates freeze, payee sets, balances and rules. chaos.js runs 20 simultaneous nights. | One process and one instance remain deployment requirements. |

The local run passed 380 tests. Both replay modes verified all seven fixture deliveries and an exact duplicate of the money decision. Chaos passed. Load completed 310 requests with zero failures, p50 270 ms, p95 276 ms and a maximum of 277 ms on loopback. The restart test launched a fresh Node process and verified health, cleared session state and reinitialization. Production HTTPS, effective host uptime and the credentialed model call remain unverified.
