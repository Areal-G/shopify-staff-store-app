// Runs the app in demo mode: no Shopify account, the in-memory Admin API and seeded demo data.
//   node scripts/demo.mjs dev     -> development server with hot reload
//   node scripts/demo.mjs start   -> the production build (run `npm run build` first)
//   node scripts/demo.mjs public  -> the production build as the public demo (DEMO_PUBLIC=true): its database in
//                                    memory, no Postgres needed. SHOPIFY_APP_URL may be any address.
// dev and start need the local Postgres from docker-compose (or DATABASE_URL pointing at another database).
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.argv[2] ?? 'dev';
const port = process.env.PORT ?? '3000';

const local = {
  DEMO_MODE: '1',
  DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://staffstore:local-dev-only@127.0.0.1:5442/staffstore',
};

const env = {
  ...process.env,
  ...(mode === 'public' ? { DEMO_PUBLIC: 'true' } : local),
  PORT: port,
  // Demo mode has no login: listen on this machine only (react-router-serve listens everywhere by default).
  HOST: '127.0.0.1',
  SHOPIFY_APP_URL: process.env.SHOPIFY_APP_URL ?? `http://localhost:${port}`,
};

function run(script, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { env, stdio: 'inherit' });
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${script} exited with ${code}`))));
    process.on('SIGINT', () => child.kill('SIGINT'));
    process.on('SIGTERM', () => child.kill('SIGTERM'));
  });
}

// The public demo builds its tables in memory when it starts, and refuses to start next to a database.
if (mode !== 'public') await run(require.resolve('prisma/build/index.js'), ['migrate', 'deploy']);

if (mode === 'start' || mode === 'public') {
  await run(path.join(root, 'node_modules/@react-router/serve/bin.js'), ['./build/server/index.js']);
} else {
  await run(path.join(root, 'node_modules/@react-router/dev/bin.js'), [
    'dev',
    '--host',
    '127.0.0.1',
    '--port',
    port,
    '--strictPort',
  ]);
}
