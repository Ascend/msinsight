import { readFileSync, writeFileSync } from 'node:fs';

// A source-only Host checkout must still record traces without installing the viewer.
const source = new URL('../packages/run-trace/contract.ts', import.meta.url);
const target = new URL('../../modules/insight_web_agent/server/observability/hostWire.ts', import.meta.url);
const normalize = (s: string) => s.replace(/\r\n/g, '\n');
const expected = '// Generated wire-only snapshot from insighteval/packages/run-trace/contract.ts; see sync-host-wire.ts.\n'
    + normalize(readFileSync(source, 'utf8'));
if (process.argv.includes('--write')) writeFileSync(target, expected);
else if (normalize(readFileSync(target, 'utf8')) !== expected) throw new Error('Stale Host wire contract. Run node insighteval/scripts/sync-host-wire.ts --write from the repository root.');
