# Nova Super-agent integration lab

English | [中文](README.zh.md)

## Summary

Run the unmodified upstream domain Engine against Nova role execution, Agent Teams, scoped tools, and the real Harness Loop. This is a test-only integration lab with an in-memory intent queue and scripted model responses; it is not an installed orchestration plugin.

## Table of Contents

- [Run the lab](#run-the-lab)
- [Read the code](#read-the-code)
- [Production work](#production-work)
- [Dev Note](#dev-note)

## Run the lab

From the repository root, run the integration spec:

```powershell
node node_modules/vitest/vitest.mjs run apps/nova-enterprise/tests/superagent-integration.spec.ts --maxWorkers=1 --no-file-parallelism
```

Check the isolated domain/bridge program:

```powershell
node node_modules/typescript/bin/tsc -p nova/superagent-integration/tsconfig.json
```

The isolated program preserves upstream compiler options and does not change the repository compiler configuration. It checks the domain and bridge, while Vitest runs the real-role/Loop integration spec; this is not a repository-wide typecheck. No API key is required, and no production source, profile, or user credential is altered by the lab.

## Read the code

Start with [effect-bridge.ts](src/effect-bridge.ts), [the integration spec](../../apps/nova-enterprise/tests/superagent-integration.spec.ts), and [the upstream lock](upstream.lock.json). The complete core lives in [third-party/superagent-core](third-party/superagent-core/index.ts); its MIT license and file hashes accompany the original files.

The Engine synchronously queues start/deliver/stop intents; drain invokes Nova asynchronously. The initial request comes from ticket.origin, while later inputs use undelivered. A completed role injection is not a model result. The test checks request/log contents and actual tool refusal. Scripted model responses, memory credentials, trusted test plans, and an in-memory domain store replace external dependencies only within this fixture.

## Production work

Extract shared trusted role execution from the existing route, implement durable transactional Store/Effects and execution bindings, recover and deduplicate Session messages, enforce authorization and candidate-review decisions in Host, and add the real plugin/profile/API composition. Then connect external Sources and channels. The current test does not prove crash recovery, real Hub authorization, real-model behavior, external receipts, background-job shutdown, or packaged offline desktop compatibility. Do not mount this in-memory bridge as a production scheduler.

## Dev Note

The source is pinned by upstream.lock.json. The lab defines no application bin, no profile activation, and no independent Agent Loop. Product deployment remains a named dsh profile with repository-required composition, snapshot, and artifact checks.
