// Checks that openapi.yaml is valid and that every fixture agrees with it, so
// the SDKs can't be tested against answers the API would never give.
import { readFileSync } from 'node:fs';
import SwaggerParser from '@apidevtools/swagger-parser';
import Ajv from 'ajv/dist/2020.js';
import formats from 'ajv-formats';
import { load } from './spec.mjs';

const { file, operations } = load();
await SwaggerParser.validate(file);
const spec = await SwaggerParser.dereference(file);
const ajv = new Ajv({ strict: false, allErrors: true });
formats.default(ajv);

const problems = [];
const ids = new Set();
for (const o of operations) {
  if (!o.id) problems.push(`${o.method} ${o.path}: no operationId`);
  if (ids.has(o.id)) problems.push(`${o.id}: used twice`);
  ids.add(o.id);
  if (!['safe', 'rate-limit'].includes(o.retry)) problems.push(`${o.id}: x-mnueron-retry missing`);
  if (o.retry === 'safe' && ['PATCH', 'PUT', 'DELETE'].includes(o.method)) problems.push(`${o.id}: a write can't be "safe" to retry`);
}

const find = (method, path) => operations
  .filter((o) => o.method === method && new RegExp(`^/api${o.path.replace(/\{\w+\}/g, '[^/]+')}$`).test(path))
  .sort((a, b) => a.path.split('{').length - b.path.split('{').length)[0];
const against = (schema, value, where) => {
  const ok = ajv.compile(schema);
  if (!ok(value)) problems.push(`${where}: ${ajv.errorsText(ok.errors)}`);
};

const { cases } = JSON.parse(readFileSync(new URL('./fixtures/conformance.json', import.meta.url)));
const used = new Set();
for (const c of cases) for (const { request: q, response: r } of c.exchanges) {
  const o = find(q.method, q.path);
  if (!o) { problems.push(`${c.id}: ${q.method} ${q.path} is not in the contract`); continue; }
  used.add(o.id);
  const op = spec.paths[o.path][q.method.toLowerCase()];
  if (q.body) against(op.requestBody.content['application/json'].schema, q.body, `${c.id}, request`);
  for (const k of Object.keys(q.query ?? {})) {
    if (!(op.parameters ?? []).some((p) => p.in === 'query' && p.name === k)) problems.push(`${c.id}: query "${k}" is not in the contract`);
  }
  if (!r || r.status >= 500 || typeof r.body === 'string') continue;
  const answer = op.responses[r.status];
  if (!answer) { problems.push(`${c.id}: ${o.id} never answers ${r.status}`); continue; }
  const schema = answer.content?.['application/json']?.schema;
  if (schema && r.body !== undefined) against(schema, r.body, `${c.id}, response`);
}
const untested = operations.filter((o) => !used.has(o.id) && !(o.servers.length === 1 && o.servers[0] === 'self-hosted')).map((o) => o.id);
console.log(`${operations.length} operations, ${cases.length} fixtures. No fixture yet: ${untested.join(', ') || 'none'}`);
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log('Contract and fixtures agree.');
