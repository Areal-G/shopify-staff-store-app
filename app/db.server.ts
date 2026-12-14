import { PrismaClient } from '@prisma/client';
import { createDemoDatabase, type DemoDatabase } from './services/demo-database.server';
import { assertDemoModeIsSafe, isPublicDemo } from './services/demo-mode.server';

// Checked before anything connects: a demo skips Shopify's login, so it must not start where it could reach a
// real store or real data (see demo-mode.server.ts).
assertDemoModeIsSafe();

declare global {
  var prismaGlobal: PrismaClient | undefined;
  var demoDatabaseGlobal: DemoDatabase | undefined;
}

/** The public demo's database, in this process's memory. Undefined everywhere else, which uses Postgres. */
export const demoDatabase: DemoDatabase | undefined = isPublicDemo()
  ? (globalThis.demoDatabaseGlobal ??= createDemoDatabase())
  : undefined;

// One client per process; in development the module reloads, so the client is parked on globalThis.
const prisma = demoDatabase?.client ?? globalThis.prismaGlobal ?? new PrismaClient();
if (!demoDatabase && process.env.NODE_ENV !== 'production') globalThis.prismaGlobal = prisma;

export default prisma;
