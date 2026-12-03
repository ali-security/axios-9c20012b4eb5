import { describe, it } from 'vitest';
import assert from 'assert';
import axios from '../../../index.js';

describe('HTTP data URL protocol handling', function () {
  ['DATA:', 'DaTa:'].forEach(function (scheme) {
    [0, 4, 16].forEach(function (maxContentLength) {
      it(
        'retains the unsupported ' + scheme + ' error with limit ' + maxContentLength,
        async function () {
          await assert.rejects(
            axios.get(scheme + 'text/plain,payload', {
              adapter: 'http',
              maxContentLength,
              responseType: 'text',
            }),
            function (error) {
              return (
                error.code === 'ERR_BAD_REQUEST' &&
                error.message === 'Unsupported protocol ' + scheme.slice(0, -1)
              );
            }
          );
        }
      );
    });
  });
});
