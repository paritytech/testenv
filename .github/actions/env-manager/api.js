// A client of env-manager's API (paritytech/testenv-manager).
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

export function envManager(baseUrl, apiKey) {
  const api = `${baseUrl.replace(/\/+$/, '')}/api/v1`;
  // The instance is owned by the calling workflow run.
  const owner = `github:${process.env.GITHUB_REPOSITORY ?? 'local'}/${process.env.GITHUB_WORKFLOW ?? ''}#${process.env.GITHUB_RUN_ID ?? '0'}`;

  // Retries a request that fails, times out or gets one of these answers; returns the last answer.
  // `signal` aborts the request and its retries.
  const retryableStatuses = [429, 500, 502, 503, 504];
  async function call(method, path, { body, headers = {}, attempts = 3, signal } = {}) {
    const timeout = () => (signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000));
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await fetch(api + path, {
          method,
          headers: { 'X-API-Key': apiKey, 'X-EM-Owner': owner, 'Content-Type': 'application/json', ...headers },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: timeout(),
        });
        const text = await response.text();
        const retryable = retryableStatuses.includes(response.status);
        if (!retryable || attempt === attempts) {
          return { status: response.status, ok: response.ok, text };
        }
      } catch (error) {
        if (attempt === attempts || signal?.aborted) throw new Error(`${method} ${api}${path}: ${error.message}`);
      }
      await sleep(Math.min(5 * attempt, 30) * 1000, undefined, { signal });
    }
  }

  async function getJson(path, options) {
    const response = await call('GET', path, options);
    if (!response.ok) throw new Error(`GET ${api}${path} returned ${response.status}: ${response.text}`);
    return JSON.parse(response.text);
  }

  return {
    instanceUrl: (id) => `${api}/instance/${id}`,
    uiUrl: (id) => `${baseUrl.replace(/\/+$/, '')}/#instances/${id}`,

    // The Idempotency-Key makes a retried POST return the instance an earlier attempt created.
    async spawn(environment, request) {
      const response = await call('POST', `/instance/${environment}`, {
        body: request,
        headers: { 'Idempotency-Key': randomUUID() },
      });
      if (!response.ok) {
        throw new Error(`env-manager rejected the spawn of ${environment} (${response.status}): ${response.text}`);
      }
      return JSON.parse(response.text).instance_id;
    },

    get: (id, options) => getJson(`/instance/${id}`, options),

    fetchEvents: (id, options) => getJson(`/instance/${id}/events`, options),

    // One attempt, so a log that can't be read doesn't delay the delete; the caller prints the answer.
    fetchLog: (id, component, query, options) => call('GET', `/instance/${id}/logs/${component}${query}`, { ...options, attempts: 1 }),

    async delete(id) {
      const response = await call('DELETE', `/instance/${id}`, { body: { retention_mode: 'delete' } });
      if (response.ok) return `deleted ${id}`;
      if (response.status === 404) return `${id} is already deleted`;
      if (response.status === 409) return `${id} is already being deleted`;
      throw new Error(`can't delete ${id} (${response.status}): ${response.text}`);
    },
  };
}
