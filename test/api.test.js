import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { fetchManifest, UnauthorizedError } from '../src/api.js';

function fakeFetch({ status = 200, body = {}, badJson = false } = {}) {
  const calls = [];

  const impl = async (url, options) => {
    calls.push({ url, options });

    return {
      status,
      ok: status >= 200 && status < 300,
      json: async () => {
        if (badJson) throw new SyntaxError('Unexpected token <');
        return body;
      },
    };
  };

  impl.calls = calls;
  return impl;
}

const API = 'https://hookify.example/api/v1';

describe('fetchManifest', () => {
  test('requests the manifest with the token and returns it', async () => {
    const fetchImpl = fakeFetch({ body: { schema_version: 1 } });

    const manifest = await fetchManifest(API, 'hk_test', fetchImpl);

    assert.deepEqual(manifest, { schema_version: 1 });
    assert.equal(fetchImpl.calls[0].url, `${API}/manifest`);
    assert.equal(fetchImpl.calls[0].options.headers.Authorization, 'Bearer hk_test');
  });

  for (const reason of ['project_deleted', 'token_revoked', 'invalid_token']) {
    test(`a 401 carries the reason "${reason}"`, async () => {
      const fetchImpl = fakeFetch({ status: 401, body: { message: 'Unauthenticated.', reason } });

      await assert.rejects(fetchManifest(API, 'hk_test', fetchImpl), (error) => {
        assert.ok(error instanceof UnauthorizedError);
        assert.equal(error.reason, reason);
        return true;
      });
    });
  }

  test('a 401 from an older server, without a reason, counts as an unrecognized token', async () => {
    const fetchImpl = fakeFetch({ status: 401, body: { message: 'Unauthenticated.' } });

    await assert.rejects(fetchManifest(API, 'hk_test', fetchImpl), (error) => {
      assert.ok(error instanceof UnauthorizedError);
      assert.equal(error.reason, 'invalid_token');
      return true;
    });
  });

  test('a 401 that is not JSON still raises UnauthorizedError', async () => {
    const fetchImpl = fakeFetch({ status: 401, badJson: true });

    await assert.rejects(fetchManifest(API, 'hk_test', fetchImpl), (error) => {
      assert.ok(error instanceof UnauthorizedError);
      assert.equal(error.reason, 'invalid_token');
      return true;
    });
  });

  test('a reason that is not a string is ignored', async () => {
    const fetchImpl = fakeFetch({ status: 401, body: { reason: { nested: true } } });

    await assert.rejects(fetchManifest(API, 'hk_test', fetchImpl), (error) => {
      assert.equal(error.reason, 'invalid_token');
      return true;
    });
  });

  test('other failures are plain errors, not UnauthorizedError', async () => {
    const fetchImpl = fakeFetch({ status: 500 });

    await assert.rejects(fetchManifest(API, 'hk_test', fetchImpl), (error) => {
      assert.ok(!(error instanceof UnauthorizedError));
      assert.match(error.message, /500/);
      return true;
    });
  });
});