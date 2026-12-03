import { describe, it } from 'vitest';
import assert from 'assert';
import axios from '../../../index.js';
import estimateDataURLDecodedBytes from '../../../lib/helpers/estimateDataURLDecodedBytes.js';

describe('runtime option consistency', function () {
  ['data:', 'DATA:', 'DaTa:', ' \tDATA:', 'd\na\rt\ta:'].forEach(function (scheme) {
    it('checks the size of ' + JSON.stringify(scheme) + ' URLs before fetch', async function () {
      var calls = 0;
      var fetch = function () {
        calls++;
        return Promise.resolve(new Response('unexpected'));
      };
      await assert.rejects(
        axios.get(scheme + 'text/plain,' + 'a'.repeat(64), {
          adapter: 'fetch',
          maxContentLength: 16,
          env: { fetch: fetch },
        }),
        function (error) {
          return error.code === 'ERR_BAD_RESPONSE';
        }
      );
      assert.strictEqual(calls, 0);
    });
  });

  it('estimates case-variant data URL payloads consistently', function () {
    assert.strictEqual(estimateDataURLDecodedBytes('DATA:text/plain;base64,YWJjZA=='), 4);
    assert.strictEqual(estimateDataURLDecodedBytes('DaTa:text/plain,%41%42'), 2);
  });

  it.skipIf(typeof fetch !== 'function')(
    'retains a permitted case-variant data response',
    async function () {
      var response = await axios.get('DATA:text/plain,ok', {
        adapter: 'fetch',
        maxContentLength: 2,
      });
      assert.strictEqual(response.data, 'ok');
    }
  );
});
