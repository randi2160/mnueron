# Test results

2027-01-01, branch `feature/sdk-edge-expansion`. Linux, Node 22.24, Python 3.13, .NET SDK 8.0.134, Java
(compiled for 17), Go 1.27, PostgreSQL 16 with pgvector, Chrome for Testing 159. Made-up data only.

| What | Result |
| --- | --- |
| API contract is valid, fixtures agree with it, generated files are current | passed |
| Python SDK: 49 shared cases on both clients, signatures, logs. Also Python 3.10 and 3.12 | passed |
| Python: type check (mypy), wheel builds, installs in an empty environment, imports | passed |
| TypeScript SDK: 49 cases each for ESM and CommonJS, and 12 more | 110 of 110 |
| .NET SDK: 49 cases and 6 more. Package builds | 55 of 55 |
| Java SDK: 49 cases over real HTTP, and 4 more | 53 of 53 |
| Go SDK: 49 cases and 5 more, `go vet`, race detector | passed |
| Local store and hooks (`npm run test:unit`) | 121 of 121 |
| Local smoke test | passed |
| Extension logic, with a stand-in browser | 11 of 11 |
| Extension packages | 5 of 5 |
| Extension in real Chrome 159, with a real local server | 10 of 10 steps |
| Self-hosted server on real PostgreSQL, two workspaces (`server/test-live.sh`) | 17 of 17 |
| Local server with the TypeScript SDK (`contracts/live.mjs`) | 14 of 14. Tokens and workspaces don't exist there |
| Save, search for one user, delete on the self-hosted server with Python, .NET, Java and Go | passed |

Before this work: 2 Python tests (health only), none for TypeScript or .NET, 8 for the extension
with a stand-in browser.

## Speed

Self-hosted server, Python SDK, server and database on the same small Linux machine, 200 calls
each, 200 to 400 short memories, no embeddings. This shows that the SDK adds little. It says
nothing about the hosted service or large collections.

| | Half are faster than | 95% are faster than |
| --- | --- | --- |
| Save | 3.0 ms | 5.3 ms |
| Get by id | 1.8 ms | 3.5 ms |
| Search, 5 results | 2.3 ms | 3.8 ms |

Extension in Chrome: the worker is up within 50 ms; a click on Save to a saved memory takes about 0.1 s.

## Blocked: not run, so not passed

| What | Why | How to run it |
| --- | --- | --- |
| The extension in Microsoft Edge | Edge couldn't be installed here | The "Browser extension" workflow on GitHub, or `node tests/extension/browser.mjs edge` on a PC with Edge |
| `mvn verify` for Java | Maven Central wasn't reachable. Compiled and tested with the JDK and Jackson 2.14; the `pom.xml` names 2.18.13 | The "SDKs" workflow |
| `dotnet restore` from NuGet | Not reachable. The SDK needs no packages | The "SDKs" workflow |
| Anything against the hosted service | No test workspace for this work | `contracts/live.mjs` with two test tokens |
| The extension on the real claude.ai, chatgpt.com and gemini.google.com | Needs someone's account | By hand, before each store release |
| Search by meaning with the real model | The model is a download. Filters were tested with a made-up embedding | `npm test` on a PC that has it |
| The three GitHub workflows | They run after a push | Push the branch |

## Not done

Load tests, large collections, retrieval quality, memory use, and measured cost savings. No
numbers are claimed for any of these.
