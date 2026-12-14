import path from 'node:path';

/** Where the public demo's server writes the connections it opens (e2e/outbound-watch.mjs). */
export const OUTBOUND_LOG = path.join(import.meta.dirname, '.cache', 'public-demo-outbound.jsonl');
