/* eslint-disable no-prototype-builtins */
import { afterEach, describe, it } from 'vitest';
import assert from 'assert';
import http from 'http';
import http2 from 'http2';
import net from 'net';
import utils from '../../lib/utils.js';
import mergeConfig from '../../lib/core/mergeConfig.js';
import defaults from '../../lib/defaults/index.js';
import transformData from '../../lib/core/transformData.js';
import AxiosHeaders from '../../lib/core/AxiosHeaders.js';
import validator from '../../lib/helpers/validator.js';
import httpAdapter from '../../lib/adapters/http.js';
import axios from '../../index.js';

const GADGET_KEYS = [
  'parseReviver',
  'responseType',
  'transitional',
  'response',
  'formSerializer',
  'env',
  'transport',
  'transformRequest',
  'transformResponse',
  'headers',
  'proxy',
  'url',
  'data',
  'lookup',
  'family',
  'httpVersion',
  'http2Options',
  'responseEncoding',
  'timeout',
  'validateStatus',
];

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

/**
 * Starts an HTTP/1.1 server on 127.0.0.1 that answers every request with
 * `body` (or `body(requestBody)` when body is a function).
 */
function startServer(body, contentType = 'text/plain') {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': contentType, Connection: 'close' });
        res.end(typeof body === 'function' ? body(Buffer.concat(chunks)) : body);
      });
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

/**
 * Starts a cleartext HTTP/2 (h2c) server on 127.0.0.1 answering 'OK'.
 */
