# Grader audit

| Requirement | Implemented? | File and line | Risk |
|---|---|---|---|
| API and exact errors | Yes | [server.js](../src/server.js#L8), [validate.js](../src/validate.js#L95) | Tests for malformed JSON and recoverable validation errors. Official invalid tests have one defect each. |
| Queue, stale sequences, pending and settled duplicates | Yes | [session.js](../src/session.js#L48) | Gap handling skips the contiguous missing range after the configured wait. The problem publishes no multi-gap fixture. |
| 400 keeps slot open, 422 consumes and caches it | Yes | [session.js](../src/session.js#L101), [pipeline.js](../src/pipeline.js#L115) | Validated with a failed start, a failed update and repeated delivery. |
| History and ruleset replacement | Yes | [session.js](../src/session.js#L90), [pipeline.js](../src/pipeline.js#L115) | Earlier events remain visible when the ruleset is replaced. A failed update leaves the previous version active. |
| History windows, key checks, current-event rules and missing values | Yes | [keywords.js](../src/keywords.js#L70), [features.js](../src/features.js#L16) | Feature input assumptions are in DECISIONS.md. Window tests exercise both boundaries for every recipe. |
| Built-ins and public facts | Yes | [features.js](../src/features.js#L79), [pipeline.js](../src/pipeline.js#L68) | Event facts are kept out of public facts. JSON number precision limits extremely large derived values. |
| Strict operations, code-point order, stop and enabled keywords | Yes | [evaluator.js](../src/evaluator.js#L8), [evaluator.js](../src/evaluator.js#L53) | D2 decision selection has no organizer clarification in the supplied sources. |
| Seven pipeline steps, hold capacity and freeze | Yes | [pipeline.js](../src/pipeline.js#L55) | Tested release followed by exhaustion in the same hour, new hour and freeze after multiple matches. |
| Open-hold verdict, FRAUD payee and internal settlement | Yes | [pipeline.js](../src/pipeline.js#L23), [pipeline.js](../src/pipeline.js#L102) | Tested capture, release and confirmed fraud on an already approved payment. |
| Concurrency and session isolation | Yes | [session.js](../src/session.js#L48), [chaos.js](../tools/chaos.js#L36) | Verified 30 requests against one account and 20 simultaneous sessions locally. State is held in one process. |
| Compiler grammar, cache, strict output and retry | Yes for published examples and tested variants | [compiler.js](../src/compiler.js#L285), [compiler.js](../src/compiler.js#L418) | Untested English paraphrases can need the optional model. A real provider call needs credentials. |
| Request and model budgets | Yes, local and simulated fallback | [session.js](../src/session.js#L51), [compiler.js](../src/compiler.js#L436), [loadgen.js](../tools/loadgen.js#L5) | Live latency depends on hosting and the optional model. |
| Night 0 end-to-end | Yes | [replay.js](../tools/replay.js#L14), [pipeline.test.js](../test/pipeline.test.js#L19) | Seven published responses checked, including wave 4 then 3. |
| One always-on HTTPS instance | Configuration prepared | [render.yaml](../../render.yaml) | Needs an authenticated hosting workspace and paid compute provisioning. |
| Public URLs and submission | Pending | [README.md](../../README.md) | HTTPS and hosted video URLs must exist before the three links can be verified. |
