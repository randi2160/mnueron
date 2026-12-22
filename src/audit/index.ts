import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { redact } from '../store/redactor.js';

type AuditStatus = 'pass' | 'warn' | 'fail' | 'manual' | 'info';

interface AuditCheck {
  id: string;
  title: string;
  status: AuditStatus;
  evidence: string;
  recommendation?: string;
}

interface AuditSection {
  id: string;
  title: string;
  checks: AuditCheck[];
}

const SECTION_TITLES: Record<string, string> = {
  auth: 'Authentication & access control',
  encryption: 'Encryption',
  secrets: 'Secrets management',
  pii: 'Memory data leakage / PII',
  hipaa: 'HIPAA readiness',
  soc2: 'SOC 2 control mapping',
  database: 'Database security',
  storage: 'Cloud storage security',
  backup: 'Backup & recovery',
  logging: 'Audit logging',
  vulnerabilities: 'Vulnerability scan',
  'supply-chain': 'Supply chain security',
  isolation: 'Memory isolation',
  tenancy: 'Multi-tenant security',
  privacy: 'Data export / right to delete',
  pentest: 'Application security testing',
  infrastructure: 'Infrastructure security',
  meetings: 'Meeting intelligence security',
};

const FULL_ORDER = Object.keys(SECTION_TITLES);

export async function cmdAudit(args: string[]) {
  const parsed = parseAuditArgs(args);
  const sections = await buildAudit(parsed.sections);
  const report = renderReport(sections, parsed.json);

  if (parsed.out) {
    await writeFile(parsed.out, report, 'utf8');
    console.log(`Wrote audit report: ${parsed.out}`);
    return;
  }

  console.log(report);
}

function parseAuditArgs(args: string[]) {
  let out: string | undefined;
  let json = false;
  const requested: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if ((a === '--out' || a === '-o') && args[i + 1]) out = resolve(args[++i]);
    else if (a === '--json') json = true;
    else if (a === 'full') requested.push(...FULL_ORDER);
    else if (a && !a.startsWith('-')) requested.push(a);
  }

  const sections = requested.length > 0 ? requested : ['full'];
  const expanded = sections.includes('full')
    ? FULL_ORDER
    : sections.filter((s) => SECTION_TITLES[s]);

  if (expanded.length === 0) {
    console.error('Usage: mnueron audit full|auth|encryption|secrets|pii|hipaa|soc2|database|storage|backup|logging|vulnerabilities|supply-chain|isolation|tenancy|privacy|pentest|infrastructure|meetings [--out report.md] [--json]');
    process.exit(1);
  }

  return { sections: [...new Set(expanded)], out, json };
}

