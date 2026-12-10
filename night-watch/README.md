# Night Watch — Byte_Mafias

Night Watch runs the live fraud rules for the fictional Byte City Bank. It receives deliveries for concurrent simulated nights and returns synchronous decisions. Each session owns its history, accounts, holds, freezes and active ruleset.

## Run locally

Use Node.js 18 or newer and npm. Run from `night-watch/`.

```sh
npm ci
npm test
npm start
```

Set environment variables in the shell or hosting dashboard. The [environment template](.env.example) lists the settings.

| Variable | Purpose |
|---|---|
| PORT | HTTP listener, default 3000. Render supplies its own value. |
| LLM_API_KEY | Optional OpenAI API credential for compiler fallback. |
| LLM_MODEL | Optional Chat Completions model that supports temperature 0 and JSON-object output. |

## API

`GET /health` returns HTTP 200 and `{"status":"ok"}`. `POST /decide` takes one JSON object using the event envelopes and schemas in the [specification map](docs/SPEC_NOTES.md). Successful non-money events receive a plain ACK. Money responses include decision, reasons, matched rule IDs, actions, available balance and explanation. They include facts when rules ran. Errors have an `error` key and use status 400, 409 or 422.

```powershell
curl.exe --fail http://127.0.0.1:3000/health
curl.exe -i -H "Content-Type: application/json" -d '{}' http://127.0.0.1:3000/decide
```

## Architecture

| Module | Role |
|---|---|
| server, validate | Express transport, event schemas and public errors |
| session | Canonical JSON hash, sequencing, gap waits, pending promises and cached responses |
| pipeline | Credit, freeze check, funds check, rule evaluation, hold capacity, freeze action and ledger settlement |
| timeutil, features, keywords | UTC+06:00 event time, feature recipes and published vocabulary |
| compiler, evaluator | Deterministic English parser, optional model fallback, translation validation and rule execution |

Requests wait for their sequence. A gap expires according to the session configuration. A duplicate with the same canonical payload shares the original response, even while pending. A different payload for the same stored sequence returns PAYLOAD_MISMATCH. Invalid requests leave their sequence available. A failed compilation consumes its sequence and caches the 422.

Holds reserve funds and use capacity in the hour of the held event. An analyst can release or capture an open hold. An approved internal transfer credits the receiver immediately, and a held internal transfer credits it on capture. A session's Decision Trace Capsule retains the ruleset, facts, matches, effects and response without adding public fields.

The compiler tries its deterministic parser before calling the optional model. It validates the resulting tree and caches successful translations by text hash. Rules updates preserve earlier history. With multiple matches, the current implementation uses the final matched rule's decision. See [interfaces](docs/INTERFACES.md) and [decisions](docs/DECISIONS.md).

## Verification

`npm test` runs the given Night 0 cases first, then the tracked fixtures in `night-watch/Edge Cases/`, then the remaining unit and integration tests. It starts temporary HTTP servers where needed. The repository-root `Edge Cases/` folder is an ignored local copy.

Run the standalone HTTP tools with the server running in a separate terminal.

```sh
node tools/replay.js
node tools/chaos.js
node tools/loadgen.js
```

Tests cover spoken-rule variants, both Night 0 rulesets, ledger behavior, feature windows, validation and HTTP. Replay uses a fresh session ID and compares the seven fixture responses, excluding explanation text. It then checks the first money response on duplicate delivery, including the original explanation. Use `node tools/replay.js --json` to emit one machine-readable report. A failed check sets a nonzero exit code in either mode.

Chaos exercises out-of-order delivery, a dropped sequence, duplicates, a 30-payment race and 20 isolated sessions. Load reports request count, failures, p50, p95 and maximum latency. See the [grader audit](docs/AUDIT.md) and [follow-up audit](docs/FOLLOW_UP_AUDIT.md).

### Replay the deep edge cases

Run these commands from `night-watch/` while the server is running.

```powershell
node tools/replay.js --fixture "Edge Cases/Night_Watch_Deep_Edge_Cases.json" --allow-optional-facts
node tools/replay.js --fixture "Edge Cases/Night_Watch_Deep_Edge_Cases.json" --expectations "Edge Cases/Night_Watch_Deep_Expectation_Corrections.json" --allow-optional-facts
```

The first command checks the supplied expectations. The second applies the companion corrections in memory. The corrections add enabled-rule facts to 22 replies, apply the supplied window rule at sequence 3, remove an unmatched rule ID from a transfer before the fraud verdict, and apply the default approval when a rule requires balance 100 and the actual balance is 1,000. The optional-facts flag accepts the official equivalence between omitted facts and an empty object on responses that skip rule evaluation.

## Deploy one instance to Render

The existing repository is already initialized. To use a fresh competition repository, initialize the checkout once with `git init -b main` and add its URL with `git remote add origin <repo-url>`. In this checkout, use `git push -u origin main` to publish the tested commit.

In an authenticated Render workspace, select **New → Blueprint**, connect the repository and select `main`. The root [render.yaml](../render.yaml) configures a Node service in Singapore with one paid always-on instance, manual deployment, `npm ci`, `npm start` and the health check. Review the compute charge before provisioning. Set optional compiler environment variables in the dashboard. Confirm the deployed commit hash and retain a single instance throughout evaluation. [Render Blueprint reference](https://render.com/docs/blueprint-spec) · [Render compute plans](https://render.com/docs/compute-plans)

From `night-watch/`, substitute the deployed HTTPS origin and run the same checks.

```powershell
$env:BASE_URL = 'https://YOUR-SERVICE.onrender.com'
curl.exe --fail "$env:BASE_URL/health"
curl.exe -i -H "Content-Type: application/json" -d '{}' "$env:BASE_URL/decide"
node tools/replay.js
node tools/chaos.js
node tools/loadgen.js
```

Submit the verified HTTPS base URL, repository URL and explanation video URL through the competition form. See the [demo outline](docs/DEMO.md).

## Team and credits

Sajib, Sifat, Atul and Ifat. The team playbook assigns module ownership. OpenAI Codex was used to implement and verify the project. Express provides HTTP, Node.js provides testing and fetch, and RUET CSE Fest supplied the specifications and Night 0 fixture.
