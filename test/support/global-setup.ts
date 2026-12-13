// Integration tests run against a throwaway Postgres database. By default that is a database called
// staffstore_test next to the docker-compose one; CI points TEST_DATABASE_URL at its own service.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { PrismaClient } from '@prisma/client';

export const DEFAULT_TEST_DATABASE_URL = 'postgresql://staffstore:local-dev-only@127.0.0.1:5442/staffstore_test';

export default async function setup(): Promise<void> {
  const url = new URL(process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL);
  const database = url.pathname.slice(1);
  if (!database.endsWith('_test')) {
    throw new Error(`Refusing to run integration tests against "${database}": the database name must end in _test`);
  }

  // Create the database from the maintenance database if it does not exist yet.
  const admin = new URL(url);
  admin.pathname = '/postgres';
  const maintenance = new PrismaClient({ datasourceUrl: admin.toString() });
  try {
    const existing = await maintenance.$queryRaw<
      { n: number }[]
    >`SELECT 1 AS n FROM pg_database WHERE datname = ${database}`;
    if (existing.length === 0) await maintenance.$executeRawUnsafe(`CREATE DATABASE "${database}"`);
  } finally {
    await maintenance.$disconnect();
  }

  const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
  execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
    env: { ...process.env, DATABASE_URL: url.toString(), PRISMA_HIDE_UPDATE_MESSAGE: '1' },
    stdio: 'pipe',
  });
}