async function buildAudit(sectionIds: string[]): Promise<AuditSection[]> {
  const configPath = join(homedir(), '.mnueron', 'config.json');
  const dbPath = process.env.MNUERON_DB_PATH ?? join(homedir(), '.mnueron', 'memories.db');
  const config = await readJson(configPath);
  const configObj = isRecord(config) ? config : {};
  const hostedUrl =
    process.env.MNUERON_API_URL ??
    (typeof configObj.apiUrl === 'string' ? configObj.apiUrl : undefined);
  const hostedToken =
    process.env.MNUERON_API_TOKEN ??
    (typeof configObj.apiToken === 'string' ? configObj.apiToken : undefined);
  const localDbExists = existsSync(dbPath);

  const sections: AuditSection[] = [];
  for (const id of sectionIds) {
    switch (id) {
      case 'auth':
        sections.push(section(id, [
          check('auth-mode', 'Configured operating mode', hostedUrl && hostedToken ? 'pass' : 'pass', hostedUrl && hostedToken ? `Hosted sync configured for ${hostedUrl}.` : 'Local SQLite mode; no cloud auth token required.'),
          check('auth-token', 'Hosted API/device token present only when hosted mode is used', hostedUrl && !hostedToken ? 'fail' : 'pass', hostedUrl && !hostedToken ? 'Hosted URL is configured but no token is available.' : 'Token requirement is consistent with selected mode.', hostedUrl && !hostedToken ? 'Run mnueron setup --token mnu_xxx or switch back to --local.' : undefined),
          check('mfa', 'MFA / SSO enforcement', 'manual', 'Local CLI cannot verify hosted identity provider controls.', 'For Business/Enterprise, verify MFA/SSO policy in the cloud admin console and export evidence.'),
          check('rbac', 'RBAC configured for hosted orgs', 'manual', 'Local CLI cannot inspect all hosted org roles without an admin API token.', 'Run the hosted admin security report before enterprise procurement.'),
        ]));
        break;
      case 'encryption':
        sections.push(section(id, [
          check('transport', 'Cloud transport uses HTTPS', hostedUrl ? (hostedUrl.startsWith('https://') ? 'pass' : 'fail') : 'info', hostedUrl ? `MNUERON_API_URL=${hostedUrl}` : 'No hosted URL configured; local-only mode.', hostedUrl && !hostedUrl.startsWith('https://') ? 'Use https:// for hosted sync.' : undefined),
          check('local-db', 'Local database exists', localDbExists ? 'pass' : 'warn', localDbExists ? `Found ${dbPath}.` : `No local database found at ${dbPath}.`),
          check('sqlite-encryption', 'SQLite at-rest encryption', 'warn', 'Default local SQLite is OS/filesystem protected, not SQLCipher-encrypted.', 'For regulated customers, add optional SQLCipher or encrypted volume guidance.'),
          check('cloud-at-rest', 'Cloud Postgres/S3 encryption at rest', hostedUrl ? 'manual' : 'info', hostedUrl ? 'Requires cloud provider evidence.' : 'Not applicable to local-only mode.', 'Attach Supabase/AWS/GCP encryption evidence in the enterprise packet.'),
        ]));
        break;
      case 'secrets':
        sections.push(section(id, await secretChecks(configPath, config)));
        break;
      case 'pii':
        sections.push(section(id, memoryLeakChecks(dbPath)));
        break;
      case 'hipaa':
        sections.push(section(id, [
          check('phi-detection', 'PHI/PII detection', 'warn', 'Secret redaction exists; broad PHI classifier is not yet verified by this local audit.', 'Add a dedicated PHI detector test set before claiming HIPAA readiness.'),
          check('audit-trail', 'Access audit trail', hostedUrl ? 'manual' : 'info', hostedUrl ? 'Hosted audit_log and secret_access_log must be reviewed.' : 'Local-only mode audit trail is limited to local metadata/history.'),
          check('baa', 'Business Associate Agreement', 'manual', 'Contractual control, not testable by CLI.', 'Do not claim HIPAA compliance without BAA process and legal review.'),
          check('retention', 'Retention / deletion policy', 'manual', 'Requires org policy review.', 'Verify retention settings, exports, and deletion workflow for the customer org.'),
        ]));
        break;
      case 'soc2':
        sections.push(section(id, [
          check('security', 'Security controls mapped', 'manual', 'SOC 2 is an evidence program, not a single technical scan.', 'Map this report to CC6/CC7 controls and attach logs/screenshots.'),
          check('availability', 'Availability / backup controls', 'manual', 'Requires cloud monitoring and incident evidence.', 'Attach uptime, backup, restore, and incident-response evidence.'),
          check('confidentiality', 'Confidentiality controls', 'manual', 'Requires policy + technical evidence.', 'Attach encryption, tenant isolation, redaction, and access-review evidence.'),
        ]));
        break;
      case 'database':
        sections.push(section(id, [
          check('local-db-present', 'Local SQLite database present', localDbExists ? 'pass' : 'warn', localDbExists ? `Found ${dbPath}.` : 'No local DB found.'),
          check('hosted-db-public', 'Hosted DB public exposure', hostedUrl ? 'manual' : 'info', hostedUrl ? 'Requires hosted infrastructure scan.' : 'Not applicable to local-only mode.'),
          check('rls', 'Postgres RLS tenant isolation', hostedUrl ? 'manual' : 'info', hostedUrl ? 'Run tenant-isolation test against hosted web app.' : 'Not applicable to local-only mode.', 'For web repo: npm run test:tenant-isolation after setting .env.tenant-tests.'),
        ]));
        break;
      case 'storage':
        sections.push(section(id, [
          check('archive-manifest', 'Archive manifest / destination configured', 'manual', 'Local CLI does not yet inspect cloud archive settings.', 'Verify S3/Drive bucket encryption, public access block, lifecycle, and versioning.'),
          check('recordings', 'Large artifacts separated from hot memory', 'manual', 'Meeting recordings/transcripts should use archive storage pointers.', 'Confirm Meet uploads do not store raw recordings in the hot memory table.'),
        ]));
        break;
      case 'backup':
        sections.push(section(id, [
          check('local-db-backup', 'Local DB backup path', localDbExists ? 'manual' : 'warn', localDbExists ? `Back up ${dbPath}.` : 'No local DB found.', 'Document export/backup command and restore drill.'),
          check('restore-test', 'Restore test evidence', 'manual', 'Restore success must be demonstrated per customer/org.', 'Run a restore drill and attach timestamped result.'),
        ]));
        break;
      case 'logging':
        sections.push(section(id, [
          check('local-history', 'Local mutation history', 'pass', 'Memory updates include metadata history in local provider code.'),
          check('hosted-audit-log', 'Hosted audit log', hostedUrl ? 'manual' : 'info', hostedUrl ? 'Hosted audit_log evidence required.' : 'Not applicable to local-only mode.'),
          check('secret-access-log', 'Secret decrypt audit log', hostedUrl ? 'manual' : 'info', hostedUrl ? 'Verify secret_access_log rows for every decrypt.' : 'Not applicable to local-only mode.'),
        ]));
        break;
      case 'vulnerabilities':
        sections.push(section(id, [
          check('npm-audit', 'Node dependency audit', 'manual', 'Run: npm audit --omit=dev', 'For release gates, fail on critical/high CVEs or document accepted risk.'),
          check('container-scan', 'Container/image scan', 'manual', 'Run: trivy image <image> if shipping Docker images.'),
        ]));
        break;
      case 'supply-chain':
        sections.push(section(id, [
          check('sbom', 'SBOM generated', 'manual', 'Run: npx @cyclonedx/cyclonedx-npm --output-file sbom.json', 'Publish SBOM with enterprise release artifacts.'),
          check('package-signing', 'Package signing/provenance', 'manual', 'Verify npm provenance or signed release artifacts.'),
        ]));
        break;
      case 'isolation':
        sections.push(section(id, [
          check('local-user-boundary', 'Local machine boundary', 'info', 'Local SQLite is scoped to the OS user profile.'),
          check('namespace-isolation', 'Namespace/project isolation', 'manual', 'Requires functional tests per provider and hosted org.'),
          check('tenant-test', 'Cross-tenant access test', hostedUrl ? 'manual' : 'info', hostedUrl ? 'Run web tenant-isolation test suite.' : 'Not applicable to local-only mode.', 'In web repo: npm run test:tenant-isolation.'),
        ]));
        break;
      case 'tenancy':
        sections.push(section(id, [
          check('multi-tenant-mode', 'Hosted multi-tenant mode', hostedUrl ? 'manual' : 'info', hostedUrl ? 'Hosted mode configured; tenancy must be tested against cloud.' : 'Local-only mode has no shared tenant backend.'),
          check('rls-evidence', 'RLS evidence for every tenant table', 'manual', 'Attach migration/policy evidence and test output.'),
        ]));
        break;
      case 'privacy':
        sections.push(section(id, [
          check('export', 'Data export available', 'manual', 'Verify export flow for current customer org.'),
          check('delete', 'Right-to-delete workflow', 'manual', 'Verify account/org deletion removes tenant data and preserves only allowed audit/billing records.'),
          check('local-first', 'Local-first source of truth', 'pass', 'Local mode saves to SQLite first; hosted sync is opt-in.'),
        ]));
        break;
      case 'pentest':
        sections.push(section(id, [
          check('sqli', 'SQL injection tests', 'manual', 'Run DAST/API tests against hosted endpoints.'),
          check('xss', 'XSS tests', 'manual', 'Run frontend security tests for stored/rendered memories.'),
          check('ssrf-csrf', 'SSRF/CSRF tests', 'manual', 'Verify webhook/import/fetch endpoints and cookie/session protections.'),
        ]));
        break;
      case 'infrastructure':
        sections.push(section(id, [
          check('ports', 'Open ports/firewall', 'manual', 'Local CLI cannot scan hosted cloud from here.', 'Run cloud security group review and external port scan.'),
          check('cron-secrets', 'Cron/admin secrets', 'manual', 'Verify CRON_SECRET and admin env vars are rotated and scoped.'),
        ]));
        break;
      case 'meetings':
        sections.push(section(id, [
          check('recording-encryption', 'Meeting recordings encrypted', 'manual', 'Verify native/Granola/Fathom/Zoom/Teams storage path encryption.'),
          check('transcript-retention', 'Transcript retention policy', 'manual', 'Verify Meet retention settings per org/project.'),
          check('meeting-audit', 'Meeting action audit log', hostedUrl ? 'manual' : 'info', hostedUrl ? 'Verify meet_audit_events for upload/sync/delete/share.' : 'Not applicable to local-only mode.'),
        ]));
        break;
    }
  }

  return sections;
}

