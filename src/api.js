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
 * Shared GET + JSON handling for authenticated API calls.
 * `label` only shapes the error message, e.g. "Manifest request failed: 500".
 */
async function getJson(url, token, fetchImpl, label) {
  const res = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });

  if (res.status === 401) {
    const body = await res.json().catch(() => null);

    throw new UnauthorizedError(typeof body?.reason === 'string' ? body.reason : 'invalid_token');
  }

  if (!res.ok) {
    throw new Error(`${label} request failed: ${res.status}`);
  }

  return res.json();
}

/**
 * fetchImpl is injectable so this can be unit-tested without a real
 * network call — mirrors the exec-injection pattern in migrate.js.
 */
export async function fetchManifest(apiBase, token, fetchImpl = fetch) {
  return getJson(`${apiBase}/manifest`, token, fetchImpl, 'Manifest');
}

/**
 * Fetches the project's shared tool configs. The API uses snake_case
 * (`known_hashes`); the rest of the CLI uses camelCase, so map it here.
 *
 * @returns {Promise<import('./configs-plan.js').RemoteConfig[]>}
 */
export async function fetchConfigs(apiBase, token, fetchImpl = fetch) {
  const body = await getJson(`${apiBase}/configs`, token, fetchImpl, 'Configs');

  if (!Array.isArray(body?.configs)) {
    throw new Error('Configs response is malformed.');
  }

  return body.configs.map((config) => {
    if (!isValidConfigEntry(config)) {
      throw new Error('Configs response is malformed.');
    }

    return {
      tool: config.tool,
      path: config.path,
      revision: config.revision,
      hash: config.hash,
      knownHashes: config.known_hashes ?? [],
      content: config.content,
    };
  });
}

// Everything printed or written later comes from here, so insist on plain strings and numbers.
function isValidConfigEntry(config) {
  return (
    config !== null &&
    typeof config === 'object' &&
    typeof config.tool === 'string' &&
    typeof config.path === 'string' &&
    typeof config.hash === 'string' &&
    typeof config.content === 'string' &&
    Number.isInteger(config.revision) &&
    (config.known_hashes === undefined ||
      (Array.isArray(config.known_hashes) &&
        config.known_hashes.every((hash) => typeof hash === 'string')))
  );
}
