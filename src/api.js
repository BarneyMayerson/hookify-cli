/**
 * Thrown specifically on HTTP 401: the server did not accept the project
 * token. Distinct from a generic network or server error, which falls back to
 * the cache.
 *
 * `reason` says why, as reported by the server:
 *  - 'project_deleted': the project no longer exists, so its hooks should go;
 *  - 'token_revoked':   the token was replaced by a newer one;
 *  - 'invalid_token':   the token is unknown to this server. Also the value
 *                       for an older server that sends no reason at all.
 * Anything unexpected is treated as 'invalid_token'.
 */
export class UnauthorizedError extends Error {
  constructor(reason = 'invalid_token') {
    super('Unauthorized');
    this.name = 'UnauthorizedError';
    this.reason = reason;
  }
}

/**
 * fetchImpl is injectable so this can be unit-tested without a real
 * network call — mirrors the exec-injection pattern in migrate.js.
 */
export async function fetchManifest(apiBase, token, fetchImpl = fetch) {
  const res = await fetchImpl(`${apiBase}/manifest`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });

  if (res.status === 401) {
    const body = await res.json().catch(() => null);

    throw new UnauthorizedError(typeof body?.reason === 'string' ? body.reason : 'invalid_token');
  }

  if (!res.ok) {
    throw new Error(`Manifest request failed: ${res.status}`);
  }

  return res.json();
}