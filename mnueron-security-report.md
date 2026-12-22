# Mnueron Security Audit

Generated: 2026-06-22T15:57:17.946Z
Overall score: 88/100 (12 pass, 4 warn, 0 fail, 35 manual)

> This is a readiness report, not a certification. Manual items require cloud-console, legal, vendor, or customer-specific evidence.

## Authentication & access control

- PASS **Configured operating mode** (auth-mode)
  - Evidence: Hosted sync configured for https://www.mnueron.com.
- PASS **Hosted API/device token present only when hosted mode is used** (auth-token)
  - Evidence: Token requirement is consistent with selected mode.
- MANUAL **MFA / SSO enforcement** (mfa)
  - Evidence: Local CLI cannot verify hosted identity provider controls.
  - Recommendation: For Business/Enterprise, verify MFA/SSO policy in the cloud admin console and export evidence.
- MANUAL **RBAC configured for hosted orgs** (rbac)
  - Evidence: Local CLI cannot inspect all hosted org roles without an admin API token.
  - Recommendation: Run the hosted admin security report before enterprise procurement.

## Encryption

- PASS **Cloud transport uses HTTPS** (transport)
  - Evidence: MNUERON_API_URL=https://www.mnueron.com
- PASS **Local database exists** (local-db)
  - Evidence: Found C:\Users\kheml\.mnueron\memories.db.
- WARN **SQLite at-rest encryption** (sqlite-encryption)
  - Evidence: Default local SQLite is OS/filesystem protected, not SQLCipher-encrypted.
  - Recommendation: For regulated customers, add optional SQLCipher or encrypted volume guidance.
- MANUAL **Cloud Postgres/S3 encryption at rest** (cloud-at-rest)
  - Evidence: Requires cloud provider evidence.
  - Recommendation: Attach Supabase/AWS/GCP encryption evidence in the enterprise packet.

## Secrets management

- PASS **Mnueron config file** (config-present)
  - Evidence: Found C:\Users\kheml\.mnueron\config.json.
- WARN **Config secret scan** (config-secret-scan)
  - Evidence: Detected 1 secret-like value(s): mnueron_token.
  - Recommendation: Prefer OS keychain/credential manager for hosted device tokens.
- WARN **Hosted token storage** (hosted-token-storage)
  - Evidence: Hosted API token is persisted in ~/.mnueron/config.json.
  - Recommendation: Business edition should move device tokens to OS keychain or encrypted store.

## Memory data leakage / PII

- PASS **Recent memories scanned** (sample-size)
  - Evidence: Scanned 500 recent local memories from C:\Users\kheml\.mnueron\memories.db.
- PASS **API keys/tokens in memories** (secret-leakage)
  - Evidence: 0 known secret pattern(s) detected.
- PASS **SSN-like values in memories** (ssn-leakage)
  - Evidence: 0 SSN-like value(s) detected.
- PASS **Credit-card-like values in memories** (cc-leakage)
  - Evidence: 0 credit-card-like value(s) detected.

## HIPAA readiness

- WARN **PHI/PII detection** (phi-detection)
  - Evidence: Secret redaction exists; broad PHI classifier is not yet verified by this local audit.
  - Recommendation: Add a dedicated PHI detector test set before claiming HIPAA readiness.
- MANUAL **Access audit trail** (audit-trail)
  - Evidence: Hosted audit_log and secret_access_log must be reviewed.
- MANUAL **Business Associate Agreement** (baa)
  - Evidence: Contractual control, not testable by CLI.
  - Recommendation: Do not claim HIPAA compliance without BAA process and legal review.
- MANUAL **Retention / deletion policy** (retention)
  - Evidence: Requires org policy review.
  - Recommendation: Verify retention settings, exports, and deletion workflow for the customer org.

## SOC 2 control mapping

- MANUAL **Security controls mapped** (security)
  - Evidence: SOC 2 is an evidence program, not a single technical scan.
  - Recommendation: Map this report to CC6/CC7 controls and attach logs/screenshots.
- MANUAL **Availability / backup controls** (availability)
  - Evidence: Requires cloud monitoring and incident evidence.
  - Recommendation: Attach uptime, backup, restore, and incident-response evidence.
- MANUAL **Confidentiality controls** (confidentiality)
  - Evidence: Requires policy + technical evidence.
  - Recommendation: Attach encryption, tenant isolation, redaction, and access-review evidence.

## Database security

- PASS **Local SQLite database present** (local-db-present)
  - Evidence: Found C:\Users\kheml\.mnueron\memories.db.
- MANUAL **Hosted DB public exposure** (hosted-db-public)
  - Evidence: Requires hosted infrastructure scan.
- MANUAL **Postgres RLS tenant isolation** (rls)
  - Evidence: Run tenant-isolation test against hosted web app.
  - Recommendation: For web repo: npm run test:tenant-isolation after setting .env.tenant-tests.

