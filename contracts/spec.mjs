import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const ALL = ['hosted', 'self-hosted', 'local'];

/** The contract as a flat, sorted list of operations. */
export function load() {
  const file = fileURLToPath(new URL('../openapi.yaml', import.meta.url));
  const spec = parse(readFileSync(file, 'utf8'));
  const operations = Object.entries(spec.paths).flatMap(([path, item]) =>
    Object.entries(item).map(([verb, op]) => ({
      id: op.operationId, method: verb.toUpperCase(), path,
      retry: op['x-mnueron-retry'], servers: op['x-mnueron-servers'] ?? ALL,
    })));
  operations.sort((a, b) => (a.id < b.id ? -1 : 1));
  return { file, version: spec.info.version, operations };
}
