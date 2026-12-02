import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fetchConfigs, UnauthorizedError } from '../src/api.js';

const response = (status, body) => ({
  status,
  ok: status >= 200 && status < 300,
  json: async () => body,
});

describe('fetchConfigs', () => {
  it('requests /configs with the bearer token', async () => {
    let seen;
    const fetchImpl = async (url, init) => {
      seen = { url, init };
      return response(200, { configs: [] });
    };

    await fetchConfigs('https://api.test/v1', 'secret', fetchImpl);

    assert.equal(seen.url, 'https://api.test/v1/configs');
    assert.equal(seen.init.headers.Authorization, 'Bearer secret');
  });

  it('maps known_hashes to knownHashes', async () => {
    const fetchImpl = async () =>
      response(200, {
        configs: [
          {
            tool: 'pint',
            path: 'pint.json',
            revision: 2,
            hash: 'h2',
            known_hashes: ['h1'],
            content: '{}',
          },
        ],
      });

    const configs = await fetchConfigs('https://api.test/v1', 't', fetchImpl);

    assert.deepEqual(configs, [
      { tool: 'pint', path: 'pint.json', revision: 2, hash: 'h2', knownHashes: ['h1'], content: '{}' },
    ]);
  });

  it('throws UnauthorizedError with the server reason on 401', async () => {
    const fetchImpl = async () => response(401, { reason: 'token_revoked' });

    await assert.rejects(
      fetchConfigs('https://api.test/v1', 't', fetchImpl),
      (error) => error instanceof UnauthorizedError && error.reason === 'token_revoked',
    );
  });

  it('throws a labelled error on other HTTP failures', async () => {
    const fetchImpl = async () => response(500, {});

    await assert.rejects(fetchConfigs('https://api.test/v1', 't', fetchImpl), {
      message: 'Configs request failed: 500',
    });
  });

  it('rejects an entry with the wrong types', async () => {
    const entry = { tool: 'pint', path: 'pint.json', revision: 1, hash: 'h', content: '{}' };

    for (const broken of [
      { ...entry, tool: 5 },
      { ...entry, path: null },
      { ...entry, revision: '1' },
      { ...entry, content: undefined },
      { ...entry, known_hashes: 'h1' },
      { ...entry, known_hashes: [1] },
      null,
    ]) {
      const fetchImpl = async () => response(200, { configs: [broken] });

      await assert.rejects(fetchConfigs('https://api.test/v1', 't', fetchImpl), {
        message: 'Configs response is malformed.',
      });
    }
  });

  it('accepts an entry without known_hashes', async () => {
    const fetchImpl = async () =>
      response(200, {
        configs: [{ tool: 'pint', path: 'pint.json', revision: 1, hash: 'h', content: '{}' }],
      });

    const [config] = await fetchConfigs('https://api.test/v1', 't', fetchImpl);

    assert.deepEqual(config.knownHashes, []);
  });

  it('rejects a malformed body', async () => {
    const fetchImpl = async () => response(200, { nope: true });

    await assert.rejects(fetchConfigs('https://api.test/v1', 't', fetchImpl), {
      message: 'Configs response is malformed.',
    });
  });
});
