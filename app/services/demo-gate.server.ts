// The public demo's data has one door. Every request waits at it until the sample shop is ready, and while a reset
// runs. The first seed and every reset take turns on one queue, so a reset can never run in the middle of the first
// seed (two requests arriving on a cold server) or of another reset, and a request never reads a half-seeded shop.
// A reset first waits for the requests already inside to finish, up to a time limit.

export type DemoResetMode = 'seeded' | 'empty' | 'fresh';

export interface DemoGateOptions {
  /** Builds the data the first time: the tables, then the sample shop. */
  setup: () => Promise<void>;
  /** Starts again: the sample shop, an empty shop, or a shop halfway through setup. */
  reset: (mode: DemoResetMode) => Promise<void>;
  /** The data starts again from the sample shop once it is this old... */
  maxAgeMs: number;
  /** ...or after this many changes (form posts), whichever comes first. */
  maxWrites: number;
  /** How long a reset waits for requests already inside before it goes ahead. */
  drainTimeoutMs: number;
  onError?: (error: unknown) => void;
  now?: () => number;
}

export class DemoGate {
  readonly #options: DemoGateOptions;
  readonly #now: () => number;
  /** The last job (first seed or reset) in the queue. Never rejects: a job resolves with its error, or null. */
  #queue: Promise<void> = Promise.resolve();
  #ready = false;
  #setupQueued = false;
  #resetQueued = false;
  #lastError: unknown = null;
  #seededAt = 0;
  #writes = 0;
  #inside = 0;
  #whenEmpty: (() => void)[] = [];

  constructor(options: DemoGateOptions) {
    this.#options = options;
    this.#now = options.now ?? (() => Date.now());
  }

  /** Requests inside the gate now. */
  get inside(): number {
    return this.#inside;
  }

  /** When the data was last seeded (ms), 0 before the first seed. */
  get seededAt(): number {
    return this.#seededAt;
  }

  /**
   * Waits until the data is ready and no reset is running, then lets the request in. Call the returned function
   * when the request is done (calling it again does nothing). `write` counts the request as a change.
   */
  async enter({ write = false }: { write?: boolean } = {}): Promise<() => void> {
    // Queued jobs never reject (they resolve with their error), and #settled() below waits for them.
    if (!this.#ready && !this.#setupQueued) {
      this.#setupQueued = true;
      void this.#enqueue(async () => {
        try {
          await this.#options.setup();
          this.#seeded();
        } finally {
          this.#setupQueued = false;
        }
      });
    } else if (this.#ready && !this.#resetQueued && this.#isDue()) {
      void this.#queueReset('seeded');
    }

    await this.#settled();
    if (!this.#ready) throw this.#lastError ?? new Error('The demo data could not be prepared');
    this.#inside += 1;
    if (write) this.#writes += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#inside -= 1;
      if (this.#inside === 0) for (const resolve of this.#whenEmpty.splice(0)) resolve();
    };
  }

  /** Starts again from `mode` once the requests inside are done; waits for it and throws if it failed. */
  async reset(mode: DemoResetMode = 'seeded'): Promise<void> {
    const error = await this.#queueReset(mode);
    if (error) throw error;
  }

  #isDue(): boolean {
    return this.#now() - this.#seededAt >= this.#options.maxAgeMs || this.#writes >= this.#options.maxWrites;
  }

  #seeded(): void {
    this.#ready = true;
    this.#seededAt = this.#now();
    this.#writes = 0;
  }

  #queueReset(mode: DemoResetMode): Promise<unknown> {
    this.#resetQueued = true;
    return this.#enqueue(async () => {
      try {
        await this.#options.reset(mode);
        this.#seeded();
      } finally {
        this.#resetQueued = false;
      }
    });
  }

  /** Runs `job` after the jobs before it, once no request is inside. Resolves with its error, or null. */
  #enqueue(job: () => Promise<void>): Promise<unknown> {
    const run = this.#queue.then(async () => {
      await this.#drained();
      try {
        await job();
        this.#lastError = null;
        return null;
      } catch (error) {
        this.#lastError = error;
        this.#options.onError?.(error);
        return error;
      }
    });
    this.#queue = run.then(() => undefined);
    return run;
  }

  /** Resolves once the queue is empty, including jobs added while waiting. */
  async #settled(): Promise<void> {
    for (;;) {
      const queue = this.#queue;
      await queue;
      if (queue === this.#queue) return;
    }
  }

  /** Resolves when no request is inside, or after drainTimeoutMs. */
  #drained(): Promise<void> {
    if (this.#inside === 0) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, this.#options.drainTimeoutMs);
      this.#whenEmpty.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}