async function secretChecks(configPath: string, config: unknown): Promise<AuditCheck[]> {
  const checks: AuditCheck[] = [];
  if (!existsSync(configPath)) {
    checks.push(check('config-present', 'Mnueron config file', 'info', `No config file at ${configPath}.`));
  } else {
    const raw = await readFile(configPath, 'utf8');
    const redacted = redact(raw);
    checks.push(check('config-present', 'Mnueron config file', 'pass', `Found ${configPath}.`));
    checks.push(check(
      'config-secret-scan',
      'Config secret scan',
      redacted.count > 0 ? 'warn' : 'pass',
      redacted.count > 0
        ? `Detected ${redacted.count} secret-like value(s): ${redacted.kinds.join(', ')}.`
        : 'No known secret pattern detected in config.',
      redacted.count > 0 ? 'Prefer OS keychain/credential manager for hosted device tokens.' : undefined,
    ));
  }

  const c = config as { apiToken?: unknown } | null;
  checks.push(check(
    'hosted-token-storage',
    'Hosted token storage',
    c && typeof c.apiToken === 'string' ? 'warn' : 'pass',
    c && typeof c.apiToken === 'string'
      ? 'Hosted API token is persisted in ~/.mnueron/config.json.'
      : 'No persisted hosted token found in config.',
    c && typeof c.apiToken === 'string' ? 'Business edition should move device tokens to OS keychain or encrypted store.' : undefined,
  ));
  return checks;
}

