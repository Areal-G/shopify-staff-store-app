import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cartValidationsGenerateRun } from '../src';
import { CASES, expectedOutput } from './cases';
import { fixtureText } from './write-fixtures';

describe('cartValidationsGenerateRun', () => {
  for (const testCase of CASES) {
    it(`${testCase.name}: ${testCase.description}`, () => {
      expect(cartValidationsGenerateRun(testCase.input)).toEqual(expectedOutput(testCase.errors));
    });
  }

  it('targets every error at the cart, the target Shopify lists for cart-wide errors', () => {
    for (const testCase of CASES) {
      const [operation] = cartValidationsGenerateRun(testCase.input).operations;
      for (const error of operation?.validationAdd.errors ?? []) expect(error.target).toBe('$.cart');
    }
  });
});

describe('fixtures for the WebAssembly runner', () => {
  const dir = join(import.meta.dirname, 'fixtures');

  it('are up to date with the cases (npm run fixtures -w extensions/staff-store-validation)', () => {
    const files = readdirSync(dir)
      .filter((file) => file.endsWith('.json'))
      .sort();
    expect(files).toEqual(CASES.map((testCase) => `${testCase.name}.json`).sort());
    for (const testCase of CASES) {
      expect(readFileSync(join(dir, `${testCase.name}.json`), 'utf8').replace(/\r\n/g, '\n')).toBe(
        fixtureText(testCase.name),
      );
    }
  });
});
