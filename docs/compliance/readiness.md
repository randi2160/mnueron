# Compliance readiness — content, PII/PHI, sanitization

**Status:** Assessment · **Last updated:** 2026-06-11

An honest, code-grounded assessment of what mnueron does and does **not** do
to the *content* of memories — written for the question "are we ready to let
other companies (Elevizio and beyond) push their users' prompts into mnueron?"

> Not legal advice. This documents engineering behavior and a checklist; your
> counsel decides what each regulation requires for your specific data.

> Scope note: this is about **content safety** (what's *inside* a memory).
> Infrastructure security — tenant isolation, credential encryption, audit —
> is strong and documented separately at
> <https://www.mnueron.com/docs/meet/security>. The two are different
> problems and this doc is deliberately about the gap the security page
> doesn't cover.

---

## TL;DR — direct answers

- **Do we strip the prompt, or take it as-is?** The mnueron package (CLI/MCP)
  masks *secrets* (API keys, tokens, private keys, passwords) before it saves,
  in local mode and in hosted mode, so they do not leave the computer. The API
  at mnueron.com masks them again on `POST /api/memories`. The self-hosted
  server in `server/` takes content **verbatim**: a client that is not the
  mnueron package can still save a secret there. Nothing else is moderated.
- **Do we scan for PHI?** No. There is no PHI/HIPAA content detection anywhere.
- **Do we scan for PII?** Not by default. PII redaction exists only as an
  **optional, off-by-default plugin** (`mnueron-plugin-redact-pii`) in the
  local plugin system — it does not run in the hosted API.
- **Do we scan for illegal / "bad" words / disallowed content?** No. There is
  no profanity filter, no content moderation, no CSAM/illegal-content
  detection, no NSFW classification.
- **Do we sanitize?** Only **secret redaction**. It knows common formats and
  names, so it can miss a password in ordinary prose ("my password is ...").
- **So whose job is content compliance today?** The **client's.** Unless a
  client enables a processor, mnueron treats prompt text as opaque and stores
  it as sent. This must be stated in the contract/DPA before onboarding.

---

## What exists today (grounded in the code)

| Control | Where | Scope | On by default? |
|---|---|---|---|
| Secret redaction (API keys, tokens, PEM keys, passwords in addresses, and passwords or keys known by their name such as `Password=` or `"apiKey":`) | `maskInput` in `src/store/redactor.ts`, called by `src/store/local.ts` and `src/store/remote.ts` | Package, local and hosted mode; not the self-hosted `server/` | Yes |
| PII redaction | `mnueron-plugin-redact-pii` (example plugin) | Local plugin system | **No** |
| Tenant isolation (org_id RLS) | `server/schema.sql`, `withTenantScope()` | Hosted | Yes |
| Credential encryption (pgcrypto / AWS KMS envelope) | hosted `org_secrets`, security doc | Hosted | Yes |
| Secret access log + audit trails | `secret_access_log`, `audit_log` | Hosted | Yes |
| Account-deletion audit | `account_deletion_audit` | Hosted | Yes |
| No-plaintext-secret logging | security doc, code rules | Hosted | Yes |

The redactor covers **secrets**, not personal data. From its own header: a
generic high-entropy / PII scanner is explicitly *out of scope for v1* to
avoid false positives.

## What does NOT exist (the gaps)

1. **The self-hosted server performs no content redaction at all.** `redact()` is
   imported in `src/store/local.ts` but **not** in `server/index.ts`. A secret
   sent to a self-hosted server by another client is stored in plaintext.
2. **No PII detection/redaction on by default** (names, emails, phone, SSN,
   addresses, payment data) in either mode's default path.
3. **No PHI detection.** Nothing recognizes diagnoses, MRNs, medication, or
   other HIPAA identifiers. There is no HIPAA-safe write path.
4. **No content moderation.** No profanity list, no disallowed-content
   classifier, no CSAM/illegal-content detection, no violence/NSFW scoring —
   for prompt text or for image references.
5. **No input policy enforcement.** No max-toxicity gate, no blocklist, no
   per-namespace content rules.
6. **No prompt-injection / jailbreak screening** on stored content.

---

## The shared-responsibility model (make this explicit in contracts)

| Layer | Owner today | Notes |
|---|---|---|
| Transport & storage security (TLS, encryption at rest) | **mnueron** | Strong |
| Tenant isolation (org A can't read org B) | **mnueron** | RLS-enforced |
| Per-end-user isolation within an org | **shared** | mnueron provides `end_user_id` filtering + scoped tokens; client must use them |
| Credential/secret protection | **mnueron** | KMS/pgcrypto |
| **Content sanitization (PII/PHI/secrets in prompts)** | **client** | mnueron stores as-sent unless a processor is enabled |
| **Content legality/moderation** | **client** | mnueron does not screen content |
| Lawful basis / consent to store end-user data | **client** | client owns the end-user relationship |
| Data subject requests (access/erasure) for end users | **shared** | client initiates; mnueron deletes via `DELETE /api/memories/:id` |

Bottom line for Elevizio-style customers: **mnueron secures the pipe and the
boxes; the client is responsible for what they put in the box** — unless and
until they turn on the processors below.

---

## Compliance checklist

Grouped by area. ✅ = in place, ⚠️ = partial / config-dependent, ❌ = not present.

### Data handling & sanitization
- ⚠️ Secret redaction at write — present in the package (local and hosted mode) and at mnueron.com, **missing in the self-hosted `server/`**. *(Wire `redact()` into its save path.)*
- ❌ PII detection/redaction by default (email, phone, SSN, address, card).
- ❌ PHI detection (HIPAA 18 identifiers) and a HIPAA-safe write path.
- ❌ Content moderation: profanity, hate, violence, sexual, self-harm, illegal.
- ❌ CSAM detection/reporting workflow (hash-matching, NCMEC reporting) for any user-supplied images you store/serve.
- ❌ Configurable per-org/per-namespace content blocklist + max-toxicity gate.
- ❌ Prompt-injection / unsafe-content screening on stored memories.

### Tenant & access
- ✅ Org isolation via Postgres RLS (`org_id`).
- ✅ Bearer tokens hashed (scrypt/sha256); bcrypt passwords.
- ⚠️ Per-end-user isolation — available (`end_user_id` filter + `scope_end_user_id` token) but **client must adopt it**.
- ⚠️ RBAC — `owner|admin|member` roles exist (OSS schema); production uses implicit membership via `api_tokens`. SSO is Enterprise-only.

### Encryption & secrets
- ✅ TLS 1.2+ in transit.
- ✅ Credentials encrypted at rest (pgcrypto; AWS KMS envelope / FIPS path optional).
- ✅ No plaintext secret logging; secret access log.

### Retention, deletion & data rights
- ⚠️ Deletion API exists (`DELETE /api/memories/:id`, RLS-scoped) + account-deletion audit. *(No automated retention/TTL or bulk end-user erasure endpoint yet.)*
- ❌ Configurable retention policy / right-to-erasure tooling for an org's *end users* (bulk delete by `end_user_id`).
- ❌ Data residency / region pinning controls (beyond BYO-bucket archive).

### Legal & program
- ⚠️ BAA — advertised on Enterprise; requires KMS path. Not available self-serve.
- ❌ DPA + sub-processor list published (Supabase, OpenAI/Anthropic for embeddings/summaries) — **required** if customers send personal data; embeddings/summaries send content to third-party LLMs.
- ❌ SOC 2 Type II / ISO 27001 attestation (security doc states "not pursued yet").
- ⚠️ Audit logging — present for secrets/mutations; not a full tamper-evident content-access log per end user.

### Abuse & robustness
- ❌ Rate limiting / abuse controls documented on the API.
- ✅ Input size cap (`express.json({ limit: '4mb' })`); SQL parameterized (injection-safe).
- ❌ Incident-response + breach-notification policy referenced in docs.

---

## Recommended next steps (closing the content gap)

Ordered by leverage. None require re-architecting — they slot into the
existing save path and the plugin/processor model.

1. **Wire `redact()` into the self-hosted save path** (`server/index.ts`,
   `POST /v1/memories` and `/bulk`). Cheapest, highest-trust win — stops
   secrets landing in hosted plaintext. Stamp `metadata.redacted_count`.
2. **Add a pluggable content-processor stage on write** (mirror the local
   plugin `PROCESSORS` concept server-side): PII redaction, optional PHI
   redaction, and a moderation classifier (OpenAI/Anthropic moderation or a
   local model) that can **flag, redact, or reject** based on per-org policy.
3. **Per-org content policy**: a config row — `pii_mode`, `phi_mode`,
   `moderation: off|flag|block`, `blocklist[]`, `max_toxicity` — enforced in
   the processor stage. Default to "store as-is" for backward compatibility,
   opt-in to stricter.
4. **Bulk erasure by `end_user_id`** for data-subject requests, plus optional
   retention TTL per namespace.
5. **Publish a DPA + sub-processor list** and gate "send content to LLM"
   features (embeddings/summary/entities) behind a per-org consent flag, since
   those egress content to third parties.
6. **If you ever store user-supplied image *bytes*** (today you store refs
   only), add CSAM hash-matching + a takedown/report path before launch.
7. **Document the shared-responsibility model** (this file) in the contract so
   clients accept content responsibility unless they enable the processors.

### Where the code hooks go

- Write-time processor: `server/index.ts` save handler, right after
  `summarizeMemory(...)` and before `embed(...)`. Pattern already exists in
  `src/store/redactor.ts` (pure, testable) and the plugin `PROCESSORS` type
  (`src/plugins/types.ts`).
- Policy storage: a new `org_content_policy` table (org-scoped, RLS), read in
  `withTenantScope`.

---

## One-line answer for a customer security review

> "mnueron provides strong **infrastructure** security — per-tenant Postgres
> RLS, encrypted credentials (pgcrypto/AWS KMS), audit logging, TLS — and a
> per-end-user isolation model. mnueron does **not** currently inspect or
> moderate memory **content**: prompts are stored as the client sends them,
> with secret-only redaction in the mnueron package and at mnueron.com. Clients are responsible for
> sanitizing PII/PHI and screening disallowed content before saving, unless
> they enable mnueron's optional content processors. HIPAA requires our
> Enterprise BAA + KMS path; SOC 2 Type II is not yet attested."