## Cloud storage security

- MANUAL **Archive manifest / destination configured** (archive-manifest)
  - Evidence: Local CLI does not yet inspect cloud archive settings.
  - Recommendation: Verify S3/Drive bucket encryption, public access block, lifecycle, and versioning.
- MANUAL **Large artifacts separated from hot memory** (recordings)
  - Evidence: Meeting recordings/transcripts should use archive storage pointers.
  - Recommendation: Confirm Meet uploads do not store raw recordings in the hot memory table.

## Backup & recovery

- MANUAL **Local DB backup path** (local-db-backup)
  - Evidence: Back up C:\Users\kheml\.mnueron\memories.db.
  - Recommendation: Document export/backup command and restore drill.
- MANUAL **Restore test evidence** (restore-test)
  - Evidence: Restore success must be demonstrated per customer/org.
  - Recommendation: Run a restore drill and attach timestamped result.

## Audit logging

- PASS **Local mutation history** (local-history)
  - Evidence: Memory updates include metadata history in local provider code.
- MANUAL **Hosted audit log** (hosted-audit-log)
  - Evidence: Hosted audit_log evidence required.
- MANUAL **Secret decrypt audit log** (secret-access-log)
  - Evidence: Verify secret_access_log rows for every decrypt.

## Vulnerability scan

- MANUAL **Node dependency audit** (npm-audit)
  - Evidence: Run: npm audit --omit=dev
  - Recommendation: For release gates, fail on critical/high CVEs or document accepted risk.
- MANUAL **Container/image scan** (container-scan)
  - Evidence: Run: trivy image <image> if shipping Docker images.

## Supply chain security

- MANUAL **SBOM generated** (sbom)
  - Evidence: Run: npx @cyclonedx/cyclonedx-npm --output-file sbom.json
  - Recommendation: Publish SBOM with enterprise release artifacts.
- MANUAL **Package signing/provenance** (package-signing)
  - Evidence: Verify npm provenance or signed release artifacts.

## Memory isolation

- INFO **Local machine boundary** (local-user-boundary)
  - Evidence: Local SQLite is scoped to the OS user profile.
- MANUAL **Namespace/project isolation** (namespace-isolation)
  - Evidence: Requires functional tests per provider and hosted org.
- MANUAL **Cross-tenant access test** (tenant-test)
  - Evidence: Run web tenant-isolation test suite.
  - Recommendation: In web repo: npm run test:tenant-isolation.

## Multi-tenant security

- MANUAL **Hosted multi-tenant mode** (multi-tenant-mode)
  - Evidence: Hosted mode configured; tenancy must be tested against cloud.
- MANUAL **RLS evidence for every tenant table** (rls-evidence)
  - Evidence: Attach migration/policy evidence and test output.

## Data export / right to delete

- MANUAL **Data export available** (export)
  - Evidence: Verify export flow for current customer org.
- MANUAL **Right-to-delete workflow** (delete)
  - Evidence: Verify account/org deletion removes tenant data and preserves only allowed audit/billing records.
- PASS **Local-first source of truth** (local-first)
  - Evidence: Local mode saves to SQLite first; hosted sync is opt-in.

## Application security testing

- MANUAL **SQL injection tests** (sqli)
  - Evidence: Run DAST/API tests against hosted endpoints.
- MANUAL **XSS tests** (xss)
  - Evidence: Run frontend security tests for stored/rendered memories.
- MANUAL **SSRF/CSRF tests** (ssrf-csrf)
  - Evidence: Verify webhook/import/fetch endpoints and cookie/session protections.

## Infrastructure security

- MANUAL **Open ports/firewall** (ports)
  - Evidence: Local CLI cannot scan hosted cloud from here.
  - Recommendation: Run cloud security group review and external port scan.
- MANUAL **Cron/admin secrets** (cron-secrets)
  - Evidence: Verify CRON_SECRET and admin env vars are rotated and scoped.

## Meeting intelligence security

- MANUAL **Meeting recordings encrypted** (recording-encryption)
  - Evidence: Verify native/Granola/Fathom/Zoom/Teams storage path encryption.
- MANUAL **Transcript retention policy** (transcript-retention)
  - Evidence: Verify Meet retention settings per org/project.
- MANUAL **Meeting action audit log** (meeting-audit)
  - Evidence: Verify meet_audit_events for upload/sync/delete/share.

## Useful follow-up commands

- `mnueron audit full --out mnueron-security-report.md`
- `mnueron audit full --json --out mnueron-security-report.json`
- `npm audit --omit=dev`
- `npx @cyclonedx/cyclonedx-npm --output-file sbom.json`
- `trivy image <your-image>`
- In the hosted web repo: `npm run test:tenant-isolation`