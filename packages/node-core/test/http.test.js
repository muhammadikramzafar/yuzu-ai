// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { YuzuRequest, fromWebRequest, parseQuery, MAX_BODY_BYTES } from '../src/http/request.js';
import { YuzuResponse, toWebResponse } from '../src/http/response.js';

/** Plain-object copy (null-prototype objects compare equal to literals after this). */
const plain = (/** @type {unknown} */ x) => JSON.parse(JSON.stringify(x));

// ---------------------------------------------------------------- YuzuRequest

test('YuzuRequest: defaults, lower-cased header names, frozen', () => {
  const r = new YuzuRequest({ method: 'GET', path: '/x', headers: { 'Content-Type': 'a/b', 'X-Two': '2' } });
  assert.equal(r.method, 'GET');
  assert.equal(r.path, '/x');
  assert.equal(r.body, '');
  assert.equal(r.ip, '0.0.0.0');
  assert.deepEqual(r.query, {});
  assert.equal(r.https, false);
  assert.equal(r.country, null);
  assert.deepEqual(plain(r.headers), { 'content-type': 'a/b', 'x-two': '2' });
  assert.equal(r.header('CONTENT-TYPE'), 'a/b');
  assert.equal(r.header('x-two'), '2');
  assert.equal(r.header('missing'), null);
  assert.equal(r.header('constructor'), null);
  assert.equal(r.header('__proto__'), null);
  assert.ok(Object.isFrozen(r));
  assert.throws(() => {
    /** @type {any} */ (r).path = '/y';
  });
});

test('YuzuRequest.json(): objects and lists decoded, everything else {}', () => {
  const j = (/** @type {string} */ body) => new YuzuRequest({ method: 'POST', path: '/', body }).json();
  assert.deepEqual(j('{"a":1,"b":[1,2]}'), { a: 1, b: [1, 2] });
  assert.deepEqual(j('[1,2]'), [1, 2]);
  assert.deepEqual(j(''), {});
  assert.deepEqual(j('not json'), {});
  assert.deepEqual(j('{"a":'), {});
  assert.deepEqual(j('42'), {});
  assert.deepEqual(j('"str"'), {});
  assert.deepEqual(j('true'), {});
  assert.deepEqual(j('null'), {});
  // PHP json_decode default depth 512: 511 nested arrays decode, 512 fail (checked with php.exe)
  assert.ok(Array.isArray(j('['.repeat(511) + ']'.repeat(511))));
  assert.deepEqual(j('['.repeat(512) + ']'.repeat(512)), {});
  assert.deepEqual(j('['.repeat(600) + ']'.repeat(600)), {});
  // "__proto__" stays an own key; nothing is polluted
  const p = j('{"__proto__":{"x":1}}');
  assert.equal(/** @type {any} */ ({}).x, undefined);
  assert.ok(Object.hasOwn(p, '__proto__'));
});

// ---------------------------------------------------------------- fromWebRequest

/**
 * @param {string} url
 * @param {RequestInit} [init]
 */
const req = (url, init) => new Request(url, init);

test('fromWebRequest: method upper-cased, defaults', async () => {
  const r = await fromWebRequest(req('http://h/x', { method: 'post', body: '{}' }));
  assert.equal(r.method, 'POST');
  assert.equal(r.path, '/x');
  assert.equal(r.ip, '0.0.0.0');
  assert.equal(r.https, false);
  assert.equal(r.country, null);
  assert.equal(r.body, '{}');
  assert.deepEqual(plain(r.query), {});
  const g = await fromWebRequest(req('http://h'));
  assert.equal(g.method, 'GET');
  assert.equal(g.path, '/');
  assert.equal(g.body, '');
});

