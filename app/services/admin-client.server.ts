// A small client over the Admin GraphQL API that every Admin call in the app goes through.
//
// - HTTP 429 and GraphQL THROTTLED are retried after the wait Shopify asks for (Retry-After, or the
//   query cost against the bucket's restore rate). Shopify rejected the request, so a retry is always safe.
// - 5xx and network failures are retried with exponential backoff and jitter, but only for calls marked
//   `retry: 'safe'` (queries, and mutations that set a value, such as metafieldsSet or tagsAdd). Mutations
//   that move money (store credit) are not idempotent at Shopify, so an unknown outcome is reported
//   instead of being repeated.
// - Anything else (bad query, 4xx, GraphQL errors) fails at once with an AdminApiError.
//
// The transport is either the real `admin.graphql` from @shopify/shopify-app-react-router or the
// in-memory Admin API used by demo mode and the tests.

export interface GraphqlError {
  message: string;
  extensions?: { code?: string } & Record<string, unknown>;
}

export interface ThrottleStatus {
  maximumAvailable: number;
  currentlyAvailable: number;
  restoreRate: number;
}

export interface GraphqlBody {
  data?: unknown;
  errors?: GraphqlError[];
  extensions?: {
    cost?: {
      requestedQueryCost: number;
      actualQueryCost?: number | null;
      throttleStatus: ThrottleStatus;
    };
  };
}

export interface TransportResult {
  status: number;
  /** Seconds, from the Retry-After header of a 429. */
  retryAfterSeconds?: number | null;
  body?: GraphqlBody;
}

export type AdminTransport = (query: string, variables?: Record<string, unknown>) => Promise<TransportResult>;

export type AdminErrorKind = 'throttled' | 'server' | 'client' | 'graphql' | 'network' | 'user';

export class AdminApiError extends Error {
  constructor(
    message: string,
    readonly kind: AdminErrorKind,
    readonly attempts: number,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AdminApiError';
  }

  /** True when Shopify may have applied the call (a server error or a lost connection). */
  get outcomeUnknown(): boolean {
    return this.kind === 'server' || this.kind === 'network';
  }
}

export interface RequestOptions {
  /** 'safe' retries server and network failures too; 'throttle-only' never repeats a call that may have run. */
  retry?: 'safe' | 'throttle-only';
}

export interface AdminClient {
  request<TData>(query: string, variables?: Record<string, unknown>, options?: RequestOptions): Promise<TData>;
}

