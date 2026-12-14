// Integration tests run on a fixed date (still ticking), so period boundaries and "this quarter" do not
// depend on the day the tests run. Only Date is faked: timers, Prisma and the in-memory Admin API's waits are real.
import { afterEach, beforeEach, vi } from 'vitest';

export const TEST_NOW = new Date('2026-12-12T12:00:00Z');

beforeEach(() => {
  vi.useFakeTimers({ now: TEST_NOW, toFake: ['Date'], shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
});
