#!/usr/bin/env node
/**
 * Seed the repo's markdown docs into the mnueron docs table (the in-product
 * Docs section). Idempotent: re-running updates existing docs by slug.
 *
 * Usage:
 *   MNUERON_API_KEY=mnu_...  \
 *   MNUERON_API_URL=https://www.mnueron.com  \
 *   node scripts/seed-docs.mjs [--scope global|org] [--visibility public|internal|draft] [--prefix /v1|/api] [--dry-run]
 *
 * The token must belong to an admin (org admin for --scope org; platform
 * admin for --scope global — set MNUERON_PLATFORM_ORG_ID on the server).
 */
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

const args = process.argv.slice(2);
const flag = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : dflt;
};
const has = (name) => args.includes(name);

const BASE = (process.env.MNUERON_API_URL ?? 'http://localhost:3111').replace(/\/$/, '');
const KEY = process.env.MNUERON_API_KEY ?? process.env.MNUERON_API_TOKEN;
const PREFIX = flag('--prefix', '/v1');           // /v1 (OSS server) or /api (hosted proxy)
const SCOPE = flag('--scope', 'global');          // global | org
const VISIBILITY = flag('--visibility', 'public');
const DRY = has('--dry-run');

if (!KEY && !DRY) {
  console.error('Set MNUERON_API_KEY (admin token). Use --dry-run to preview without it.');
  process.exit(1);
}

// slug, title, category, source file
const DOCS = [
  ['media-references-design', 'Media References — Design',  'design',  'docs/design/media-references.md'],
  ['media-references-runbook','Media References — Runbook', 'runbook', 'docs/runbooks/media-references.md'],
  ['docs-publishing-design',  'Docs Publishing — Design',   'design',  'docs/design/docs-publishing.md'],
  ['integration-elevizio',    'Elevizio integration',       'guide',   'docs/integrations/elevizio.md'],
  ['compliance-readiness',    'Compliance readiness',       'guide',   'docs/compliance/readiness.md'],
];

async function api(method, path, body) {
  const res = await fetch(`${BASE}${PREFIX}${path}`, {
    method,
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json; try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { ok: res.ok, status: res.status, json };
}

async function upsert(slug, title, category, file) {
  const body_md = await readFile(join(ROOT, file), 'utf8');
  const payload = { slug, title, category, visibility: VISIBILITY, scope: SCOPE, body_md };
  if (DRY) {
    console.log(`[dry-run] ${SCOPE}/${slug} (${body_md.length} bytes, visibility=${VISIBILITY})`);
    return;
  }
  // Try create; on 409 (exists) fall back to patch by looking it up.
  let r = await api('POST', '/docs', payload);
  if (r.status === 409) {
    const got = await api('GET', `/docs/${encodeURIComponent(slug)}`);
    const id = got.json?.id;
    if (!id) { console.error(`  ! ${slug}: exists but could not resolve id`); return; }
    r = await api('PATCH', `/docs/${id}`, { title, category, visibility: VISIBILITY, body_md });
  }
  console.log(r.ok ? `  ✓ ${slug} (${r.status})` : `  ! ${slug} FAILED ${r.status}: ${JSON.stringify(r.json)}`);
}

console.log(`Seeding ${DOCS.length} docs → ${BASE}${PREFIX}/docs  scope=${SCOPE} visibility=${VISIBILITY}${DRY ? ' (dry-run)' : ''}`);
for (const d of DOCS) {
  try { await upsert(...d); }
  catch (e) { console.error(`  ! ${d[0]}: ${e.message}`); }
}
console.log('Done.');
