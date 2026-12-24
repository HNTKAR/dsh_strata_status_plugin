# @local/strata-status

A colored live-state badge for the local Strata inference engine.

## What you see

Below the chat box, in the dock row that already carries the context-usage
meter, the badge appears to the meter's **right**: a colored dot and one word —

| State | Meaning | Color token |
| --- | --- | --- |
| Idle | server up, nothing running | `--dsw-alias-state-idle-primary` |
| Reading | fresh prefill in progress | `--dsw-alias-brand-primary` |
| Generating | decoding tokens | `--dsw-alias-state-success-primary` |
| Queued | requests waiting, none active | `--dsw-alias-state-warn-primary` |
| Error | probe failed (server down, stopped unit, wrong key) | `--dsw-alias-state-error-primary` |

Reading/Generating pulse the dot. The tooltip carries the engine's phase,
queue depth, generated/max tokens, decode speed (tok/s), reading progress, and
the model with its context capacity.

## How it works

- **Host half** (`index.js`) probes `baseUrl + statusPath` (default
  `http://127.0.0.1:8080/metrics`) on a beat and serves the folded snapshot at
  `GET /api/strata-status/snapshot`. The API key is resolved as a credential
  reference (`apiKeyEnv`, default `STRATA_API_KEY`) — DSH's credential store
  first, then the Host process environment — the same reference a strata model
  provider's `apiKeyEnv` names; the row's `apiKey` overrides it.
- Probing stops `idleTimeoutMs` after the last page poll and resumes on the
  next one.
- **Client half** (`client.js`) polls that route and renders
  `conversation.composer.dock`; flex `order: 10` places the badge after the
  host's ContextMeter.

## Configuration (row `config`)

| Key | Default | Purpose |
| --- | --- | --- |
| `baseUrl` | `http://127.0.0.1:8080` | Strata HTTP origin |
| `statusPath` | `/metrics` | endpoint with the `live` block |
| `apiKeyEnv` | `STRATA_API_KEY` | credential reference resolved for the API key |
| `apiKey` | `''` | literal key; wins over `apiKeyEnv` |
| `pollIntervalMs` | `1200` | probe beat, also paces the badge |
| `probeTimeoutMs` | `2500` | one probe's timeout |
| `idleTimeoutMs` | `90000` | stop probing when nobody polls; `0` = always |

Hosts can also read the snapshot through the `strataStatus` Host service
(`snapshot()` / `status()`).