test('fromWebRequest: basePath stripping mirrors PHP str_starts_with', async () => {
  const path = async (/** @type {string} */ url, /** @type {string} */ basePath) =>
    (await fromWebRequest(req(url), { basePath })).path;
  assert.equal(await path('http://h/yuzu/chat', '/yuzu'), '/chat');
  assert.equal(await path('http://h/yuzu/chat', '/yuzu/'), '/chat');
  assert.equal(await path('http://h/yuzu/chat', '/yuzu///'), '/chat');
  assert.equal(await path('http://h/yuzu', '/yuzu'), '/');
  assert.equal(await path('http://h/yuzu/', '/yuzu'), '/');
  assert.equal(await path('http://h/yuzu-admin/api', '/yuzu'), '/-admin/api');
  assert.equal(await path('http://h/other/chat', '/yuzu'), '/other/chat');
  assert.equal(await path('http://h/yuzu/chat', ''), '/yuzu/chat');
  assert.equal(await path('http://h/yuzu/chat', '/'), '/yuzu/chat');
  assert.equal(await path('http://h/yuzu//chat', '/yuzu'), '/chat');
});

test('fromWebRequest: raw path kept (no percent-decoding), query and fragment cut', async () => {
  const path = async (/** @type {string} */ url) => (await fromWebRequest(req(url))).path;
  assert.equal(await path('http://h/a%2Fb/%7e%20x?q=1#f'), '/a%2Fb/%7e%20x');
  assert.equal(await path('https://h:8443/x/y?'), '/x/y');
  assert.equal(await path('http://h/a/b/'), '/a/b/');
  // parse_url(): "//authority/path" (checked with php.exe)
  assert.equal(await path('http://h//foo/bar'), '/bar');
  assert.equal(await path('http://h//foo'), '/');
  // parse_url() fails when the first ":" is followed by 1–5 digits then "/" or the end
  assert.equal(await path('http://h/yuzu/x:1'), '/');
  assert.equal(await path('http://h/a:80/b'), '/');
  assert.equal(await path('http://h/a:1?x'), '/a:1');
  assert.equal(await path('http://h/a:123456'), '/a:123456');
  assert.equal(await path('http://h/a:b:1'), '/a:b:1');
});

test('fromWebRequest: headers lower-cased, repeats joined, cookie with "; "', async () => {
  const h = new Headers();
  h.append('X-Multi', 'a');
  h.append('x-multi', 'b');
  h.append('Cookie', 'a=1');
  h.append('cookie', 'b=2');
  h.append('Content-Type', 'application/json');
  const r = await fromWebRequest(req('http://h/', { headers: h }));
  assert.equal(r.header('x-multi'), 'a, b');
  assert.equal(r.header('cookie'), 'a=1; b=2');
  assert.equal(r.header('Content-Type'), 'application/json');
  for (const k of Object.keys(r.headers)) {
    assert.equal(k, k.toLowerCase());
  }
});

test('fromWebRequest: 1 MB body cut at 65,536 bytes, stream cancelled, rest never pulled', async () => {
  const chunk = 16384;
  const total = 64; // 64 × 16 KiB = 1 MiB
  let pulls = 0;
  let cancelled = false;
  const stream = new ReadableStream({
    pull(controller) {
      if (pulls >= total) {
        controller.close();
        return;
      }
      pulls++;
      controller.enqueue(new Uint8Array(chunk).fill(0x61));
    },
    cancel() {
      cancelled = true;
    },
  }, { highWaterMark: 0 });
  const r = await fromWebRequest(
    req('http://h/chat', { method: 'POST', body: stream, duplex: 'half', headers: { 'content-type': 'application/json' } }),
  );
  assert.equal(MAX_BODY_BYTES, 65536);
  assert.equal(r.body.length, 65536);
  assert.ok(cancelled, 'stream cancelled');
  assert.ok(pulls <= 6, `only the first chunks pulled (got ${pulls})`);
  assert.deepEqual(r.json(), {}); // a cut body is not JSON → the route answers 400 invalid
});

