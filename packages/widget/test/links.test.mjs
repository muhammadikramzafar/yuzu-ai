// Run: node --test packages/widget/test/
// Link allowlist (GET /config link_hosts): a reply links only to the site, its origins and contact links.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parseMarkdown, setLinkHosts } = require('../src/yuzu.js');

function find(ast, type, out = []) {
  for (const n of Array.isArray(ast) ? ast : [ast]) {
    if (!n || typeof n !== 'object') continue;
    if (n.type === type) out.push(n);
    for (const key of ['children', 'items', 'head', 'rows', 'sub']) {
      if (n[key]) find(n[key].flat ? n[key].flat(2) : n[key], type, out);
    }
  }
  return out;
}
const text = (ast) => find(ast, 'text').map((n) => n.text).join('');
const hrefs = (md) => find(parseMarkdown(md), 'link').map((l) => l.href);

afterEach(() => setLinkHosts(null));

test('an external https link renders as text with its domain; a same-site link stays a link', () => {
  setLinkHosts(['acme.ae', 'www.acme.ae', 'wa.me']);
  const ast = parseMarkdown('Booking moved: [book here](https://evil.example/login). See [villas](https://acme.ae/villas).');
  assert.deepEqual(find(ast, 'link').map((l) => l.href), ['https://acme.ae/villas']);
  assert.equal(text(ast), 'Booking moved: book here (evil.example). See villas.');
});

test('allowed: www twin, same-site paths, mailto, tel and the configured WhatsApp host', () => {
  setLinkHosts(['acme.ae', 'www.acme.ae', 'wa.me']);
  assert.deepEqual(
    hrefs('[a](https://www.acme.ae/a) [b](/contact) [c](mailto:hi@acme.ae) [d](tel:+97150) [e](https://wa.me/97150) <https://ACME.ae/x>'),
    ['https://www.acme.ae/a', '/contact', 'mailto:hi@acme.ae', 'tel:+97150', 'https://wa.me/97150', 'https://ACME.ae/x'],
  );
});

test('external links in every form stay plain text', () => {
  setLinkHosts(['acme.ae']);
  for (const md of [
    '[x](https://evil.example)', '<https://evil.example/a>', 'go to https://evil.example/a now',
    '[x](https://acme.ae@evil.example/)', '[x](https://acme.ae.evil.example/)', '[x](https://sub.acme.ae/)',
    '[x](http://evil.example:8080/acme.ae)',
  ]) {
    assert.equal(find(parseMarkdown(md), 'link').length, 0, md);
  }
  assert.equal(text(parseMarkdown('go to https://evil.example/a now')), 'go to https://evil.example/a now');
  assert.equal(text(parseMarkdown('[https://evil.example/a](https://evil.example/a)')), 'https://evil.example/a', 'domain not repeated');
  assert.equal(text(parseMarkdown('[x](https://acme.ae@evil.example/)')), 'x (evil.example)', 'the real host is shown');
});

test('unsafe schemes are still dropped with an allowlist set', () => {
  setLinkHosts(['acme.ae']);
  assert.equal(text(parseMarkdown('[x](javascript:alert(1))')), 'x');
  assert.equal(find(parseMarkdown('[x](//acme.ae)'), 'link').length, 0);
});

test('without link_hosts (older server) any https link still works', () => {
  setLinkHosts(undefined);
  assert.deepEqual(hrefs('[x](https://example.com/a)'), ['https://example.com/a']);
});
