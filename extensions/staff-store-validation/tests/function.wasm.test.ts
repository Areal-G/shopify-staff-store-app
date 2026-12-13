// Runs the compiled WebAssembly with Shopify's function runner on every fixture, after checking the
// fixtures against the input query and the Function API schema. Needs `shopify app function build`
// (the Shopify CLI downloads javy and the runner; no Shopify account is needed).
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  buildFunction,
  getFunctionInfo,
  loadFixture,
  loadInputQuery,
  loadSchema,
  runFunction,
  validateTestAssets,
} from '@shopify/shopify-function-test-helpers';

const functionDir = dirname(import.meta.dirname);
const fixturesDir = join(import.meta.dirname, 'fixtures');

describe('compiled Function', () => {
  let info: Awaited<ReturnType<typeof getFunctionInfo>>;
  let schema: Awaited<ReturnType<typeof loadSchema>>;

  beforeAll(async () => {
    await buildFunction(functionDir);
    info = await getFunctionInfo(functionDir);
    schema = await loadSchema(info.schemaPath);
  }, 180_000);

  for (const file of readdirSync(fixturesDir).filter((name) => name.endsWith('.json'))) {
    it(`runs ${file}`, async () => {
      const fixture = await loadFixture(join(fixturesDir, file));
      const inputQueryPath = info.targeting[fixture.target]!.inputQueryPath;
      const inputQueryAST = await loadInputQuery(inputQueryPath);

      const validation = await validateTestAssets({ schema, fixture, inputQueryAST });
      expect(validation.inputQuery.errors).toEqual([]);
      expect(validation.inputFixture.errors).toEqual([]);
      expect(validation.outputFixture.errors).toEqual([]);

      const result = await runFunction(
        fixture,
        info.functionRunnerPath,
        info.wasmPath,
        inputQueryPath,
        info.schemaPath,
      );
      expect(result.error).toBeNull();
      expect(result.result?.output).toEqual(fixture.expectedOutput);
    }, 20_000);
  }
});
