#!/usr/bin/env node
// Builds the browser extension for each browser from the one copy in extension/.
//
//   node scripts/extension.mjs build   [chrome|edge|all]   → dist-extension/<browser>/
//   node scripts/extension.mjs package [chrome|edge|all]   → dist-extension/mnueron-<browser>-<version>.zip
//
// Only files the extension really loads go in, so a file left in extension/
// can't end up in a store package. Building twice gives the same zip.
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC = join(ROOT, 'extension');
const OUT = join(ROOT, 'dist-extension');

/** What differs per browser. Keep this small: a difference here is one more thing to test. */
export const TARGETS = {
  chrome: { forbidden: [] },
  // Edge refuses packages with an update_url, and names that mention Chrome.
  edge: { forbidden: ['update_url'], noMentionOf: /chrome|google/i },
};

// A chrome.<api> that needs a permission in the manifest.
const NEEDS = { identity: 'identity', scripting: 'scripting', cookies: 'cookies', history: 'history', downloads: 'downloads', notifications: 'notifications', alarms: 'alarms', contextMenus: 'contextMenus', webRequest: 'webRequest', storage: 'storage' };

const read = (f) => readFileSync(join(SRC, f), 'utf8');

/** Every file the manifest leads to, through pages and imports. */
function filesOf(manifest) {
  const todo = [
    manifest.background.service_worker, manifest.action.default_popup, manifest.options_page,
    ...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon),
    ...manifest.content_scripts.flatMap((c) => [...(c.js ?? []), ...(c.css ?? [])]),
  ];
  const seen = new Set();
  while (todo.length) {
    const f = posix.normalize(todo.pop());
    if (seen.has(f)) continue;
    seen.add(f);
    const near = (p) => posix.join(posix.dirname(f), p);
    if (f.endsWith('.html')) for (const m of read(f).matchAll(/<(?:script|img|link)\b[^>]*?\b(?:src|href)="([^"#]+)"/g)) todo.push(near(m[1]));
    if (f.endsWith('.js')) for (const m of read(f).matchAll(/(?:^|\n)\s*(?:import|export)\b[^'"\n]*?from\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]/g)) todo.push(near(m[1] ?? m[2]));
  }
  return [...seen].sort();
}

/** What a store would refuse, or what breaks only in one browser. */
export function problems(target, manifest, files) {
  const t = TARGETS[target];
  const out = [];
  if (manifest.manifest_version !== 3) out.push('needs Manifest V3');
  if (manifest.description.length > 132) out.push('the description is over 132 characters');
  for (const k of t.forbidden) if (k in manifest) out.push(`${k} is not allowed`);
  if (t.noMentionOf?.test(`${manifest.name} ${manifest.description}`)) out.push('the name or description mentions Chrome');
  for (const f of files.filter((x) => /\.(js|html)$/.test(x))) {
    const text = read(f);
    if (/<script\b[^>]*\bsrc="(?:https?:)?\/\//.test(text) || /\bimport\(\s*['"`]https?:|\bimportScripts\(\s*['"`]https?:/.test(text)) out.push(`${f}: loads code from the internet`);
    if (/\beval\s*\(|new Function\s*\(/.test(text)) out.push(`${f}: runs text as code`);
    if (/<script(?![^>]*\bsrc=)[^>]*>\s*\S/.test(text)) out.push(`${f}: has a script inside the page`);
    const code = text.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
    for (const [api, permission] of Object.entries(NEEDS)) {
      if (new RegExp(`\\b(?:chrome|browser)\\.${api}\\b`).test(code) && !manifest.permissions.includes(permission)) out.push(`${f}: uses chrome.${api} without the "${permission}" permission`);
    }
  }
  return out;
}

export function build(target) {
  const manifest = JSON.parse(read('manifest.json'));
  const files = filesOf(manifest);
  const bad = problems(target, manifest, files);
  if (bad.length) throw new Error(`${target}:\n  ${bad.join('\n  ')}`);
  const dir = join(OUT, target);
  rmSync(dir, { recursive: true, force: true });
  for (const f of files) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    cpSync(join(SRC, f), join(dir, f));
  }
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  cpSync(join(ROOT, 'LICENSE'), join(dir, 'LICENSE'));
  return { dir, version: manifest.version, files: [...files, 'LICENSE', 'manifest.json'].sort() };
}

export function pack(target) {
  const { dir, version, files } = build(target);
  const mtime = new Date(2020, 0, 1);
  const zip = zipSync(Object.fromEntries(files.map((f) => [f, [readFileSync(join(dir, f)), { mtime, level: 9 }]])));
  const file = join(OUT, `mnueron-${target}-${version}.zip`);
  writeFileSync(file, zip);
  return { file, bytes: zip.length, count: files.length, sha256: createHash('sha256').update(zip).digest('hex') };
}

if (process.argv[1] && normalize(process.argv[1]) === normalize(fileURLToPath(import.meta.url))) {
  const [cmd, which = 'all'] = process.argv.slice(2);
  const targets = which === 'all' ? Object.keys(TARGETS) : [which];
  if (!['build', 'package'].includes(cmd) || targets.some((t) => !TARGETS[t])) {
    console.error(`Use: node scripts/extension.mjs build|package ${Object.keys(TARGETS).join('|')}|all`);
    process.exit(2);
  }
  try {
    for (const t of targets) {
      if (cmd === 'build') { const r = build(t); console.log(`${t}: ${r.files.length} files in ${r.dir}`); }
      else { const r = pack(t); console.log(`${t}: ${r.file}\n  ${r.count} files, ${r.bytes} bytes, sha256 ${r.sha256}`); }
    }
  } catch (e) { console.error(e.message); process.exit(1); }
}