test('fromWebRequest: body cut inside a chunk and at an exact boundary', async () => {
  const big = 'x'.repeat(70000);
  const r = await fromWebRequest(req('http://h/', { method: 'POST', body: big }));
  assert.equal(r.body, 'x'.repeat(65536));
  const exact = await fromWebRequest(req('http://h/', { method: 'POST', body: 'y'.repeat(65536) }));
  assert.equal(exact.body.length, 65536);
  const json = JSON.stringify({ message: 'é'.repeat(100) });
  const ok = await fromWebRequest(req('http://h/', { method: 'POST', body: json }));
  assert.deepEqual(ok.json(), { message: 'é'.repeat(100) });
});

test('fromWebRequest: invalid UTF-8 body kept as text with U+FFFD, json() is {}', async () => {
  const bytes = new Uint8Array([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]); // {"a":"\xff"}
  const r = await fromWebRequest(req('http://h/', { method: 'POST', body: bytes }));
  assert.equal(r.body, '{"a":"�"}');
  assert.deepEqual(r.json(), {});
  // the same text built directly is valid JSON
  assert.deepEqual(new YuzuRequest({ method: 'POST', path: '/', body: r.body }).json(), { a: '�' });
  // a UTF-8 character cut by the 64 KiB cap is invalid too, as in PHP
  const cut = new Uint8Array(65537).fill(0x61);
  cut.set([0xc3, 0xa9], 65535);
  const c = await fromWebRequest(req('http://h/', { method: 'POST', body: cut }));
  assert.equal(c.body.length, 65536);
  assert.ok(c.body.endsWith('�'));
});

test('fromWebRequest: ip unmapped, https and country passed through', async () => {
  const r = await fromWebRequest(req('https://h/x'), { ip: '::ffff:203.0.113.9', https: true, country: 'AE' });
  assert.equal(r.ip, '203.0.113.9');
  assert.equal(r.https, true);
  assert.equal(r.country, 'AE');
  assert.equal((await fromWebRequest(req('http://h/'), { ip: '2001:db8::1' })).ip, '2001:db8::1');
  assert.equal((await fromWebRequest(req('http://h/'), { ip: '198.51.100.7' })).ip, '198.51.100.7');
  assert.equal((await fromWebRequest(req('http://h/'), { ip: '::ffff:c000:0201' })).ip, '192.0.2.1');
});

test('fromWebRequest: query parsed with PHP semantics', async () => {
  const r = await fromWebRequest(req('http://h/x?page=2&a[]=1&a[]=2&f.o+o=bar#frag'));
  assert.deepEqual(plain(r.query), { page: '2', a: ['1', '2'], f_o_o: 'bar' });
});

// ---------------------------------------------------------------- parseQuery