function memoryLeakChecks(dbPath: string): AuditCheck[] {
  if (!existsSync(dbPath)) {
    return [check('db-present', 'Local memory DB present', 'warn', `No local database found at ${dbPath}.`)];
  }

  try {
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    const rows = db.prepare('SELECT content FROM memories ORDER BY created_at DESC LIMIT 500').all() as Array<{ content: string }>;
    db.close();
    let secretHits = 0;
    let ssnHits = 0;
    let ccHits = 0;
    for (const row of rows) {
      const content = String(row.content ?? '');
      const r = redact(content);
      if (r.count > 0) secretHits += r.count;
      ssnHits += countMatches(content, /\b\d{3}-\d{2}-\d{4}\b/g);
      ccHits += countLikelyCreditCards(content);
    }
    return [
      check('sample-size', 'Recent memories scanned', 'pass', `Scanned ${rows.length} recent local memories from ${dbPath}.`),
      check('secret-leakage', 'API keys/tokens in memories', secretHits > 0 ? 'fail' : 'pass', `${secretHits} known secret pattern(s) detected.`, secretHits > 0 ? 'Review affected memories, rotate exposed credentials, and confirm redaction was enabled on every write path.' : undefined),
      check('ssn-leakage', 'SSN-like values in memories', ssnHits > 0 ? 'warn' : 'pass', `${ssnHits} SSN-like value(s) detected.`),
      check('cc-leakage', 'Credit-card-like values in memories', ccHits > 0 ? 'warn' : 'pass', `${ccHits} credit-card-like value(s) detected.`),
    ];
  } catch (e) {
    return [check('memory-scan', 'Memory leakage scan', 'warn', `Could not scan local memories: ${e instanceof Error ? e.message : String(e)}`)];
  }
}

