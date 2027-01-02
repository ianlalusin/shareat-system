/**
 * T-809 - the practice replay's child with a fake v1: the documents are `v1-fake.json` beside the input file, the POS day feed and the proof photo are stubs.
 * Everything else is the real child (`runPracticeChild`).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { D1_FIGURES, stubFetchers } from '../../packages/domain/tests/integration/_fixtures/pos-day';
import { reportChildFailure, runPracticeChild } from '../../scripts/lib/rehearsal/practice-run';

interface Doc {
  path: string;
  data: Record<string, unknown>;
}

const docs = JSON.parse(readFileSync(path.join(path.dirname(process.argv[2]!), 'v1-fake.json'), 'utf8')) as Doc[];
const within = (v: string, from: string, to: string): boolean => v >= from && v <= to;
/** v1 keeps no payments index of its own here: it is made from the payment documents, as the replay reads it. */
const indexRows = (collection: string): Doc[] =>
  docs.filter((d) => d.path.includes('/payments/')).map((d) => ({ path: `${collection}/${d.path.split('/').pop()}`, data: { supplierId: d.path.split('/')[3], dayKey: d.data['dayKey'] } }));

const JPEG = Uint8Array.from(Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64'));

runPracticeChild(
  {
    list: async (collection, from, to) => docs.filter((d) => d.path.startsWith(`${collection}/`) && within(d.path.split('/').pop()!, from, to)),
    sampleFieldType: async () => 'string' as const,
    listByField: async (collection, field, from, to) =>
      (collection.endsWith('/paymentsIndex') ? indexRows(collection) : docs).filter((d) => d.path.startsWith(`${collection}/`) && within(String(d.data[field]), from, to)),
  },
  { fetchers: { ...stubFetchers({ figures: { ...D1_FIGURES, methods: { Cash: 1050 } } }).fetchers, v1Erp: null }, photos: { read: async () => ({ ok: true, bytes: JPEG }) } },
).then(
  () => process.exit(0),
  (e: unknown) => {
    reportChildFailure(e);
    process.exit(1);
  },
);
