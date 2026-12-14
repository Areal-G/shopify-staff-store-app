// The public demo's database: Postgres compiled to WebAssembly (PGlite), in this process's memory, behind the same
// Prisma client the rest of the app uses. There is no database account to set up and nothing is kept: each server
// start builds it from the migrations, and a reset empties it. Only the public demo (DEMO_PUBLIC=true) uses it;
// development, the tests and a real install talk to Postgres.

import { PGlite } from '@electric-sql/pglite';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaPGlite } from 'pglite-prisma-adapter';

/** The migrations, read when the app is built, so the server bundle carries them (a host may not ship prisma/). */
const MIGRATION_FILES = import.meta.glob<string>('../../prisma/migrations/*/migration.sql', {
  query: '?raw',
  import: 'default',
  eager: true,
});

export interface Migration {
  name: string;
  sql: string;
}

/** Every migration, oldest first (their folder names start with a timestamp, as `prisma migrate deploy` orders them). */
export function migrationsInOrder(): Migration[] {
  return Object.entries(MIGRATION_FILES)
    .map(([file, sql]) => ({ name: file.split('/').at(-2) ?? file, sql }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

const isCuidDefault = (value: unknown) =>
  typeof value === 'object' && value !== null && 'name' in value && value.name === 'cuid';

/** Models whose id Prisma makes up (`@default(cuid())`). */
const CUID_MODELS = new Set(
  Prisma.dmmf.datamodel.models
    .filter((model) => model.fields.some((field) => field.isId && isCuidDefault(field.default)))
    .map((model) => model.name),
);

type Row = Record<string, unknown>;

/**
 * Gives new rows ids from a counter instead of random cuids. Seeding the same data in the same order then writes the
 * same ids, so a link to an employee or a group still opens after the host starts a second copy of the server, or a
 * new one after a quiet spell: each copy has its own database, seeded the same way.
 */
function withCountedIds(client: PrismaClient, counter: { next: number }) {
  const nextId = () => `cdemo${String(++counter.next).padStart(20, '0')}`;
  const withId = (data: unknown): unknown => {
    if (Array.isArray(data)) return data.map(withId);
    if (data && typeof data === 'object' && !('id' in data)) return { id: nextId(), ...(data as Row) };
    return data;
  };
  return client.$extends({
    query: {
      $allModels: {
        create({ model, args, query }) {
          if (CUID_MODELS.has(model)) args.data = withId(args.data) as typeof args.data;
          return query(args);
        },
        createMany({ model, args, query }) {
          if (CUID_MODELS.has(model)) args.data = withId(args.data) as typeof args.data;
          return query(args);
        },
        createManyAndReturn({ model, args, query }) {
          if (CUID_MODELS.has(model)) args.data = withId(args.data) as typeof args.data;
          return query(args);
        },
        upsert({ model, args, query }) {
          if (CUID_MODELS.has(model)) args.create = withId(args.create) as typeof args.create;
          return query(args);
        },
      },
    },
  });
}

export interface DemoDatabase {
  /** The app's Prisma client, on PGlite. */
  client: PrismaClient;
  /** Creates the tables from the migrations. Runs once; later calls wait for the first. */
  migrate: () => Promise<void>;
  /** Empties every table and restarts the id counter, so the next seed writes the same ids again. */
  clear: () => Promise<void>;
  close: () => Promise<void>;
}

export function createDemoDatabase(): DemoDatabase {
  const pglite = new PGlite();
  const counter = { next: 0 };
  // The adapter is typed against an older @prisma/driver-adapter-utils, whose query arguments carry their types
  // differently; it passes the values to PGlite without reading those types, so only the declarations differ.
  const adapter = new PrismaPGlite(pglite) as unknown as NonNullable<Prisma.PrismaClientOptions['adapter']>;
  const base = new PrismaClient({ adapter });
  // A query extension only adds behaviour; the client keeps PrismaClient's methods and types.
  const client = withCountedIds(base, counter) as unknown as PrismaClient;
  let migrated: Promise<void> | null = null;

  const migrate = () => {
    migrated ??= (async () => {
      for (const migration of migrationsInOrder()) await pglite.exec(migration.sql);
    })().catch((error: unknown) => {
      migrated = null;
      throw error;
    });
    return migrated;
  };

  return {
    client,
    migrate,
    async clear() {
      await migrate();
      const { rows } = await pglite.query<{ name: string }>(
        `SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'`,
      );
      if (rows.length > 0) {
        await pglite.exec(`TRUNCATE ${rows.map((row) => `"${row.name}"`).join(', ')} RESTART IDENTITY CASCADE`);
      }
      // Lets Postgres recycle its write-ahead log; without it the files, kept in memory, grow with every reset.
      await pglite.exec('CHECKPOINT');
      counter.next = 0;
    },
    async close() {
      await base.$disconnect();
      await pglite.close();
    },
  };
}
