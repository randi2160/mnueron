// Run: node --test tests/extension/package.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TARGETS, build, pack, problems } from '../../scripts/extension.mjs';

const manifest = () => JSON.parse(readFileSync(new URL('../../extension/manifest.json', import.meta.url)));

test('every browser gets the same files', () => {
  const [first, ...rest] = Object.keys(TARGETS).map(build);
  for (const b of rest) {
    assert.deepEqual(b.files, first.files);
    for (const f of b.files) assert.ok(readFileSync(join(b.dir, f)).equals(readFileSync(join(first.dir, f))), f);
  }
});

test('the package holds what the manifest needs and no unused or store files', () => {
  const { files } = build('edge');
  for (const f of ['background.js', 'popup.html', 'popup.js', 'options.js', 'lib/platform.js', 'icons/icon-128.png']) assert.ok(files.includes(f), f);
  for (const f of files) assert.doesNotMatch(f, /\.md$|store-assets|firefox|auth\.js|self_healing/);
});

test('packing twice gives the same file', () => {
  assert.equal(pack('chrome').sha256, pack('chrome').sha256);
});

test('asks for no more than it needs', () => {
  const m = manifest();
  assert.deepEqual(m.permissions, ['storage', 'activeTab', 'tabs']);
  assert.ok(!m.host_permissions.some((h) => h === '<all_urls>' || h.startsWith('*://*/') || h === 'https://*/*'));
  assert.equal('externally_connectable' in m || 'web_accessible_resources' in m, false);
});

test('store problems are caught before upload', () => {
  const files = ['popup.html'];
  assert.match(problems('edge', { ...manifest(), update_url: 'x' }, files).join(), /update_url/);
  assert.match(problems('edge', { ...manifest(), name: 'mnueron for Chrome' }, files).join(), /mentions Chrome/);
  assert.match(problems('chrome', { ...manifest(), permissions: [] }, ['popup.js']).join(), /without the "storage" permission/);
  assert.match(problems('chrome', manifest(), ['lib/auth.js']).join(), /identity/);
});
