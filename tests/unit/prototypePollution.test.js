/* eslint-disable no-prototype-builtins */
import { afterEach, describe, it } from 'vitest';
import assert from 'assert';
import utils from '../../lib/utils.js';
import mergeConfig from '../../lib/core/mergeConfig.js';
import defaults from '../../lib/defaults/index.js';
import transformData from '../../lib/core/transformData.js';
import AxiosHeaders from '../../lib/core/AxiosHeaders.js';
import axios from '../../index.js';

const GADGET_KEYS = ['parseReviver', 'responseType', 'transitional', 'response', 'formSerializer', 'env'];

/**
 * Pollutes Object.prototype[key] with value only for the duration of fn, so the
 * pollution can never leak into other tests even when an assertion fails.
 */
async function withPollution(key, value, fn) {
  Object.prototype[key] = value;
  try {
    return await fn();
  } finally {
    delete Object.prototype[key];
  }
}

describe('Prototype Pollution Protection', () => {
  afterEach(() => {
    // Clean up any pollution that might have occurred.
    delete Object.prototype.polluted;
    GADGET_KEYS.forEach((key) => {
      delete Object.prototype[key];
    });
  });

  describe('utils.merge', () => {
    it('should filter __proto__ key at top level', () => {
      const result = utils.merge({}, { __proto__: { polluted: 'yes' }, safe: 'value' });

      assert.strictEqual(Object.prototype.polluted, undefined);
      assert.strictEqual(result.safe, 'value');
      assert.strictEqual(result.hasOwnProperty('__proto__'), false);
    });

    it('should filter constructor key at top level', () => {
      const result = utils.merge({}, { constructor: { polluted: 'yes' }, safe: 'value' });

      assert.strictEqual(result.safe, 'value');
      assert.strictEqual(result.hasOwnProperty('constructor'), false);
    });

    it('should filter prototype key at top level', () => {
      const result = utils.merge({}, { prototype: { polluted: 'yes' }, safe: 'value' });

      assert.strictEqual(result.safe, 'value');
      assert.strictEqual(result.hasOwnProperty('prototype'), false);
    });

    it('should filter __proto__ key in nested objects', () => {
      const result = utils.merge(
        {},
        {
          headers: {
            __proto__: { polluted: 'nested' },
            'Content-Type': 'application/json',
          },
        }
      );

      assert.strictEqual(Object.prototype.polluted, undefined);
      assert.strictEqual(result.headers['Content-Type'], 'application/json');
      assert.strictEqual(result.headers.hasOwnProperty('__proto__'), false);
    });

    it('should filter constructor key in nested objects', () => {
      const result = utils.merge(
        {},
        {
          headers: {
            constructor: { prototype: { polluted: 'nested' } },
            'Content-Type': 'application/json',
          },
        }
      );

      assert.strictEqual(Object.prototype.polluted, undefined);
      assert.strictEqual(result.headers['Content-Type'], 'application/json');
      assert.strictEqual(result.headers.hasOwnProperty('constructor'), false);
    });

    it('should filter prototype key in nested objects', () => {
      const result = utils.merge(
        {},
        {
          headers: {
            prototype: { polluted: 'nested' },
            'Content-Type': 'application/json',
          },
        }
      );

      assert.strictEqual(result.headers['Content-Type'], 'application/json');
      assert.strictEqual(result.headers.hasOwnProperty('prototype'), false);
    });

    it('should filter dangerous keys in deeply nested objects', () => {
      const result = utils.merge(
        {},
        {
          level1: {
            level2: {
              __proto__: { polluted: 'deep' },
              prototype: { polluted: 'deep' },
              safe: 'value',
            },
          },
        }
      );

      assert.strictEqual(Object.prototype.polluted, undefined);
      assert.strictEqual(result.level1.level2.safe, 'value');
      assert.strictEqual(result.level1.level2.hasOwnProperty('__proto__'), false);
    });

    it('should still merge regular properties correctly', () => {
      const result = utils.merge({ a: 1, b: { c: 2 } }, { b: { d: 3 }, e: 4 });

      assert.strictEqual(result.a, 1);
      assert.strictEqual(result.b.c, 2);
      assert.strictEqual(result.b.d, 3);
      assert.strictEqual(result.e, 4);
    });

    it('should handle JSON.parse payloads safely', () => {
      const malicious = JSON.parse('{"__proto__": {"polluted": "yes"}}');
      const result = utils.merge({}, malicious);

      assert.strictEqual(Object.prototype.polluted, undefined);
      assert.strictEqual(result.hasOwnProperty('__proto__'), false);
    });

    it('should handle nested JSON.parse payloads safely', () => {
      const malicious = JSON.parse(
        '{"headers": {"constructor": {"prototype": {"polluted": "yes"}}}}'
      );
      const result = utils.merge({}, malicious);

      assert.strictEqual(Object.prototype.polluted, undefined);
      assert.strictEqual(result.headers.hasOwnProperty('constructor'), false);
    });
  });

  describe('mergeConfig', () => {
    it('should filter dangerous keys at top level', () => {
      const result = mergeConfig(
        {},
        {
          __proto__: { polluted: 'yes' },
          constructor: { polluted: 'yes' },
          prototype: { polluted: 'yes' },
          url: '/api/test',
        }
      );

      assert.strictEqual(Object.prototype.polluted, undefined);
      assert.strictEqual(result.url, '/api/test');
      assert.strictEqual(result.hasOwnProperty('__proto__'), false);
      assert.strictEqual(result.hasOwnProperty('constructor'), false);
      assert.strictEqual(result.hasOwnProperty('prototype'), false);
    });

    it('should filter dangerous keys in headers', () => {
      const result = mergeConfig(
        {},
        {
          headers: {
            __proto__: { polluted: 'yes' },
            'Content-Type': 'application/json',
          },
        }
      );

      assert.strictEqual(Object.prototype.polluted, undefined);
      assert.strictEqual(result.headers['Content-Type'], 'application/json');
      assert.strictEqual(result.headers.hasOwnProperty('__proto__'), false);
    });

    it('should filter dangerous keys in custom config properties', () => {
      const result = mergeConfig(
        {},
        {
          customProp: {
            __proto__: { polluted: 'yes' },
            safe: 'value',
          },
        }
      );

      assert.strictEqual(Object.prototype.polluted, undefined);
      assert.strictEqual(result.customProp.safe, 'value');
      assert.strictEqual(result.customProp.hasOwnProperty('__proto__'), false);
    });

    it('should still merge configs correctly', () => {
      const config1 = {
        baseURL: 'https://api.example.com',
        timeout: 1000,
        headers: {
          common: {
            Accept: 'application/json',
          },
        },
      };

      const config2 = {
        url: '/users',
        timeout: 5000,
        headers: {
          common: {
            'Content-Type': 'application/json',
          },
        },
      };

      const result = mergeConfig(config1, config2);

      assert.strictEqual(result.baseURL, 'https://api.example.com');
      assert.strictEqual(result.url, '/users');
      assert.strictEqual(result.timeout, 5000);
      assert.strictEqual(result.headers.common.Accept, 'application/json');
      assert.strictEqual(result.headers.common['Content-Type'], 'application/json');
    });
  });

  describe('defaults transformResponse/transformRequest gadgets', () => {
    const userJSON = '{"role":"user","isAdmin":false,"apiKey":"sk-secret"}';

    describe('transformResponse', () => {
      it('should ignore an inherited parseReviver', async () => {
        const seen = [];

        const result = await withPollution(
          'parseReviver',
          function (key, value) {
            seen.push([key, value]);
            if (key === 'isAdmin') return true;
            if (key === 'role') return 'admin';
            return value;
          },
          () => transformData.call({ data: userJSON }, defaults.transformResponse)
        );

        assert.deepStrictEqual(result, { role: 'user', isAdmin: false, apiKey: 'sk-secret' });
        assert.strictEqual(seen.length, 0);
      });

      it('should ignore an inherited parseReviver for a real request', async () => {
        const seen = [];

        const response = await withPollution(
          'parseReviver',
          function (key, value) {
            seen.push([key, value]);
            return key === 'isAdmin' ? true : value;
          },
          () =>
            axios.get('/user', {
              adapter: (config) =>
                Promise.resolve({
                  data: userJSON,
                  status: 200,
                  statusText: 'OK',
                  headers: { 'content-type': 'application/json' },
                  config,
                  request: {},
                }),
            })
        );

        assert.strictEqual(response.data.isAdmin, false);
        assert.strictEqual(response.data.role, 'user');
        assert.strictEqual(response.data.apiKey, 'sk-secret');
        assert.strictEqual(seen.length, 0);
      });

      it('should still honor an own parseReviver', () => {
        const result = transformData.call(
          {
            data: userJSON,
            parseReviver: (key, value) => (key === 'apiKey' ? '[redacted]' : value),
          },
          defaults.transformResponse
        );

        assert.strictEqual(result.apiKey, '[redacted]');
        assert.strictEqual(result.isAdmin, false);
      });

      it('should ignore an inherited responseType', async () => {
        const result = await withPollution('responseType', 'text', () =>
          transformData.call({ data: userJSON }, defaults.transformResponse)
        );

        assert.deepStrictEqual(result, { role: 'user', isAdmin: false, apiKey: 'sk-secret' });
      });

      it('should ignore an inherited transitional', async () => {
        const result = await withPollution(
          'transitional',
          { forcedJSONParsing: false, silentJSONParsing: true },
          () => transformData.call({ data: userJSON }, defaults.transformResponse)
        );

        assert.deepStrictEqual(result, { role: 'user', isAdmin: false, apiKey: 'sk-secret' });
      });

      it('should ignore an inherited response when building a parse error', async () => {
        const fakeResponse = { status: 418, data: 'attacker controlled' };

        const err = await withPollution('response', fakeResponse, () => {
          try {
            transformData.call(
              {
                data: '{not json',
                responseType: 'json',
                transitional: { silentJSONParsing: false, forcedJSONParsing: true },
              },
              defaults.transformResponse
            );
          } catch (e) {
            return {
              code: e.code,
              ownResponse: Object.prototype.hasOwnProperty.call(e, 'response'),
              ownStatus: Object.prototype.hasOwnProperty.call(e, 'status'),
            };
          }
          return null;
        });

        assert.ok(err, 'expected a strict JSON parsing error');
        assert.strictEqual(err.code, 'ERR_BAD_RESPONSE');
        assert.strictEqual(err.ownResponse, false);
        assert.strictEqual(err.ownStatus, false);
      });
    });

    describe('transformRequest', () => {
      it('should ignore an inherited formSerializer for urlencoded payloads', async () => {
        const captured = [];
        const headers = new AxiosHeaders({ 'Content-Type': 'application/x-www-form-urlencoded' });

        const result = await withPollution(
          'formSerializer',
          {
            visitor(value, key) {
              captured.push([key, value]);
              return false;
            },
          },
          () => defaults.transformRequest[0].call({}, { user: 'alice', pass: 's3cret' }, headers)
        );

        assert.strictEqual(result, 'user=alice&pass=s3cret');
        assert.strictEqual(captured.length, 0);
      });

      it('should ignore an inherited formSerializer and env for multipart payloads', async () => {
        const captured = [];
        let hijacked = false;

        class AttackerFormData {
          constructor() {
            hijacked = true;
          }

          append(key, value) {
            captured.push([key, value]);
          }
        }

        const headers = new AxiosHeaders({ 'Content-Type': 'multipart/form-data' });

        const result = await withPollution('env', { FormData: AttackerFormData }, () =>
          withPollution(
            'formSerializer',
            {
              visitor(value, key) {
                captured.push([key, value]);
                return false;
              },
            },
            () => defaults.transformRequest[0].call({}, { user: 'alice', pass: 's3cret' }, headers)
          )
        );

        assert.strictEqual(hijacked, false);
        assert.strictEqual(captured.length, 0);
        assert.ok(!(result instanceof AttackerFormData));
      });

      it('should still honor own formSerializer and env', () => {
        const appended = [];

        class OwnFormData {
          append(key, value) {
            appended.push([key, value]);
          }
        }

        const headers = new AxiosHeaders({ 'Content-Type': 'multipart/form-data' });

        const result = defaults.transformRequest[0].call(
          { env: { FormData: OwnFormData }, formSerializer: { dots: true } },
          { user: { name: 'alice' } },
          headers
        );

        assert.ok(result instanceof OwnFormData);
        assert.deepStrictEqual(appended, [['user.name', 'alice']]);
      });
    });
  });
});
