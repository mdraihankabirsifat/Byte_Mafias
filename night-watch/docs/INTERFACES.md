# Interfaces

| Module | Interface and ownership |
|---|---|
| server (Sajib) | createApp(options) returns Express app. It serializes the status and body from the session store. |
| validate (Sajib) | validate(body, session) returns an error code or null. normalize(body) projects the documented event fields. |
| session (Sajib) | createStore(options).decide(body) resolves to {status, body}. The store owns the session map. It admits valid events, hashes the original payload, caches pending promises and settled responses, schedules gaps and serializes state commits. |
| timeutil (Sifat) | parseTimestamp(text) and parseDate(text) return epoch seconds or null. dhakaHour, dhakaDay and minutesBetween use integer event time. |
| features (Sifat) | compute(keyword, history, event, ctx) returns a scalar or null. factsFor(keywords, history, event, ctx) returns a fact object. ctx carries ts, available and confirmedFraudPayees. |
| evaluator (Sifat) | evaluate(compiledRuleset, resolveFact) returns {matched, matchedRules, readKeywords}. resolveOutcome(matchedRules, ruleset) returns {decision, reasonCodes, freeze}. |
| compiler (Atul) | compile(rulesetJson) resolves to {version, default, rules}. Each compiled rule carries id, priority, enabled, when, then and stop. Rejects with CompileError. |
| keywords (Atul) | Keyword metadata provides type, accepted phrases and any feature recipe. |
| pipeline (Sajib) | run(session, record) synchronously produces a response body. It owns ledger, holds, verdicts, freeze and the money trace. |
| tools and fixtures (Ifat) | Replay, chaos and load tools use BASE_URL and exit nonzero on failed checks. |

A session holds config, account balances/reservations/freeze flags, holds keyed by source seq, hourly hold usage, history, ruleset, confirmed-fraud payees, sequence cursor, admitted records and a gap timer. A hold contains source account, amount, optional internal receiver and open status.

A history record has seq, ts in epoch seconds, type, normalized event, status/body and an internal Decision Trace Capsule. The capsule includes session/seq, hash, type and timestamp, active ruleset version, enabled-rule keywords, facts, ordered matches, decision/reasons, capacity and freeze result, ledger effects and response.

Requests follow parse, validate, deduplicate or reject stale, admit, wait for turn, process, store, respond. A 400 never registers a record. A 422 is a stored result. A pending duplicate shares the original promise. See SPEC_NOTES.md for the public error contract.