function section(id: string, checks: AuditCheck[]): AuditSection {
  return { id, title: SECTION_TITLES[id] ?? id, checks };
}

function check(id: string, title: string, status: AuditStatus, evidence: string, recommendation?: string): AuditCheck {
  return { id, title, status, evidence, recommendation };
}

async function readJson(path: string): Promise<unknown | null> {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function countMatches(content: string, re: RegExp): number {
  return [...content.matchAll(re)].length;
}

function countLikelyCreditCards(content: string): number {
  const candidates = content.match(/\b(?:\d[ -]*?){13,19}\b/g) ?? [];
  return candidates.filter((c) => luhn(c.replace(/\D/g, ''))).length;
}

function luhn(value: string): boolean {
  if (value.length < 13 || value.length > 19) return false;
  let sum = 0;
  let doubleDigit = false;
  for (let i = value.length - 1; i >= 0; i--) {
    let n = Number(value[i]);
    if (doubleDigit) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    doubleDigit = !doubleDigit;
  }
  return sum % 10 === 0;
}

function renderReport(sections: AuditSection[], json: boolean): string {
  if (json) return JSON.stringify({ generated_at: new Date().toISOString(), sections, score: score(sections) }, null, 2);

  const s = score(sections);
  const lines = [
    '# Mnueron Security Audit',
    '',
    `Generated: ${new Date().toISOString()}`,
    `Overall score: ${s.score}/100 (${s.pass} pass, ${s.warn} warn, ${s.fail} fail, ${s.manual} manual)`,
    '',
    '> This is a readiness report, not a certification. Manual items require cloud-console, legal, vendor, or customer-specific evidence.',
    '',
  ];

  for (const section of sections) {
    lines.push(`## ${section.title}`, '');
    for (const c of section.checks) {
      lines.push(`- ${symbol(c.status)} **${c.title}** (${c.id})`);
      lines.push(`  - Evidence: ${c.evidence}`);
      if (c.recommendation) lines.push(`  - Recommendation: ${c.recommendation}`);
    }
    lines.push('');
  }

  lines.push('## Useful follow-up commands', '');
  lines.push('- `mnueron audit full --out mnueron-security-report.md`');
  lines.push('- `mnueron audit full --json --out mnueron-security-report.json`');
  lines.push('- `npm audit --omit=dev`');
  lines.push('- `npx @cyclonedx/cyclonedx-npm --output-file sbom.json`');
  lines.push('- `trivy image <your-image>`');
  lines.push('- In the hosted web repo: `npm run test:tenant-isolation`');
  return lines.join('\n');
}

function score(sections: AuditSection[]) {
  const checks = sections.flatMap((s) => s.checks);
  const pass = checks.filter((c) => c.status === 'pass').length;
  const warn = checks.filter((c) => c.status === 'warn').length;
  const fail = checks.filter((c) => c.status === 'fail').length;
  const manual = checks.filter((c) => c.status === 'manual').length;
  const scored = checks.filter((c) => c.status !== 'manual' && c.status !== 'info');
  const total = Math.max(1, scored.length);
  const scoreValue = Math.max(0, Math.round(((pass + warn * 0.5) / total) * 100) - fail * 10);
  return { score: Math.min(100, scoreValue), pass, warn, fail, manual };
}

function symbol(status: AuditStatus): string {
  if (status === 'pass') return 'PASS';
  if (status === 'warn') return 'WARN';
  if (status === 'fail') return 'FAIL';
  if (status === 'manual') return 'MANUAL';
  return 'INFO';
}