// [query string, PHP 8.2 parse_str() result] — generated by running parse_str in php.exe
// (lists as arrays, other PHP arrays as objects)
/** @type {[string, unknown][]} */
const PHP_PARSE_STR = [
  ["", {}],
  ["a=1", {"a":"1"}],
  ["a=1&a=2", {"a":"2"}],
  ["a[]=1&a[]=2", {"a":["1","2"]}],
  ["a[x]=1", {"a":{"x":"1"}}],
  ["a[x][y]=1&a[x][z]=2", {"a":{"x":{"y":"1","z":"2"}}}],
  ["a.b=1", {"a_b":"1"}],
  ["a b=1", {"a_b":"1"}],
  ["a+b=1", {"a_b":"1"}],
  ["a%20b=1", {"a_b":"1"}],
  ["a%2Eb=1", {"a_b":"1"}],
  ["a=1+2", {"a":"1 2"}],
  ["a=1%2B2", {"a":"1+2"}],
  ["a=%zz", {"a":"%zz"}],
  ["a=%4", {"a":"%4"}],
  ["a=100%", {"a":"100%"}],
  ["a", {"a":""}],
  ["a&b", {"a":"","b":""}],
  ["=1", {}],
  ["&&a=1&&", {"a":"1"}],
  ["[a]=1", {}],
  ["a[=1", {"a_":"1"}],
  ["a[x=1", {"a_x":"1"}],
  ["a[x.y z=1", {"a_x_y_z":"1"}],
  ["a.b[c.d]=1", {"a_b":{"c.d":"1"}}],
  ["a[ x]=1", {"a":{" x":"1"}}],
  ["a[ ]=1", {"a":["1"]}],
  ["a[  ]=1", {"a":{"  ":"1"}}],
  ["a[]x=1", {"a":["1"]}],
  ["a[x]y[z]=1", {"a":{"x":"1"}}],
  ["a[x][y=1", {"a":{"x":"1"}}],
  ["a[x][y][z=1", {"a":{"x":{"y":"1"}}}],
  ["a]=1", {"a]":"1"}],
  ["a[]]=1", {"a":["1"]}],
  ["a[[x]]=1", {"a":{"[x":"1"}}],
  [" a=1", {"a":"1"}],
  ["+a=1", {"a":"1"}],
  ["%20%20a=1", {"a":"1"}],
  ["a%00b=1", {"a":"1"}],
  ["%00a=1", {}],
  ["a=x%00y", {"a":"x\u0000y"}],
  ["a=1&a[x]=2", {"a":{"x":"2"}}],
  ["a[x]=2&a=1", {"a":"1"}],
  ["a[5]=x&a[]=y", {"a":{"5":"x","6":"y"}}],
  ["a[x]=1&a[]=2", {"a":{"0":"2","x":"1"}}],
  ["a[-5]=1&a[]=2", {"a":{"-5":"1","-4":"2"}}],
  ["a[05]=1&a[5]=2", {"a":{"5":"2","05":"1"}}],
  ["a[1]=b&a[0]=a", {"a":{"0":"a","1":"b"}}],
  ["a[0]=a&a[1]=b", {"a":["a","b"]}],
  ["5=x&3=y", {"3":"y","5":"x"}],
  ["a=1;b=2", {"a":"1;b=2"}],
  ["a=%C3%A9", {"a":"é"}],
  ["%C3%A9=1", {"é":"1"}],
  ["a=%FF", {"a":"�"}],
  ["a[%5D=1", {"a":["1"]}],
  ["a%5Bx%5D=1", {"a":{"x":"1"}}],
  ["a=b=c", {"a":"b=c"}],
  ["a[9223372036854775807]=1&a[]=2", {"a":{"9223372036854775807":"1"}}],
  ["a[9223372036854775808]=1", {"a":{"9223372036854775808":"1"}}],
  ["a[-0]=1", {"a":{"-0":"1"}}],
  ["a.[x]=1", {"a_":{"x":"1"}}],
  ["a[x].y=1", {"a":{"x":"1"}}],
  ["a[]=1&a[]=2&a[0]=3", {"a":["3","2"]}],
  ["a[][]=1&a[][]=2", {"a":[["1"],["2"]]}],
  ["a[x][]=1&a[x][]=2", {"a":{"x":["1","2"]}}],
  ["b=1&a[]=1&b[]=2", {"b":["2"],"a":["1"]}],
  ["a[x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x]=1", {"a":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":"1"}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}],
  ["a[x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x]=1", {"a":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":{"x":"1"}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}}],
  ["a[x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x]=1", {}],
  ["a[x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][x][]=1", {}],
  ["a[x]=1&a[x][y]=2", {"a":{"x":{"y":"2"}}}],
  ["a[]=1&a[]", {"a":["1",""]}],
  ["a=%2", {"a":"%2"}],
  ["a=%%41", {"a":"%A"}],
  ["a+=1", {"a_":"1"}],
  ["a.=1", {"a_":"1"}],
  ["a[ x ]=1", {"a":{" x ":"1"}}],
  ["a[x ]=1", {"a":{"x ":"1"}}],
  ["a[\t]=1", {"a":["1"]}],
  ["a[\t\t]=1", {"a":{"\t\t":"1"}}],
  ["a[\n]=1", {"a":["1"]}],
  ["a[\u000b]=1", {"a":["1"]}],
  ["a[ \t]=1", {"a":{" \t":"1"}}],
  ["a[%09]=1", {"a":["1"]}],
  ["a[x][\t]=1", {"a":{"x":["1"]}}],
  ["\ta=1", {"\ta":"1"}],
  ["a[\t=1", {"a_\t":"1"}],
  ["a[-5]=1&a[]=2&a[]=3", {"a":{"-5":"1","-4":"2","-3":"3"}}],
  ["a[-1]=1&a[]=2", {"a":{"0":"2","-1":"1"}}],
  ["a[x]=1&a[-3]=2&a[]=3", {"a":{"x":"1","-3":"2","-2":"3"}}],
  ["a[3]=1&a[1]=2&a[]=3", {"a":{"1":"2","3":"1","4":"3"}}],];

test('parseQuery: same results as PHP parse_str (differential cases)', () => {
  for (const [qs, expected] of PHP_PARSE_STR) {
    assert.deepEqual(plain(parseQuery(qs)), expected, qs);
  }
});

test('parseQuery: max_input_vars 1000 (empty names count, empty pieces do not)', () => {
  const vars = (/** @type {number} */ n, /** @type {(i: number) => string} */ f) => Array.from({ length: n }, (_, i) => f(i)).join('&');
  let r = parseQuery(vars(1000, (i) => `v${i}=1`) + '&last=1');
  assert.equal(Object.keys(r).length, 1000);
  assert.equal(r.last, undefined);
  r = parseQuery(vars(999, (i) => `v${i}=1`) + '&last=1');
  assert.equal(r.last, '1');
  assert.equal(/** @type {unknown[]} */ (parseQuery(vars(1001, (i) => `a[]=${i}`)).a).length, 1000);
  assert.equal(parseQuery(vars(999, () => '=x') + '&last=1').last, '1');
  assert.equal(parseQuery(vars(1000, () => '=x') + '&last=1').last, undefined);
  assert.equal(parseQuery('&'.repeat(1200) + 'a=1').a, '1');
});

test('parseQuery: nesting over 64 levels drops the whole variable', () => {
  const deep = (/** @type {number} */ n) => 'a' + '[x]'.repeat(n) + '=1';
  assert.ok(parseQuery(deep(64)).a !== undefined);
  assert.deepEqual(plain(parseQuery('a=1&' + deep(65))), {});
  assert.deepEqual(plain(parseQuery(deep(65) + '&b=1')), { b: '1' });
});

test('parseQuery: __proto__, constructor, prototype dropped at any level; no pollution', () => {
  for (const qs of ['__proto__[x]=1', 'a[__proto__]=1', 'constructor=1', 'a[b][prototype]=1', 'a[__proto__][polluted]=1']) {
    assert.deepEqual(plain(parseQuery(qs)), {}, qs);
  }
  assert.deepEqual(plain(parseQuery('a[x]=1&a[constructor]=2&b=3')), { a: { x: '1' }, b: '3' });
  assert.equal(/** @type {any} */ ({}).polluted, undefined);
  assert.equal(Object.getPrototypeOf(parseQuery('a=1')), null);
  assert.equal(Object.getPrototypeOf(parseQuery('a[x]=1').a), null);
});

// ---------------------------------------------------------------- YuzuResponse

test('YuzuResponse.json, noContent, data()', () => {
  const r = YuzuResponse.json(200, { ok: true, url: 'https://a/b', text: 'é' });
  assert.equal(r.status, 200);
  assert.deepEqual(plain(r.headers), { 'Content-Type': 'application/json; charset=utf-8' });
  assert.equal(r.body, '{"ok":true,"url":"https://a/b","text":"é"}');
  assert.deepEqual(r.data(), { ok: true, url: 'https://a/b', text: 'é' });
  assert.deepEqual(YuzuResponse.json(200, [1, 2]).data(), [1, 2]);
  const n = YuzuResponse.noContent();
  assert.equal(n.status, 204);
  assert.deepEqual(plain(n.headers), {});
  assert.equal(n.body, '');
  assert.equal(n.data(), null);
  assert.equal(new YuzuResponse(200, {}, '42').data(), null);
  assert.equal(new YuzuResponse(200, {}, 'nope').data(), null);
  assert.deepEqual(new YuzuResponse(200, {}, new TextEncoder().encode('{"a":1}')).data(), { a: 1 });
  assert.equal(new YuzuResponse(200, {}, new Uint8Array([0x22, 0xff, 0x22])).data(), null);
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.headers));
});

test('YuzuResponse.withHeader/withHeaders: immutable, array_merge semantics', () => {
  const a = YuzuResponse.json(200, { x: 1 });
  const b = a.withHeader('Cache-Control', 'no-store');
  assert.notEqual(a, b);
  assert.equal(a.headers['Cache-Control'], undefined);
  assert.equal(b.headers['Cache-Control'], 'no-store');
  assert.equal(b.body, a.body);
  assert.equal(b.status, 200);
  // exact name replaces in place; a different case is a separate entry
  const c = b.withHeaders({ 'Content-Type': 'text/plain', 'cache-control': 'private', 'X-Robots-Tag': 'noindex' });
  assert.deepEqual(Object.entries(c.headers), [
    ['Content-Type', 'text/plain'],
    ['Cache-Control', 'no-store'],
    ['cache-control', 'private'],
    ['X-Robots-Tag', 'noindex'],
  ]);
  const p = a.withHeader('__proto__', 'x');
  assert.ok(Object.hasOwn(p.headers, '__proto__'));
  assert.equal(/** @type {any} */ ({}).x, undefined);
});

// ---------------------------------------------------------------- toWebResponse

test('toWebResponse: headers, body, two Set-Cookie headers appended', async () => {
  const r = YuzuResponse.json(200, { ok: true })
    .withHeader('Set-Cookie', 'yuzu_admin=abc; Path=/yuzu-admin; HttpOnly; SameSite=Strict')
    .withHeader('set-cookie', 'other=1; Path=/');
  const w = toWebResponse(r);
  assert.equal(w.status, 200);
  assert.equal(w.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.deepEqual(w.headers.getSetCookie(), [
    'yuzu_admin=abc; Path=/yuzu-admin; HttpOnly; SameSite=Strict',
    'other=1; Path=/',
  ]);
  assert.deepEqual(await w.json(), { ok: true });
});

test('toWebResponse: same name in two cases (not Set-Cookie): the later wins, as PHP header()', () => {
  const w = toWebResponse(new YuzuResponse(200, { 'Cache-Control': 'a', 'cache-control': 'b' }, 'x'));
  assert.equal(w.headers.get('cache-control'), 'b');
});

test('toWebResponse: HEAD keeps the GET headers with an empty body', async () => {
  const r = YuzuResponse.json(200, { ok: true }).withHeader('X-Robots-Tag', 'noindex');
  const w = toWebResponse(r, { head: true });
  assert.equal(w.status, 200);
  assert.equal(w.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(w.headers.get('x-robots-tag'), 'noindex');
  assert.equal(w.body, null);
  assert.equal(await w.text(), '');
});

test('toWebResponse: 204 and 304 have a null body even when one is set', async () => {
  const w = toWebResponse(YuzuResponse.noContent());
  assert.equal(w.status, 204);
  assert.equal(w.body, null);
  const n = toWebResponse(new YuzuResponse(304, { ETag: '"1"' }, 'ignored'));
  assert.equal(n.status, 304);
  assert.equal(n.body, null);
  assert.equal(n.headers.get('etag'), '"1"');
});

test('toWebResponse: Uint8Array body sent as bytes', async () => {
  const bytes = new Uint8Array([0, 1, 2, 255]);
  const w = toWebResponse(new YuzuResponse(200, { 'Content-Type': 'font/woff2' }, bytes));
  assert.deepEqual(new Uint8Array(await w.arrayBuffer()), bytes);
});
