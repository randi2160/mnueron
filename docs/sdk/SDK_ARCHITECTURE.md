# SDK architecture

```
openapi.yaml ──────────── what the servers really do, version 1.0.0
   │
   ├── contracts/check.mjs       the contract is valid, and the fixtures agree with it
   ├── contracts/generate.mjs    one small generated file per SDK: every call's method,
   │                             path, and whether it is safe to send twice
   ├── contracts/fixtures/       49 cases every SDK has to pass
   ├── contracts/parity.mjs      SDK_FEATURE_PARITY_MATRIX.md, read from the sources
   └── contracts/live.mjs        the same calls on a running server

sdks/python  sdks/typescript  sdks/csharp  sdks/java  sdks/go
   hand-written clients around the generated file, no business logic
```

## Decisions

**Generate the table of calls, write the client by hand.** A full generator gives
clients like `memoriesApi.listMemories1(...)`, a lot of code per language, and
nothing for the parts that matter here: retries, user scoping, paging. The part
that goes wrong by hand is small (paths, methods, what may be retried), so that
part is generated. The generator writes only the files in its list and can't touch
a client. CI fails when one is out of date.

**One set of fixtures instead of five test suites.** A fixture is: this call, these
requests in this order, these answers, this result. A new rule is added once and
every SDK fails until it follows.

**A write is never sent twice by accident.** `x-mnueron-retry: safe` marks reads
(including searches sent with POST). They are tried again after a lost connection,
408, 429, 502, 503 or 504. Everything else only after 429, which the server sends
before it does anything.

**End users are checked on both sides.** With `userId` or a metadata filter the SDK
drops every returned memory that doesn't match, by the same rule as Postgres `@>`.
The server should have done it already. This is the one place where a bug would show
one person the memories of another, so it is checked twice.

**`/api` is the base path, `/v1` works too.** The published SDKs use `/api`. The
self-hosted server accepts both.

**No token in a browser.** The TypeScript client refuses to start in a web page.
No client follows the bare `mnueron.com` redirect with a token, or logs a token,
text or query.

## Add a language

1. Add an entry to `TARGETS` in `contracts/generate.mjs` and run `npm run generate`.
2. Write the client around it: send, retry, errors, paging, the filter check, the
   webhook check. The Go client is the shortest one to read first.
3. Write a runner for `contracts/fixtures/conformance.json`. All cases must pass.
4. Add it to `contracts/parity.mjs` and `.github/workflows/sdks.yml`.

It stays **experimental** until it has run against a live server in CI, is in its
registry, and someone outside has used it.

## Change the API

Change the server first, then `openapi.yaml`, then the fixtures; the SDKs fail until
they follow. Adding a call or an optional field: minor version. Removing or
renaming: a new major version, with the old one kept running for a while. How long is
still to be decided; six months is the proposal.