export interface AdminClientOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  onRetry?: (event: { attempt: number; delayMs: number; reason: string; operation: string }) => void;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function operationName(query: string): string {
  return /\b(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? 'anonymous';
}

/** Wait until the bucket holds the requested cost again, from the cost extension of a THROTTLED reply. */
export function throttleDelayMs(body: GraphqlBody | undefined): number | null {
  const cost = body?.extensions?.cost;
  if (!cost || cost.throttleStatus.restoreRate <= 0) return null;
  const missing = cost.requestedQueryCost - cost.throttleStatus.currentlyAvailable;
  return Math.max(0, Math.ceil((missing / cost.throttleStatus.restoreRate) * 1000));
}

export function createAdminClient(transport: AdminTransport, options: AdminClientOptions = {}): AdminClient {
  const maxAttempts = options.maxAttempts ?? 5;
  const baseDelayMs = options.baseDelayMs ?? 500;
  const maxDelayMs = options.maxDelayMs ?? 15_000;
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;

  // Exponential backoff with "equal jitter": half fixed, half random, so retries from many requests spread out.
  const backoff = (attempt: number) => {
    const ceiling = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
    return Math.round(ceiling / 2 + random() * (ceiling / 2));
  };

  return {
    async request<TData>(query: string, variables?: Record<string, unknown>, requestOptions: RequestOptions = {}) {
      const retryUnsafe = (requestOptions.retry ?? 'safe') === 'safe';
      const operation = operationName(query);

      for (let attempt = 1; ; attempt++) {
        let result: TransportResult;
        try {
          result = await transport(query, variables);
        } catch (error) {
          // A Response is the library asking React Router to answer the request itself (401 with the
          // retry-session header, or a redirect to re-authenticate). Never retry or wrap it.
          if (error instanceof Response) throw error;
          const message = error instanceof Error ? error.message : String(error);
          if (!retryUnsafe || attempt >= maxAttempts) {
            throw new AdminApiError(`${operation}: request failed (${message})`, 'network', attempt, error);
          }
          const delayMs = backoff(attempt);
          options.onRetry?.({ attempt, delayMs, reason: 'network', operation });
          await sleep(delayMs);
          continue;
        }

        const throttledError = result.body?.errors?.find((error) => error.extensions?.code === 'THROTTLED');
        if (result.status === 429 || throttledError) {
          if (attempt >= maxAttempts) {
            throw new AdminApiError(`${operation}: still throttled after ${attempt} attempts`, 'throttled', attempt);
          }
          const asked =
            result.status === 429 && result.retryAfterSeconds != null
              ? result.retryAfterSeconds * 1000
              : throttleDelayMs(result.body);
          // Never hammer: wait at least the backoff, and never longer than the cap.
          const delayMs = Math.min(maxDelayMs, Math.max(asked ?? 0, backoff(attempt)));
          options.onRetry?.({ attempt, delayMs, reason: result.status === 429 ? 'http-429' : 'throttled', operation });
          await sleep(delayMs);
          continue;
        }

        if (result.status >= 500) {
          if (!retryUnsafe || attempt >= maxAttempts) {
            throw new AdminApiError(`${operation}: Shopify answered ${result.status}`, 'server', attempt);
          }
          const delayMs = backoff(attempt);
          options.onRetry?.({ attempt, delayMs, reason: `http-${result.status}`, operation });
          await sleep(delayMs);
          continue;
        }

        if (result.status >= 400) {
          throw new AdminApiError(`${operation}: Shopify answered ${result.status}`, 'client', attempt, result.body);
        }
        if (result.body?.errors?.length) {
          const messages = result.body.errors.map((error) => error.message).join('; ');
          throw new AdminApiError(`${operation}: ${messages}`, 'graphql', attempt, result.body.errors);
        }
        if (result.body?.data === undefined || result.body.data === null) {
          throw new AdminApiError(`${operation}: no data in the reply`, 'graphql', attempt);
        }
        return result.body.data as TData;
      }
    },
  };
}

export interface UserError {
  field?: string[] | null;
  message: string;
  code?: string | null;
}

/** Mutations report bad input as userErrors in the data; turn them into an AdminApiError. */
export function assertNoUserErrors(operation: string, userErrors: readonly UserError[] | null | undefined): void {
  if (userErrors && userErrors.length > 0) {
    throw new AdminApiError(
      `${operation}: ${userErrors.map((error) => error.message).join('; ')}`,
      'user',
      1,
      userErrors,
    );
  }
}

interface ShopifyLibraryError {
  response?: { code?: number; retryAfter?: string | number; body?: unknown };
  body?: unknown;
}

/**
 * Adapts `admin.graphql` from @shopify/shopify-app-react-router. That client returns a Response on success.
 * On an HTTP error (429, 5xx, 401, other 4xx) it throws a Response with Shopify's status and body, so React
 * Router can pass a 401 on to App Bridge. GraphQL errors, THROTTLED included, arrive as a GraphqlQueryError
 * with the reply in `body`. The raw @shopify/shopify-api errors (`response.code`) are mapped too, for
 * clients created outside a request.
 */
export function shopifyTransport(
  graphql: (query: string, options?: { variables?: Record<string, unknown> }) => Promise<Response>,
): AdminTransport {
  return async (query, variables) => {
    try {
      const response = await graphql(query, { variables });
      return { status: response.status, body: (await response.json()) as GraphqlBody };
    } catch (error) {
      if (error instanceof Response) {
        // 401 and redirects belong to the framework: they make App Bridge fetch a new session token.
        if (error.status === 401 || (error.status >= 300 && error.status < 400)) throw error;
        const retryAfter = Number(error.headers.get('Retry-After'));
        return {
          status: error.status,
          retryAfterSeconds: error.headers.has('Retry-After') && Number.isFinite(retryAfter) ? retryAfter : null,
          body: await readGraphqlBody(error),
        };
      }
      const libraryError = error as ShopifyLibraryError;
      if (libraryError.body && typeof libraryError.body === 'object') {
        return { status: 200, body: libraryError.body };
      }
      const code = libraryError.response?.code;
      if (typeof code === 'number') {
        const retryAfter = Number(libraryError.response?.retryAfter);
        return { status: code, retryAfterSeconds: Number.isFinite(retryAfter) ? retryAfter : null };
      }
      throw error;
    }
  };
}

async function readGraphqlBody(response: Response): Promise<GraphqlBody | undefined> {
  try {
    const body: unknown = await response.json();
    return body && typeof body === 'object' ? body : undefined;
  } catch {
    return undefined;
  }
}
