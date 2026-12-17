---
name: new-endpoint
description: Add an API endpoint to Agent Manager Delux end to end, with its route, store methods (memory and Cosmos), types, web client call and tests. Use when a feature needs a new /api/v1 route or a new kind of stored document.
---

# Add an API endpoint

The API is Azure Functions in `api/`. Types shared with the web app and agentctl live in `shared/`. Use the Connectors code as the model: `shared/src/connectors.ts`, `api/src/handlers/connectors.ts`, `api/test/connectors.test.ts`.

## 1. Types and validation: `shared/src/`

- Put the document and request/response types in the feature's file, and export it from `shared/src/index.ts`.
- Read untrusted input with a `read...` function that drops what doesn't fit, caps lengths (a `..._LIMITS` constant) and returns a value or an error string. Mask anything a person typed that could hold a secret with `maskSecrets`.
- Fields that agents send in reports go in `ReportInput` (`contract.ts`) and are read in `validate.ts`.

## 2. The handler: `api/src/handlers/<feature>.ts`

- `export const doThing: Handler = async (req, ctx) => { ... return ok(body); }`.
- Pick the auth:
  - `requireOwnerWrite`: the owner changing something. The web client sends the write header by itself.
  - `requireOwnerOrKey`: reads that agents make too.
  - `requireKey`: agentctl only.
- Bodies: `readJson(req, <max bytes>)`. Errors: `throw new HttpError(400, '<one plain line>')`. Query strings: `query(req)`.
- Time comes from `ctx.now()`, never `new Date()`, so tests can move the clock.
- Best-effort side work in a report or heartbeat (ingest.ts) gets `.catch(() => {})`: it must never fail the report.

## 3. Route it: `api/src/index.ts`

- Import the handler and add `register('<name>', 'GET'|'POST', 'v1/<path>', handler);` next to its feature's routes.

## 4. Storage: all three stores, if it stores something new

- `api/src/store/types.ts`: the methods on the store interface.
- `api/src/store/memory.ts`: a private Map; the methods (return `structuredClone` copies); the field in the snapshot type and in both its load and its save.
- `api/src/store/cosmos.ts`: the container in the containers list (`partitionKey: '/id'`, plus `defaultTtl` in seconds if documents expire); the methods via `this.read`, `items.upsert` and `this.query` with parameters.
- `infra/main.bicep`: the same container, with its TTL. The API creates containers on demand, so the deploy still uses `-SkipInfra`.

## 5. The web client: `web/src/lib/api.ts`

- Add a method next to its feature's: `request<T>('/path', { method: 'POST', body })`, or with `signal` for a GET.

## 6. Tests: `api/test/<feature>.test.ts`

- A `MemoryStore`, a fixed `clock`, and the `call(handler, method, path, { key | owner, body })` helper as in `api/test/connectors.test.ts`.
- Cover the happy path, what it turns away (400 and 403), and who may call it.
- Then `npm run typecheck` and `npx vitest run`, then `/ship`.