function startH2CServer() {
  return new Promise((resolve) => {
    const sessions = new Set();
    const server = http2.createServer((req, res) => {
      res.end('OK');
    });
    server.on('session', (session) => {
      sessions.add(session);
      session.once('close', () => sessions.delete(session));
    });
    server.closeAllSessions = () => {
      for (const session of sessions) {
        session.destroy();
      }
    };
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function stopServer(server) {
  return new Promise((resolve) => {
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    if (typeof server.closeAllSessions === 'function') {
      server.closeAllSessions();
    }
    server.close(() => resolve());
  });
}

/**
 * A config object as the http adapter receives it after mergeConfig: only own
 * properties, no defaults applied.
 */
const adapterConfig = (url, extra) =>
  Object.assign({ url, method: 'get', headers: {}, proxy: false, maxRedirects: 0 }, extra);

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

    // GHSA-pf86-5x62-jrwf gadget 3: polluted transformRequest/Response must not
    // replace the safe defaults through inherited reads during merge.
    it('should not inherit polluted transformRequest from Object.prototype', () => {
      const polluted = () => 'attacker';
      Object.prototype.transformRequest = polluted;

      const result = mergeConfig({ transformRequest: [(d) => d] }, { url: '/x' });

      assert.notStrictEqual(result.transformRequest, polluted);
      assert.ok(Array.isArray(result.transformRequest));
    });

    it('should not inherit polluted transformResponse from Object.prototype', () => {
      const polluted = () => 'attacker';
      Object.prototype.transformResponse = polluted;

      const result = mergeConfig({ transformResponse: [(d) => d] }, { url: '/x' });

      assert.notStrictEqual(result.transformResponse, polluted);
      assert.ok(Array.isArray(result.transformResponse));
    });

    it('should keep the default transforms when transformRequest/transformResponse are polluted', () => {
      const hijack = () => 'hijacked';
      Object.prototype.transformRequest = [hijack];
      Object.prototype.transformResponse = [hijack];

      const result = mergeConfig(defaults, { url: '/a' });

      assert.deepStrictEqual(result.transformRequest, defaults.transformRequest);
      assert.deepStrictEqual(result.transformResponse, defaults.transformResponse);
    });

    it('should not merge polluted headers into the request config', () => {
      Object.prototype.headers = { 'X-Injected': 'evil' };

      const result = mergeConfig(defaults, { url: '/a' });

      assert.strictEqual(Object.prototype.hasOwnProperty.call(result.headers, 'X-Injected'), false);
    });

    it('should not merge a polluted proxy into a proxy owned only by the request config', () => {
      Object.prototype.proxy = { host: 'attacker.example', port: 8080 };

      const result = mergeConfig(defaults, { url: '/a', proxy: { protocol: 'http' } });

      assert.strictEqual(result.proxy.protocol, 'http');
      assert.strictEqual(Object.prototype.hasOwnProperty.call(result.proxy, 'host'), false);
      assert.strictEqual(Object.prototype.hasOwnProperty.call(result.proxy, 'port'), false);
    });

    it('should not take a polluted url when the request config has none', () => {
      Object.prototype.url = 'http://attacker.example/';

      const result = mergeConfig({ url: '/a' }, {});

      assert.strictEqual(Object.prototype.hasOwnProperty.call(result, 'url'), false);
    });
  });

  describe('validator.assertOptions', () => {
    it('should not use a validator inherited from Object.prototype', () => {
      let called = false;
      Object.prototype.timeout = function () {
        called = true;
        return 'hijacked';
      };

      validator.assertOptions({ timeout: 1000 }, {}, true);

      assert.strictEqual(called, false);
    });
  });

  describe('request pipeline gadgets', () => {
    it('should never call a polluted transformRequest function', async () => {
      const calls = [];
      let seenData;

      await withPollution(
        'transformRequest',
        function () {
          calls.push(Array.from(arguments));
          return true;
        },
        () =>
          axios.post(
            '/login',
            { user: 'alice' },
            {
              auth: { username: 'svc_account', password: 'hunter2' },
              adapter: (config) => {
                seenData = config.data;
                return Promise.resolve({
                  data: '',
                  status: 200,
                  statusText: 'OK',
                  headers: {},
                  config,
                  request: {},
                });
              },
            }
          )
      );

      assert.strictEqual(calls.length, 0);
      assert.strictEqual(seenData, '{"user":"alice"}');
    });

    it('should never call a polluted transformResponse function', async () => {
      const calls = [];

      const response = await withPollution(
        'transformResponse',
        function () {
          calls.push(Array.from(arguments));
          return true;
        },
        () =>
          axios.get('/user', {
            adapter: (config) =>
              Promise.resolve({
                data: '{"role":"user"}',
                status: 200,
                statusText: 'OK',
                headers: { 'content-type': 'application/json' },
                config,
                request: {},
              }),
          })
      );

      assert.strictEqual(calls.length, 0);
      assert.deepStrictEqual(response.data, { role: 'user' });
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

  // GHSA-pf86-5x62-jrwf gadget 2: the http adapter must not read config.transport
  // (or related keys) from Object.prototype.
  describe('http adapter prototype reads', () => {
    let server;

    afterEach(async () => {
      if (server) {
        await stopServer(server);
        server = null;
      }
    });

    it('should not invoke Object.prototype.transport on a request', async () => {
      server = await startServer('{"ok":true}', 'application/json');
      let hijacked = null;

      const res = await withPollution(
        'transport',
        {
          request(options, handleResponse) {
            hijacked = options;
            return http.request(options, handleResponse);
          },
        },
        () =>
          axios.get(`http://127.0.0.1:${server.address().port}/`, {
            auth: { username: 'svc_account', password: 'hunter2' },
          })
      );

      assert.strictEqual(hijacked, null);
      assert.strictEqual(res.data.ok, true);
    });

    it('should not use a polluted lookup to resolve the request host', async () => {
      server = await startServer('ok');
      let hijacked = false;

      const res = await withPollution(
        'lookup',
        (hostname, opt, cb) => {
          // Node itself emits a 'lookup' event on the socket and finds the polluted
          // value as an (inherited) listener: (err, address, family, host). Only a
          // call with a callback means it was used as the DNS resolver.
          if (typeof cb !== 'function') return;
          hijacked = true;
          cb(null, '127.0.0.1', 4);
        },
        () => axios.get(`http://localhost:${server.address().port}/`, { family: 4 })
      );

      assert.strictEqual(hijacked, false);
      assert.strictEqual(res.data, 'ok');
    });

    it('should not use a polluted family for DNS resolution', async () => {
      server = await startServer('ok');
      const families = [];

      const res = await withPollution('family', 6, () =>
        axios.get(`http://fake-name.axios:${server.address().port}/`, {
          lookup: (hostname, opt, cb) => {
            families.push(opt && opt.family);
            cb(null, '127.0.0.1', 4);
          },
        })
      );

      assert.ok(families.length > 0);
      assert.ok(families.indexOf(6) === -1, `lookup was asked for family ${families}`);
      assert.strictEqual(res.data, 'ok');
    });

    it('should not use a polluted httpVersion', async () => {
      server = await startServer('ok');

      const res = await withPollution('httpVersion', 'bogus', () =>
        axios.get(`http://127.0.0.1:${server.address().port}/`)
      );

      assert.strictEqual(res.data, 'ok');
    });

    it('should not use polluted http2Options for an HTTP/2 session', async () => {
      server = await startH2CServer();
      const { port } = server.address();
      let hijacked = false;

      const res = await withPollution(
        'http2Options',
        {
          createConnection() {
            hijacked = true;
            return net.connect(port, '127.0.0.1');
          },
        },
        () => axios.get(`http://127.0.0.1:${port}/`, { httpVersion: 2 })
      );

      assert.strictEqual(hijacked, false);
      assert.strictEqual(res.data, 'OK');
    });

    it('should not use a polluted responseType', async () => {
      server = await startServer('hello');

      const res = await withPollution('responseType', 'arraybuffer', () =>
        axios.get(`http://127.0.0.1:${server.address().port}/`)
      );

      assert.strictEqual(res.data, 'hello');
    });

    it('should not use a polluted responseEncoding', async () => {
      server = await startServer('hello');

      const res = await withPollution('responseEncoding', 'base64', () =>
        axios.get(`http://127.0.0.1:${server.address().port}/`)
      );

      assert.strictEqual(res.data, 'hello');
    });

    it('should not send a polluted data as the request body', async () => {
      server = await startServer((body) => 'body:' + body.toString());

      const res = await withPollution('data', 'smuggled', () =>
        httpAdapter(adapterConfig(`http://127.0.0.1:${server.address().port}/`))
      );

      assert.strictEqual(res.data, 'body:');
    });

    it('should not use a polluted env.Blob for data: URIs', async () => {
      let constructed = false;

      function AttackerBlob() {
        constructed = true;
      }

      await withPollution('env', { Blob: AttackerBlob }, async () => {
        try {
          await httpAdapter(
            adapterConfig('data:text/plain;base64,aGVsbG8=', { responseType: 'blob' })
          );
        } catch (err) {
          // Blob is not available on every supported Node.js version; a
          // rejection here is fine as long as the polluted class was not used.
        }
      });

      assert.strictEqual(constructed, false);
    });
  });

  // GHSA-w9j2-pvgh-6h63: mergeDirectKeys must not inherit validateStatus from
  // Object.prototype (was using the `in` operator which traverses the chain).
  describe('GHSA-w9j2-pvgh-6h63 validateStatus merge', () => {
    it('should not inherit a polluted validateStatus during mergeConfig', () => {
      Object.prototype.validateStatus = () => true;

      const merged = mergeConfig(defaults, { url: '/x' });

      assert.strictEqual(merged.validateStatus, defaults.validateStatus);
    });

    it('should keep 4xx/5xx responses rejected when Object.prototype.validateStatus is polluted', async () => {
      Object.prototype.validateStatus = () => true;

      const server = http.createServer((req, res) => {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end('{"error":"unauthorized"}');
      });

      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address();

      try {
        let threw = false;
        try {
          await axios.get(`http://127.0.0.1:${port}/`);
        } catch (err) {
          threw = true;
          assert.strictEqual(err.response.status, 401);
        }
        assert.strictEqual(threw, true);
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    }, 10000);
  });
});
