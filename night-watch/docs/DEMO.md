# Night Watch demonstration

Target length about four minutes. Record from the tested release. Use a clean terminal, keep secrets out of the recording and replace the sample endpoint with the deployed URL once available.

| Time | Show | Narration |
|---|---|---|
| 0:00–0:30 | GET /health and the Night 0 deliveries | Night Watch acts as a synthetic bank's risk desk service. The grader delivers one event per request. A night can contain live rule changes, duplicate deliveries and concurrent payments. The service answers with the decision, reasons and updated available balance. |
| 0:30–1:00 | src/server.js, src/session.js and src/pipeline.js | Express handles HTTP. Each session owns its ledger and queue. Rule compilation can run while an event waits, but its ruleset becomes active only when that event reaches its turn. The internal trace records the facts, matches and state effects that produced each response. |
| 1:00–1:45 | fixtures/night0.json and tools/replay.js | The fixture sends sequence 4 before 3. Sequence 4 waits until 3 commits. Canonical payload hashing lets an identical pending duplicate await the same response. A changed payload gets PAYLOAD_MISMATCH. If a gap times out, a later delivery of the skipped event gets STALE_SEQ. |
| 1:45–2:30 | src/pipeline.js and the Night 0 sequence 6 response | We credit incoming money, check freeze, check funds, evaluate rules, enforce analyst capacity, apply freezes, then settle. The fixture's 15,000 Taka HOLD reserves money and lowers available balance from 80,000 to 65,000. A fraud verdict releases an open hold. A legitimate verdict captures it and settles internal transfers. |
| 2:30–3:15 | Rule Language example and compiler test | Show the spoken rule for failed logins and a recent SIM swap. The parser creates two leaves joined by all, and the evaluator sees the earlier login history even though a new ruleset supplied that rule. The public facts include enabled-rule facts even for a rule that did not match. |
| 3:15–3:45 | npm test, replay.js, chaos.js and loadgen.js output | Read the measured results from this run. Point out the 30-request balance race, isolated sessions and compiler variants. If a live endpoint is available, show the same replay against it. |
| 3:45–4:00 | docs/DECISIONS.md and README | Close with the documented assumption for multiple rule matches and the single-process deployment. The events and traces make decisions reproducible. |

Commands from the application directory

```powershell
npm test
npm start
# In a second terminal
curl.exe --fail http://127.0.0.1:3000/health
node tools/replay.js
node tools/chaos.js
node tools/loadgen.js
node --test test/compiler.night0.test.js
```
