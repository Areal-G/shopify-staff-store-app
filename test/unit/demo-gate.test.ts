import { describe, expect, it } from 'vitest';
import { DemoGate, type DemoGateOptions, type DemoResetMode } from '../../app/services/demo-gate.server';

const HOUR = 60 * 60 * 1000;

/** A promise the test settles by hand. */
function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets every queued promise callback run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function gate(overrides: Partial<DemoGateOptions> = {}) {
  const clock = { now: 1_000_000 };
  const log: string[] = [];
  const instance = new DemoGate({
    setup: () => {
      log.push('setup');
      return Promise.resolve();
    },
    reset: (mode: DemoResetMode) => {
      log.push(`reset:${mode}`);
      return Promise.resolve();
    },
    maxAgeMs: HOUR,
    maxWrites: 3,
    drainTimeoutMs: 1_000,
    now: () => clock.now,
    ...overrides,
  });
  return { gate: instance, clock, log };
}

describe('DemoGate', () => {
  it('seeds once for requests that arrive together on a cold server, and lets them in after', async () => {
    const seeding = deferred();
    let setups = 0;
    const { gate: demo } = gate({
      setup: () => {
        setups += 1;
        return seeding.promise;
      },
    });
    let entered = 0;
    const requests = Array.from({ length: 10 }, () =>
      demo.enter().then((leave) => {
        entered += 1;
        return leave;
      }),
    );
    await flush();
    expect(entered).toBe(0);
    seeding.resolve();
    const leaves = await Promise.all(requests);
    expect(setups).toBe(1);
    expect(entered).toBe(10);
    expect(demo.inside).toBe(10);
    for (const leave of leaves) leave();
    expect(demo.inside).toBe(0);
  });

  it('reports a failed seed to the waiting requests, and tries again on the next one', async () => {
    let attempts = 0;
    const errors: unknown[] = [];
    const { gate: demo } = gate({
      setup: () => {
        attempts += 1;
        return attempts === 1 ? Promise.reject(new Error('no tables')) : Promise.resolve();
      },
      onError: (error) => errors.push(error),
    });
    await expect(Promise.all([demo.enter(), demo.enter()])).rejects.toThrow('no tables');
    expect(errors).toHaveLength(1);
    const leave = await demo.enter();
    expect(attempts).toBe(2);
    leave();
  });

  it('starts again from the sample shop once the data is an hour old, once, before letting requests in', async () => {
    const { gate: demo, clock, log } = gate();
    (await demo.enter())();
    clock.now += HOUR - 1;
    (await demo.enter())();
    expect(log).toEqual(['setup']);

    clock.now += 1;
    const leaves = await Promise.all([demo.enter(), demo.enter(), demo.enter()]);
    expect(log).toEqual(['setup', 'reset:seeded']);
    expect(demo.seededAt).toBe(clock.now);
    for (const leave of leaves) leave();
  });

  it('starts again sooner after many changes; reading counts for nothing', async () => {
    const { gate: demo, log } = gate({ maxWrites: 3 });
    for (let i = 0; i < 5; i++) (await demo.enter())();
    for (let i = 0; i < 3; i++) (await demo.enter({ write: true }))();
    expect(log).toEqual(['setup']);
    (await demo.enter())();
    expect(log).toEqual(['setup', 'reset:seeded']);
    (await demo.enter({ write: true }))();
    expect(log).toEqual(['setup', 'reset:seeded']);
  });

  it('waits for the requests inside before a reset, and holds new requests until it is done', async () => {
    const { gate: demo, log } = gate();
    const reading = await demo.enter();

    const reset = demo.reset('empty');
    await flush();
    expect(log).toEqual(['setup']);

    let lateEntered = false;
    const late = demo.enter().then((leave) => {
      lateEntered = true;
      return leave;
    });
    await flush();
    expect(lateEntered).toBe(false);

    reading();
    await reset;
    expect(log).toEqual(['setup', 'reset:empty']);
    (await late)();
    expect(lateEntered).toBe(true);
  });

  it('goes ahead after the time limit when a request inside never finishes', async () => {
    const { gate: demo, log } = gate({ drainTimeoutMs: 20 });
    await demo.enter();
    await demo.reset();
    expect(log).toEqual(['setup', 'reset:seeded']);
  });

  it('runs a reset asked for during the first seed after it, never alongside', async () => {
    const seeding = deferred();
    const running: string[] = [];
    const overlaps: string[] = [];
    const job = async (name: string, wait?: Promise<void>) => {
      if (running.length > 0) overlaps.push(`${name} during ${running.join(',')}`);
      running.push(name);
      await wait;
      running.pop();
    };
    const { gate: demo } = gate({ setup: () => job('setup', seeding.promise), reset: (mode) => job(mode) });
    const first = demo.enter();
    await flush();
    const reset = demo.reset('fresh');
    seeding.resolve();
    await reset;
    (await first)();
    expect(overlaps).toEqual([]);
  });

  it('passes a failed reset to the caller and keeps the gate open with the data it has', async () => {
    const { gate: demo } = gate({ reset: () => Promise.reject(new Error('disk full')) });
    (await demo.enter())();
    await expect(demo.reset()).rejects.toThrow('disk full');
    const leave = await demo.enter();
    leave();
    leave();
    expect(demo.inside).toBe(0);
  });
});
