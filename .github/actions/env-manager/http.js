import { setTimeout as sleep } from 'node:timers/promises';

const RETRYABLE_STATUSES = [429, 500, 502, 503, 504];

// Returns the status and body of the last attempt. Retries a request that fails, takes over 60 s
// or returns one of RETRYABLE_STATUSES. `signal` aborts the request and its retries.
export async function fetchWithRetries(url, init, { attempts = 3, signal } = {}) {
  for (let attempt = 1; ; attempt++) {
    const timeout = AbortSignal.timeout(60_000);
    try {
      const response = await fetch(url, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      const text = await response.text();
      if (!RETRYABLE_STATUSES.includes(response.status) || attempt === attempts) {
        return { status: response.status, ok: response.ok, text };
      }
    } catch (error) {
      if (attempt === attempts || signal?.aborted) throw new Error(`${init.method ?? 'GET'} ${url}: ${error.message}`);
    }
    await sleep(Math.min(5 * attempt, 30) * 1000, undefined, { signal });
  }
}
