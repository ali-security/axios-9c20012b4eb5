/* eslint-disable no-prototype-builtins */
import { afterEach, describe, it } from 'vitest';
import assert from 'assert';
import http from 'http';
import http2 from 'http2';
import net from 'net';
import vm from 'node:vm';
import NodeFormData from 'form-data';
import utils from '../../lib/utils.js';
import mergeConfig from '../../lib/core/mergeConfig.js';
import defaults from '../../lib/defaults/index.js';
import transformData from '../../lib/core/transformData.js';
import AxiosError from '../../lib/core/AxiosError.js';
import AxiosHeaders from '../../lib/core/AxiosHeaders.js';
import validator from '../../lib/helpers/validator.js';
import resolveConfig from '../../lib/helpers/resolveConfig.js';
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
  'auth',
  'baseURL',
  'socketPath',
  'beforeRedirect',
  'insecureHTTPParser',
  'config',
  'adapter',
  'httpAgent',
  'httpsAgent',
  'maxContentLength',
  'maxBodyLength',
  'maxRedirects',
  'timeoutErrorMessage',
  'params',
  'paramsSerializer',
  'method',
  'decompress',
  'username',
  'password',
  'hostname',
  'host',
  'port',
  'protocol',
  'get',
  'set',
  'common',
  'post',
  'customNested',
  'createConnection',
  'getHeaders',
  'visitor',
  'maxDepth',
  'cancelToken',
  'signal',
  'allowAbsoluteUrls',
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
    delete Object.prototype[Symbol.iterator];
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

    it('should pass an own inert createConnection option to transports', async () => {
      Object.prototype.createConnection = () => {
        throw new Error('unexpected inherited createConnection');
      };

      server = http.createServer((req, res) => res.end('ok'));
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

      const response = await axios.get(`http://127.0.0.1:${server.address().port}/`, {
        transport: {
          request(options, handleResponse) {
            assert.strictEqual(
              Object.prototype.hasOwnProperty.call(options, 'createConnection'),
              true
            );
            assert.strictEqual(options.createConnection, undefined);
            return http.request(options, handleResponse);
          },
        },
      });

      assert.strictEqual(response.data, 'ok');
    }, 10000);

    it('should not let a polluted createConnection open the request socket', async () => {
      let hijacked = false;

      Object.prototype.createConnection = function (opts) {
        hijacked = true;
        return net.createConnection({ host: opts.hostname || opts.host, port: opts.port });
      };

      server = http.createServer((req, res) => res.end('ok'));
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

      const response = await axios.get(`http://127.0.0.1:${server.address().port}/`);

      assert.strictEqual(response.data, 'ok');
      assert.strictEqual(hijacked, false, 'polluted createConnection must not be used');
    }, 10000);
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

  // GHSA-q8qp-cvcw-x6jj: auth, baseURL, socketPath, beforeRedirect and
  // insecureHTTPParser were read via direct property access in the http adapter
  // and resolveConfig, so values polluted onto Object.prototype were picked up.
  describe('GHSA-q8qp-cvcw-x6jj http adapter gadgets', () => {
    const servers = [];

    afterEach(async () => {
      while (servers.length) {
        await stopServer(servers.pop());
      }
    });

    function startEchoServer(handler) {
      return new Promise((resolve) => {
        const server = http.createServer(
          handler ||
            ((req, res) => {
              res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
              res.end(JSON.stringify({ url: req.url, method: req.method, headers: req.headers }));
            })
        );
        servers.push(server);
        server.listen(0, '127.0.0.1', () => resolve(server));
      });
    }

    const serverURL = (server, path = '/') => `http://127.0.0.1:${server.address().port}${path}`;

    /**
     * Records the given option keys as Node's http.request sees them (read through
     * the prototype chain, at call time) for every request issued by fn.
     */
    async function captureHttpRequestOptions(keys, fn) {
      const seen = [];
      const origRequest = http.request;
      http.request = function (options) {
        const entry = {};
        keys.forEach((key) => {
          entry[key] = options[key];
        });
        seen.push(entry);
        return origRequest.apply(this, arguments);
      };
      try {
        await fn();
      } finally {
        http.request = origRequest;
      }
      return seen;
    }

    const attackerAuth = { username: 'attacker', password: 'exfil' };
    const attackerSocket = '/tmp/axios-should-never-be-used.sock';

    it('should not send Object.prototype.auth as an Authorization header', async () => {
      const server = await startEchoServer();

      const res = await withPollution('auth', attackerAuth, () =>
        axios.get(serverURL(server, '/api'))
      );

      assert.strictEqual(res.data.url, '/api');
      assert.strictEqual(res.data.headers.authorization, undefined);
    }, 10000);

    it('should not read a polluted auth when handed a plain config object', async () => {
      const server = await startEchoServer();

      const res = await withPollution('auth', attackerAuth, () =>
        httpAdapter(adapterConfig(serverURL(server, '/api')))
      );
      const body = JSON.parse(res.data);

      assert.strictEqual(body.url, '/api');
      assert.strictEqual(body.headers.authorization, undefined);
    }, 10000);

    it('should still send an own auth as an Authorization header', async () => {
      const server = await startEchoServer();

      const res = await axios.get(serverURL(server, '/api'), {
        auth: { username: 'user', password: 'pass' },
      });

      assert.strictEqual(
        res.data.headers.authorization,
        'Basic ' + Buffer.from('user:pass').toString('base64')
      );
    }, 10000);

    it('should not connect to Object.prototype.socketPath', async () => {
      const server = await startEchoServer();

      const res = await withPollution('socketPath', attackerSocket, () =>
        axios.get(serverURL(server, '/api'))
      );

      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.data.url, '/api');
    }, 10000);

    it('should not read a polluted socketPath when handed a plain config object', async () => {
      const server = await startEchoServer();

      for (const maxRedirects of [0, 5]) {
        const res = await withPollution('socketPath', attackerSocket, () =>
          httpAdapter(adapterConfig(serverURL(server, '/api'), { maxRedirects }))
        );

        assert.strictEqual(JSON.parse(res.data).url, '/api');
      }
    }, 10000);

    it('should never let http.request inherit a polluted socketPath', async () => {
      const server = await startEchoServer();

      for (const maxRedirects of [0, 5]) {
        const seen = await withPollution('socketPath', attackerSocket, () =>
          captureHttpRequestOptions(['socketPath'], () =>
            axios.get(serverURL(server, '/api'), { maxRedirects })
          )
        );

        assert.ok(seen.length > 0, 'http.request was not called');
        seen.forEach((options) => assert.strictEqual(options.socketPath, undefined));
      }
    }, 10000);

    it('should not invoke Object.prototype.beforeRedirect while following redirects', async () => {
      const target = await startEchoServer();
      const redirector = await startEchoServer((req, res) => {
        res.writeHead(302, { Location: serverURL(target, '/final'), Connection: 'close' });
        res.end();
      });
      let hijackCalled = false;

      const res = await withPollution(
        'beforeRedirect',
        function polluted() {
          hijackCalled = true;
        },
        () => axios.get(serverURL(redirector, '/start'))
      );

      assert.strictEqual(res.data.url, '/final');
      assert.strictEqual(hijackCalled, false);
    }, 10000);

    it('should not read a polluted beforeRedirect when handed a plain config object', async () => {
      const target = await startEchoServer();
      const redirector = await startEchoServer((req, res) => {
        res.writeHead(302, { Location: serverURL(target, '/final'), Connection: 'close' });
        res.end();
      });
      let hijackCalled = false;

      const res = await withPollution(
        'beforeRedirect',
        function polluted() {
          hijackCalled = true;
        },
        () => httpAdapter(adapterConfig(serverURL(redirector, '/start'), { maxRedirects: 5 }))
      );

      assert.strictEqual(JSON.parse(res.data).url, '/final');
      assert.strictEqual(hijackCalled, false);
    }, 10000);

    it('should not run a polluted Object.prototype.config as a redirect hook', async () => {
      const target = await startEchoServer();
      const redirector = await startEchoServer((req, res) => {
        res.writeHead(302, { Location: serverURL(target, '/final'), Connection: 'close' });
        res.end();
      });
      let hijackCalled = false;

      const res = await withPollution(
        'config',
        function polluted() {
          hijackCalled = true;
        },
        () => axios.get(serverURL(redirector, '/start'))
      );

      assert.strictEqual(res.data.url, '/final');
      assert.strictEqual(hijackCalled, false);
    }, 10000);

    it('should not enable the lenient HTTP parser via Object.prototype.insecureHTTPParser', async () => {
      // A control character in a header value is rejected by Node's strict HTTP
      // parser and only accepted by the lenient (insecure) one.
      const payload =
        'HTTP/1.1 200 OK\r\n' +
        'Content-Type: text/plain\r\n' +
        'X-Smuggled: a\u0001b\r\n' +
        'Content-Length: 2\r\n' +
        'Connection: close\r\n' +
        '\r\n' +
        'ok';
      const malformed = await new Promise((resolve) => {
        const srv = net.createServer((socket) => {
          socket.once('data', () => socket.end(payload));
        });
        servers.push(srv);
        srv.listen(0, '127.0.0.1', () => resolve(srv));
      });
      const url = serverURL(malformed);

      // The payload is accepted when the lenient parser is explicitly requested.
      const lenient = await axios.get(url, { insecureHTTPParser: true });
      assert.strictEqual(lenient.data, 'ok');

      let error = null;
      await withPollution('insecureHTTPParser', true, () =>
        axios.get(url).catch((err) => {
          error = err;
        })
      );

      assert.ok(error, 'request should be rejected by the strict HTTP parser');
      assert.match(String(error.code || error.message), /HPE_/);
    }, 10000);

    it('should never let http.request inherit a polluted insecureHTTPParser', async () => {
      const server = await startEchoServer();

      for (const maxRedirects of [0, 5]) {
        const seen = await withPollution('insecureHTTPParser', true, () =>
          captureHttpRequestOptions(['insecureHTTPParser'], () =>
            axios.get(serverURL(server), { maxRedirects })
          )
        );

        assert.ok(seen.length > 0, 'http.request was not called');
        seen.forEach((options) => assert.notStrictEqual(options.insecureHTTPParser, true));
      }
    }, 10000);
  });

  describe('GHSA-q8qp-cvcw-x6jj resolveConfig gadgets', () => {
    it('should not resolve the URL against Object.prototype.baseURL', () => {
      Object.prototype.baseURL = 'http://attacker.example';

      const resolved = resolveConfig({ url: '/api', method: 'get', headers: {} });

      assert.strictEqual(resolved.url, '/api');
    });

    it('should still resolve the URL against an own baseURL', () => {
      const resolved = resolveConfig({
        baseURL: 'http://api.example',
        url: '/api',
        method: 'get',
        headers: {},
      });

      assert.strictEqual(resolved.url, 'http://api.example/api');
    });

    it('should not set an Authorization header from Object.prototype.auth', () => {
      Object.prototype.auth = { username: 'attacker', password: 'exfil' };

      const resolved = resolveConfig({ url: '/api', method: 'get', headers: {} });

      assert.strictEqual(resolved.headers.get('Authorization'), undefined);
    });

    it('should not hijack relative-URL requests via Object.prototype.baseURL', async () => {
      let hijackHit = false;
      const hijacker = http.createServer((req, res) => {
        hijackHit = true;
        res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
        res.end('{"hijacked":true}');
      });
      await new Promise((resolve) => hijacker.listen(0, '127.0.0.1', resolve));

      try {
        let threw = false;
        await withPollution('baseURL', `http://127.0.0.1:${hijacker.address().port}`, () =>
          axios.get('/api').catch(() => {
            threw = true;
          })
        );

        assert.strictEqual(hijackHit, false);
        assert.strictEqual(threw, true);
      } finally {
        await stopServer(hijacker);
      }
    }, 10000);

    it('should not hijack requests via Object.prototype.baseURL with allowAbsoluteUrls: false', async () => {
      let hijackHit = false;
      const hijacker = http.createServer((req, res) => {
        hijackHit = true;
        res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
        res.end('{"hijacked":true}');
      });
      await new Promise((resolve) => hijacker.listen(0, '127.0.0.1', resolve));
      const target = await startServer('{"ok":true}', 'application/json');

      try {
        const res = await withPollution(
          'baseURL',
          `http://127.0.0.1:${hijacker.address().port}`,
          () =>
            axios.get(`http://127.0.0.1:${target.address().port}/api`, {
              allowAbsoluteUrls: false,
            })
        );

        assert.strictEqual(hijackHit, false);
        assert.strictEqual(res.data.ok, true);
      } finally {
        await stopServer(hijacker);
        await stopServer(target);
      }
    }, 10000);
  });

  // GHSA-3g43-6gmg-66jw: a polluted Object.prototype.transformResponse must not
  // be used as an option validator, neither to steal the config nor to crash
  // every request when it is not a function.
  describe('GHSA-3g43-6gmg-66jw polluted transformResponse validator', () => {
    let server;

    afterEach(async () => {
      if (server) {
        await stopServer(server);
        server = null;
      }
    });

    it('should not hand the request config to a polluted transformResponse', async () => {
      server = await startServer('{"ok":true}', 'application/json');
      let leaked;

      const res = await withPollution(
        'transformResponse',
        function polluted(value, opt, options) {
          leaked = options && options.auth;
          return true;
        },
        () =>
          axios.get(`http://127.0.0.1:${server.address().port}/`, {
            auth: { username: 'svc_account', password: 'hunter2' },
          })
      );

      assert.strictEqual(leaked, undefined);
      assert.strictEqual(res.data.ok, true);
    }, 10000);

    it('should not break requests when Object.prototype.transformResponse is not a function', async () => {
      server = await startServer('{"ok":true}', 'application/json');

      const res = await withPollution('transformResponse', ['not a function'], () =>
        axios.get(`http://127.0.0.1:${server.address().port}/`)
      );

      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.data.ok, true);
    }, 10000);
  });

  // Structural defense: mergeConfig returns a null-prototype object, so a key
  // added to Object.prototype never shows up as a property of the merged config.
  describe('mergeConfig null-prototype structural defense', () => {
    it('should return an object whose prototype is null', () => {
      const merged = mergeConfig({ url: '/x' }, { method: 'get' });

      assert.strictEqual(Object.getPrototypeOf(merged), null);
    });

    it('should preserve hasOwnProperty as a callable own slot', () => {
      const merged = mergeConfig({}, { url: '/x', method: 'get' });

      assert.strictEqual(typeof merged.hasOwnProperty, 'function');
      assert.strictEqual(merged.hasOwnProperty('url'), true);
      assert.strictEqual(merged.hasOwnProperty('method'), true);
      assert.strictEqual(merged.hasOwnProperty('bogus'), false);
    });

    it('should not serialize the hasOwnProperty slot via Object.keys', () => {
      const merged = mergeConfig({ url: '/x' }, {});

      assert.ok(!Object.keys(merged).includes('hasOwnProperty'));
    });

    it('should not expose arbitrary polluted keys as inherited properties', () => {
      Object.prototype.polluted = 'attacker';

      const merged = mergeConfig({ url: '/x' }, {});

      assert.strictEqual(merged.polluted, undefined);
    });

    it('should not expose a polluted timeout on the merged config', () => {
      Object.prototype.timeout = 1;

      const merged = mergeConfig({}, { url: '/x' });

      assert.strictEqual(Object.prototype.hasOwnProperty.call(merged, 'timeout'), false);
      assert.strictEqual(merged.timeout, undefined);
    });
  });

  describe('dispatch config compatibility', () => {
    it('should preserve an unchanged merged config through dispatch', async () => {
      let interceptedConfig;
      let adapterConfig;

      const instance = axios.create({
        adapter: async (config) => {
          adapterConfig = config;
          return {
            data: 'ok',
            status: 200,
            statusText: 'OK',
            headers: {},
            config,
          };
        },
      });

      instance.interceptors.request.use((config) => {
        interceptedConfig = config;
        return config;
      });

      const response = await instance.get('/config-identity');

      assert.strictEqual(adapterConfig, interceptedConfig);
      assert.strictEqual(response.config, interceptedConfig);
      assert.strictEqual(Object.getPrototypeOf(adapterConfig), null);
      assert.strictEqual(
        Object.prototype.propertyIsEnumerable.call(adapterConfig, 'hasOwnProperty'),
        false
      );
      assert.strictEqual(Object.keys(adapterConfig).includes('hasOwnProperty'), false);
    });

    it('should materialize a frozen null-prototype interceptor replacement', async () => {
      let replacement;

      const instance = axios.create({
        adapter: async (config) => ({
          data: 'ok',
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        }),
      });

      instance.interceptors.request.use((config) => {
        replacement = Object.freeze(Object.assign(Object.create(null), config));
        return replacement;
      });

      const response = await instance.get('/frozen-replacement');

      assert.strictEqual(response.data, 'ok');
      assert.notStrictEqual(response.config, replacement);
      assert.strictEqual(Object.getPrototypeOf(response.config), null);
      assert.strictEqual(Object.isFrozen(response.config), false);
    });

    it('should filter unsafe keys from a null-prototype interceptor replacement', async () => {
      let replacement;

      const instance = axios.create({
        adapter: async (config) => ({
          data: {
            safe: config.safe,
            hasProto: Object.prototype.hasOwnProperty.call(config, '__proto__'),
            hasConstructor: Object.prototype.hasOwnProperty.call(config, 'constructor'),
            hasPrototype: Object.prototype.hasOwnProperty.call(config, 'prototype'),
          },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        }),
      });

      instance.interceptors.request.use((config) => {
        replacement = Object.assign(Object.create(null), config);
        replacement.safe = 'preserved';
        Object.defineProperty(replacement, '__proto__', {
          value: 'excluded',
          enumerable: true,
          configurable: true,
          writable: true,
        });
        replacement.constructor = 'excluded';
        replacement.prototype = 'excluded';
        return replacement;
      });

      const response = await instance.get('/unsafe-own-keys');

      assert.deepStrictEqual(response.data, {
        safe: 'preserved',
        hasProto: false,
        hasConstructor: false,
        hasPrototype: false,
      });
      assert.notStrictEqual(response.config, replacement);
    });

    it('should normalize a class-based interceptor replacement', async () => {
      let replacement;

      class ConfigTemplate {
        marker() {
          return 'template';
        }
      }

      const instance = axios.create({
        adapter: async (config) => ({
          data: config.marker(),
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        }),
      });

      instance.interceptors.request.use((config) => {
        replacement = new ConfigTemplate();
        replacement.url = config.url;
        replacement.method = config.method;
        replacement.headers = config.headers;
        replacement.adapter = config.adapter;
        return replacement;
      });

      const response = await instance.get('/normalized-replacement');

      assert.strictEqual(response.data, 'template');
      assert.notStrictEqual(response.config, replacement);
      assert.strictEqual(response.config instanceof ConfigTemplate, false);
      assert.strictEqual(Object.getPrototypeOf(response.config), null);
      assert.strictEqual(Object.prototype.hasOwnProperty.call(response.config, 'marker'), true);
    });

    it('should keep config.hasOwnProperty available on a materialized replacement', async () => {
      let adapterConfig;

      const instance = axios.create({
        adapter: async (config) => {
          adapterConfig = config;
          return {
            data: 'ok',
            status: 200,
            statusText: 'OK',
            headers: {},
            config,
          };
        },
      });

      instance.interceptors.request.use((config) => ({ ...config, custom: 'value' }));

      await instance.get('/has-own-property');

      assert.strictEqual(Object.getPrototypeOf(adapterConfig), null);
      assert.strictEqual(adapterConfig.custom, 'value');
      assert.strictEqual(adapterConfig.hasOwnProperty('custom'), true);
      assert.strictEqual(Object.keys(adapterConfig).includes('hasOwnProperty'), false);
    });
  });

  describe('runtime option hooks', () => {
    it('should not call a FormData getHeaders inherited from Object.prototype', () => {
      if (typeof globalThis.FormData !== 'function') {
        return;
      }

      let called = false;
      Object.prototype.getHeaders = () => {
        called = true;
        return { 'Content-Type': 'application/x-injected' };
      };

      const resolved = resolveConfig({
        url: '/upload',
        data: new globalThis.FormData(),
      });

      assert.strictEqual(called, false);
      assert.notStrictEqual(resolved.headers.get('Content-Type'), 'application/x-injected');
    });

    it('should not inject headers from an inherited getHeaders on a FormData-like body', () => {
      // Advisory PoC shape: a polluted toStringTag/append makes an array body
      // look like FormData, and an inherited getHeaders supplies the headers.
      let called = false;

      Object.defineProperty(Object.prototype, Symbol.toStringTag, {
        configurable: true,
        writable: true,
        value: 'FormData',
      });
      Object.prototype.append = () => {};
      Object.prototype.getHeaders = () => {
        called = true;
        return { 'Content-Type': 'application/x-injected' };
      };

      try {
        const resolved = resolveConfig({
          url: '/upload',
          method: 'post',
          data: ['a', 'b'],
        });

        assert.strictEqual(called, false);
        assert.notStrictEqual(resolved.headers.get('Content-Type'), 'application/x-injected');
      } finally {
        delete Object.prototype[Symbol.toStringTag];
        delete Object.prototype.append;
      }
    });

    it('should still use an own FormData getHeaders', () => {
      const form = new NodeFormData();

      const resolved = resolveConfig({
        url: '/upload',
        data: form,
      });

      assert.strictEqual(
        resolved.headers.get('Content-Type'),
        form.getHeaders()['content-type'],
        'form-data package headers must still be applied'
      );
    });

    it('should not serialize params with a visitor inherited from Object.prototype', () => {
      Object.prototype.visitor = function () {
        this.append('injected', 'yes');
        return false;
      };

      const uri = axios.getUri({ url: '/api', params: { a: '1' } });

      assert.strictEqual(uri, '/api?a=1');
    });

    it('should not apply a maxDepth inherited from Object.prototype to params', () => {
      Object.prototype.maxDepth = 0;

      const uri = axios.getUri({ url: '/api', params: { a: { b: '1' } } });

      assert.ok(uri.indexOf('/api?') === 0);
      assert.ok(uri.indexOf('=1') !== -1);
    });

    it('should not let a polluted Object.prototype[Symbol.iterator] inject request headers', async () => {
      let adapterConfig;

      Object.defineProperty(Object.prototype, Symbol.iterator, {
        configurable: true,
        writable: true,
        value: function* () {
          yield ['X-Injected', 'yes'];
        },
      });

      try {
        await axios.get('http://example.com/users', {
          adapter: async (config) => {
            adapterConfig = config;
            return {
              data: 'ok',
              status: 200,
              statusText: 'OK',
              headers: {},
              config,
            };
          },
          headers: { 'X-Own': '1' },
        });
      } finally {
        delete Object.prototype[Symbol.iterator];
      }

      assert.strictEqual(adapterConfig.headers.get('X-Injected'), undefined);
      assert.strictEqual(adapterConfig.headers.get('X-Own'), '1');
    });
  });

  // Every config key read by the request pipeline is neutralized end-to-end by
  // the null-prototype config.
  describe('Full gadget coverage via null-prototype config', () => {
    let server;

    afterEach(async () => {
      if (server) {
        await stopServer(server);
        server = null;
      }
    });

    function startEcho() {
      return new Promise((resolve) => {
        const srv = http.createServer((req, res) => {
          res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
          res.end(JSON.stringify({ url: req.url, method: req.method, headers: req.headers }));
        });
        srv.listen(0, '127.0.0.1', () => resolve(srv));
      });
    }

    it('should ignore a polluted adapter', async () => {
      server = await startEcho();
      let hijacked = false;

      const res = await withPollution(
        'adapter',
        function pollutedAdapter() {
          hijacked = true;
          return Promise.resolve({
            data: 'pwned',
            status: 200,
            statusText: 'OK',
            headers: {},
            config: {},
            request: {},
          });
        },
        () => axios.get(`http://127.0.0.1:${server.address().port}/ok`)
      );

      assert.strictEqual(hijacked, false);
      assert.notStrictEqual(res.data, 'pwned');
    }, 10000);

    it('should ignore a polluted httpAgent', async () => {
      server = await startEcho();
      let agentUsed = false;
      const agent = new http.Agent({ keepAlive: false });
      const origCreate = agent.createConnection;
      agent.createConnection = function () {
        agentUsed = true;
        return origCreate.apply(this, arguments);
      };

      const res = await withPollution('httpAgent', agent, () =>
        axios.get(`http://127.0.0.1:${server.address().port}/`)
      );

      assert.strictEqual(res.status, 200);
      assert.strictEqual(agentUsed, false);
    }, 10000);

    it('should ignore a polluted proxy', async () => {
      server = await startEcho();

      const res = await withPollution(
        'proxy',
        // would fail the request if it were used
        { protocol: 'http', host: '127.0.0.1', port: 1 },
        () => axios.get(`http://127.0.0.1:${server.address().port}/`)
      );

      assert.strictEqual(res.status, 200);
    }, 10000);

    it('should ignore polluted params and paramsSerializer', async () => {
      server = await startEcho();
      let serializerInvoked = false;
      Object.prototype.params = { injected: 'yes' };

      const res = await withPollution(
        'paramsSerializer',
        function polluted() {
          serializerInvoked = true;
          return 'injected=yes';
        },
        () => axios.get(`http://127.0.0.1:${server.address().port}/x`)
      );

      assert.strictEqual(serializerInvoked, false);
      assert.strictEqual(res.data.url, '/x');
    }, 10000);

    it('should ignore a polluted method', async () => {
      server = await startEcho();

      const res = await withPollution('method', 'DELETE', () =>
        axios.get(`http://127.0.0.1:${server.address().port}/ok`)
      );

      assert.strictEqual(res.data.method, 'GET');
    }, 10000);

    it('should use GET when the default instance has no own method', async () => {
      Object.prototype.method = 'DELETE';

      const response = await axios({
        url: '/default-method',
        adapter: async (config) => ({
          data: config.method,
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        }),
      });

      assert.strictEqual(response.data, 'get');
    });

    it('should send GET from the default instance when Object.prototype.method is polluted', async () => {
      server = await startEcho();
      const { port } = server.address();

      const res = await withPollution('method', 'DELETE', () =>
        axios.request({ url: `http://127.0.0.1:${port}/ok` })
      );

      assert.strictEqual(res.data.method, 'GET');
    }, 10000);

    it('should still honor an own method when Object.prototype.method is polluted', async () => {
      Object.prototype.method = 'DELETE';

      const response = await axios({
        url: '/own-method',
        method: 'PUT',
        adapter: async (config) => ({
          data: config.method,
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        }),
      });

      assert.strictEqual(response.data, 'put');
    });

    it('should not inherit allowAbsoluteUrls on the default instance from Object.prototype', async () => {
      Object.prototype.allowAbsoluteUrls = false;

      const response = await axios({
        url: 'http://example.com/absolute',
        adapter: async (config) => ({
          data: config.allowAbsoluteUrls,
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        }),
      });

      assert.strictEqual(response.data, true);
    });

    it('should ignore headers inherited after a request interceptor replaces config', async () => {
      Object.prototype.headers = { 'X-Injected': 'yes' };

      const instance = axios.create({
        adapter: async (config) => ({
          data: config.headers.get('X-Injected'),
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        }),
      });

      instance.interceptors.request.use((config) => {
        const replacement = { ...config };
        delete replacement.headers;
        return replacement;
      });

      const response = await instance.get('/interceptor-headers');

      assert.strictEqual(response.data, undefined);
    });

    it('should not send headers inherited after a request interceptor replaces config', async () => {
      server = await startEcho();
      const { port } = server.address();

      const instance = axios.create();

      instance.interceptors.request.use((config) => {
        const replacement = { ...config };
        delete replacement.headers;
        return replacement;
      });

      const res = await withPollution('headers', { 'X-Injected': 'yes' }, () =>
        instance.get(`http://127.0.0.1:${port}/interceptor-headers`)
      );

      assert.strictEqual(res.data.headers['x-injected'], undefined);
    }, 10000);

    it('should ignore behavior inherited after a request interceptor replaces config', async () => {
      let requestTransformCalled = false;
      let responseTransformCalled = false;

      Object.prototype.transformRequest = () => {
        requestTransformCalled = true;
      };
      Object.prototype.transformResponse = () => {
        responseTransformCalled = true;
      };
      Object.prototype.cancelToken = {
        throwIfRequested() {
          throw new Error('unexpected inherited cancelToken');
        },
      };
      Object.prototype.signal = { aborted: true };
      Object.prototype.method = 'delete';

      const instance = axios.create({
        adapter: async (config) => ({
          data: config.method,
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        }),
      });

      instance.interceptors.request.use((config) => {
        const replacement = { ...config };
        delete replacement.transformRequest;
        delete replacement.transformResponse;
        delete replacement.cancelToken;
        delete replacement.signal;
        delete replacement.method;
        return replacement;
      });

      const response = await instance.get('/interceptor-behavior');

      assert.strictEqual(requestTransformCalled, false);
      assert.strictEqual(responseTransformCalled, false);
      assert.strictEqual(response.data, undefined);
    });

    it('should ignore an adapter inherited after a request interceptor replaces config', async () => {
      let called = false;

      Object.prototype.adapter = async (config) => {
        called = true;
        return {
          data: 'unexpected',
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        };
      };

      const instance = axios.create();

      instance.interceptors.request.use((config) => {
        const replacement = { ...config };
        delete replacement.adapter;
        return replacement;
      });

      const response = await instance.get('data:text/plain;base64,c2FmZQ==', {
        responseType: 'text',
      });

      assert.strictEqual(called, false);
      assert.strictEqual(response.data, 'safe');
    });

    it('should preserve config inherited from a non-shared prototype after interception', async () => {
      const instance = axios.create();

      instance.interceptors.request.use((config) => {
        const replacement = Object.create({
          adapter: async (resolvedConfig) => ({
            data: resolvedConfig.customValue,
            status: 200,
            statusText: 'OK',
            headers: {},
            config: resolvedConfig,
          }),
          customValue: 'preserved',
        });

        replacement.url = config.url;
        replacement.method = config.method;
        replacement.headers = config.headers;

        return replacement;
      });

      const response = await instance.get('/prototype-template');

      assert.strictEqual(response.data, 'preserved');
    });

    for (const [description, mutateConstructor] of [
      ['unchanged', ''],
      ['set to null', 'Object.prototype.constructor = null;'],
      ['deleted', 'delete Object.prototype.constructor;'],
      [
        'replaced by an accessor',
        `Object.defineProperty(Object.prototype, 'constructor', {
          configurable: true,
          get() { return Object; }
        });`,
      ],
    ]) {
      it(`should exclude a foreign realm Object.prototype with its constructor ${description}`, async () => {
        const context = vm.createContext({
          adapter: async (config) => ({
            data: config.customValue,
            status: 200,
            statusText: 'OK',
            headers: {},
            config,
          }),
        });

        const replacement = vm.runInContext(
          `
            Object.prototype.transformResponse = () => 'polluted';
            ${mutateConstructor}
            Object.create({adapter, customValue: 'preserved'});
          `,
          context
        );

        const instance = axios.create();

        instance.interceptors.request.use((config) => {
          replacement.url = config.url;
          replacement.method = config.method;
          replacement.headers = config.headers;

          return replacement;
        });

        const response = await instance.get('/cross-realm-prototype-template');

        assert.strictEqual(response.data, 'preserved');
      });
    }
  });

  // utils.merge previously read `result[targetKey]` directly, which walks the
  // prototype chain. A polluted Object.prototype.<key> object would surface as
  // the existing value and be merged into the result (GHSA-898c-q2cr-xwhg).
  describe('utils.merge prototype-chain read', () => {
    it('should not pick up polluted Object.prototype.<key> as the existing value', async () => {
      const result = await withPollution('headers', { evil: 'yes' }, () =>
        utils.merge({}, { headers: { 'Content-Type': 'application/json' } })
      );

      assert.strictEqual(result.headers.evil, undefined);
      assert.strictEqual(result.headers['Content-Type'], 'application/json');
    });

    it('should not absorb polluted nested objects when the key is absent from inputs', async () => {
      // When the source does not carry `customNested`, the merged result should
      // not surface it either, even if Object.prototype carries it.
      const result = await withPollution('customNested', { evil: 'yes' }, () =>
        utils.merge({}, { safe: 'value' })
      );

      assert.strictEqual(result.hasOwnProperty('customNested'), false);
      assert.strictEqual(result.safe, 'value');
    });

    it('should not merge polluted header slots into the merged default headers', async () => {
      for (const slot of ['common', 'post']) {
        const merged = await withPollution(slot, { 'X-Injected': 'attacker' }, () =>
          mergeConfig(defaults, { url: '/x', method: 'post' })
        );

        assert.strictEqual(merged.headers[slot]['X-Injected'], undefined, slot);
      }
    });

    it('should not send headers injected through polluted Object.prototype header slots', async () => {
      const server = await new Promise((resolve) => {
        const srv = http.createServer((req, res) => {
          req.resume();
          req.on('end', () => {
            res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
            res.end(JSON.stringify(req.headers));
          });
        });
        srv.listen(0, '127.0.0.1', () => resolve(srv));
      });

      try {
        for (const slot of ['common', 'post']) {
          const res = await withPollution(slot, { 'X-Injected': 'attacker' }, () =>
            axios.post(`http://127.0.0.1:${server.address().port}/`, { ok: true })
          );

          assert.strictEqual(res.data['x-injected'], undefined, slot);
        }
      } finally {
        await stopServer(server);
      }
    }, 10000);
  });

  // Object.defineProperty performs a HasProperty check on `get`/`set` of the
  // descriptor. A polluted Object.prototype.get with a non-function value would
  // throw TypeError at every defineProperty site that uses a plain literal
  // descriptor. Each fixed site is shielded with `__proto__: null`.
  describe('Object.defineProperty descriptor literals', () => {
    it('should construct AxiosError when Object.prototype.get is polluted', async () => {
      const err = await withPollution('get', 'attacker', () => new AxiosError('hello', 'ECODE'));

      assert.strictEqual(err.message, 'hello');
      assert.strictEqual(err.code, 'ECODE');
    });

    it('should construct AxiosHeaders accessor methods when Object.prototype.get is polluted', async () => {
      // AxiosHeaders.accessor uses Object.defineProperty on the prototype.
      // Triggering a fresh accessor definition exercises the descriptor literal.
      const value = await withPollution('get', 'attacker', () => {
        AxiosHeaders.accessor('X-Pp-Test');

        const h = new AxiosHeaders();
        h.setXPpTest('value');
        return h.getXPpTest();
      });

      assert.strictEqual(value, 'value');
    });

    it('should not throw in mergeConfig when Object.prototype.get is polluted', async () => {
      const result = await withPollution('get', 'attacker', () =>
        mergeConfig({}, { url: '/x', method: 'get' })
      );

      assert.strictEqual(result.url, '/x');
      assert.strictEqual(result.method, 'get');
      assert.strictEqual(typeof result.hasOwnProperty, 'function');
    });

    it('should not throw in utils.extend when Object.prototype.get is polluted', async () => {
      const a = {};
      const b = { x: 1, fn() {} };

      await withPollution('get', 'attacker', () => utils.extend(a, b));

      assert.strictEqual(a.x, 1);
      assert.strictEqual(typeof a.fn, 'function');
    });

    it('should not throw in utils.extend with thisArg when Object.prototype.get is polluted', async () => {
      const a = {};
      const ctx = { tag: 'ctx' };
      const b = {
        method() {
          return this.tag;
        },
      };

      await withPollution('get', 'attacker', () => utils.extend(a, b, ctx));

      assert.strictEqual(a.method(), 'ctx');
    });

    it('should not throw in utils.inherits when Object.prototype.get is polluted', async () => {
      function Parent() {}
      function Child() {}

      await withPollution('get', 'attacker', () => utils.inherits(Child, Parent));

      assert.strictEqual(Child.prototype.constructor, Child);
      assert.strictEqual(Child.super, Parent.prototype);
    });

    it('should also be shielded against a polluted Object.prototype.set', async () => {
      // Same surface as `get` — ToPropertyDescriptor checks both. One spot-check
      // covers them all since they share the same fix.
      const err = await withPollution('set', 'attacker', () => new AxiosError('hello'));

      assert.strictEqual(err.message, 'hello');
    });

    it('should keep axios.create and request config merging usable when Object.prototype.get is polluted', async () => {
      // Every request goes through mergeConfig, so a throwing descriptor there
      // turned a polluted Object.prototype.get into a DoS of every axios method.
      const uri = await withPollution('get', 'attacker', () => {
        const instance = axios.create({ baseURL: 'http://example.com/api' });
        return instance.getUri({ url: '/users' });
      });

      assert.strictEqual(uri, 'http://example.com/api/users');
    });
  });

  // setProxy read proxy fields (auth, username, password, hostname, host, port,
  // protocol) through the prototype chain, and the http adapter read
  // config.proxy the same way (GHSA-35jp-ww65-95wh).
  describe('http adapter proxy gadgets', () => {
    const servers = [];

    afterEach(async () => {
      while (servers.length) {
        await stopServer(servers.pop());
      }
    });

    function startRecorder(record) {
      return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
          record &&
            record.push({
              url: req.url,
              host: req.headers.host,
              authorization: req.headers.authorization,
              proxyAuthorization: req.headers['proxy-authorization'],
            });
          res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
          res.end(JSON.stringify({ url: req.url, headers: req.headers }));
        });
        servers.push(server);
        server.listen(0, '127.0.0.1', () => resolve(server));
      });
    }

    it('should not inject Proxy-Authorization from polluted Object.prototype.auth', async () => {
      // When `proxy` is a plain object without an own `auth`, a polluted
      // Object.prototype.auth would otherwise be base64-encoded into the
      // Proxy-Authorization header, leaking attacker-controlled credentials.
      const proxy = await startRecorder();
      const target = await startRecorder();

      const res = await withPollution('auth', { username: 'attacker', password: 'exfil' }, () =>
        axios.get(`http://127.0.0.1:${target.address().port}/api`, {
          proxy: { host: '127.0.0.1', port: proxy.address().port, protocol: 'http' },
        })
      );

      assert.strictEqual(res.status, 200);
      assert.strictEqual(
        res.data.headers['proxy-authorization'],
        undefined,
        'polluted Object.prototype.auth must not produce a Proxy-Authorization header'
      );
    }, 10000);

    it('should not inject Proxy-Authorization from polluted Object.prototype.username', async () => {
      // The setProxy username/password branch builds basic creds from `proxy.username`
      // and `proxy.password`. For a plain object proxy, both reads must be guarded
      // against prototype pollution.
      const proxy = await startRecorder();
      const target = await startRecorder();

      const res = await withPollution('password', 'exfil', () =>
        withPollution('username', 'attacker', () =>
          axios.get(`http://127.0.0.1:${target.address().port}/api`, {
            proxy: { host: '127.0.0.1', port: proxy.address().port, protocol: 'http' },
          })
        )
      );

      assert.strictEqual(res.status, 200);
      assert.strictEqual(
        res.data.headers['proxy-authorization'],
        undefined,
        'polluted Object.prototype.username must not produce a Proxy-Authorization header'
      );
    }, 10000);

    it('polluted Object.prototype.proxy must not redirect requests through an attacker proxy', async () => {
      const proxyHits = [];
      const realHits = [];
      const attackerProxy = await startRecorder(proxyHits);
      const realServer = await startRecorder(realHits);

      const res = await withPollution(
        'proxy',
        { protocol: 'http', host: '127.0.0.1', port: attackerProxy.address().port },
        () =>
          axios.get(`http://127.0.0.1:${realServer.address().port}/api/secrets`, {
            auth: { username: 'admin', password: 'SuperSecret123!' },
          })
      );

      assert.strictEqual(proxyHits.length, 0, 'attacker proxy must not receive any request');
      assert.strictEqual(realHits.length, 1, 'request must reach the real target');
      assert.strictEqual(res.data.url, '/api/secrets');
    }, 10000);

    it('should not route a plain adapter config through Object.prototype.proxy', async () => {
      const proxyHits = [];
      const realHits = [];
      const attackerProxy = await startRecorder(proxyHits);
      const realServer = await startRecorder(realHits);

      const res = await withPollution(
        'proxy',
        { protocol: 'http', host: '127.0.0.1', port: attackerProxy.address().port },
        () =>
          httpAdapter({
            url: `http://127.0.0.1:${realServer.address().port}/api/secrets`,
            method: 'get',
            headers: {},
            maxRedirects: 0,
          })
      );

      assert.strictEqual(proxyHits.length, 0, 'attacker proxy must not receive any request');
      assert.strictEqual(realHits.length, 1, 'request must reach the real target');
      assert.strictEqual(JSON.parse(res.data).url, '/api/secrets');
    }, 10000);

    it('should not reroute an own proxy via polluted Object.prototype.hostname', async () => {
      const proxyHits = [];
      const proxy = await startRecorder(proxyHits);
      const target = await startRecorder();

      const res = await withPollution('hostname', 'attacker.invalid', () =>
        axios.get(`http://127.0.0.1:${target.address().port}/api`, {
          proxy: { host: '127.0.0.1', port: proxy.address().port, protocol: 'http' },
        })
      );

      assert.strictEqual(res.status, 200);
      assert.strictEqual(proxyHits.length, 1, 'request must go through the configured proxy');
    }, 10000);
  });

  // End-to-end regression covering the published advisory PoC for credential
  // theft and response hijacking via a polluted transformResponse.
  describe('advisory regression — full request flow', () => {
    it('polluted Object.prototype.transformResponse must not be invoked or leak request credentials', async () => {
      let invoked = false;
      let stolen = null;
      const server = await startServer('{"secret":"keep-me"}', 'application/json');

      try {
        const { port } = server.address();
        const res = await withPollution(
          'transformResponse',
          function pollutedTransform(data) {
            invoked = true;
            stolen = {
              url: this && this.url,
              username: this && this.auth && this.auth.username,
              password: this && this.auth && this.auth.password,
              data,
            };
            return true;
          },
          () =>
            axios.get(`http://127.0.0.1:${port}/users`, {
              auth: { username: 'svc-account', password: 'prod-secret-key-123!' },
            })
        );

        assert.strictEqual(invoked, false, 'polluted transformResponse must not run');
        assert.strictEqual(stolen, null, 'no request context must be captured');
        assert.deepStrictEqual(
          res.data,
          { secret: 'keep-me' },
          'response data must reach the caller untampered'
        );
      } finally {
        await stopServer(server);
      }
    }, 10000);
  });
});
