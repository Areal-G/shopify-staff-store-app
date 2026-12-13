// Writes tests/fixtures/<case>.json in the format of Shopify's function test helpers and
// `shopify app function run`, so the compiled WebAssembly is checked against the same cases.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CASES, expectedOutput } from './cases';

export function fixtureFor(name: string) {
  const testCase = CASES.find((candidate) => candidate.name === name);
  if (!testCase) throw new Error(`No case called ${name}`);
  return {
    payload: {
      export: 'cart-validations-generate-run',
      target: 'cart.validations.generate.run',
      input: testCase.input,
      output: expectedOutput(testCase.errors),
    },
  };
}

export function fixtureText(name: string): string {
  return JSON.stringify(fixtureFor(name), null, 2) + '\n';
}

if (process.argv[1]?.endsWith('write-fixtures.ts')) {
  const dir = join(import.meta.dirname, 'fixtures');
  mkdirSync(dir, { recursive: true });
  for (const file of readdirSync(dir)) rmSync(join(dir, file));
  for (const testCase of CASES) writeFileSync(join(dir, `${testCase.name}.json`), fixtureText(testCase.name));
  console.log(`Wrote ${CASES.length} fixtures`);
}
