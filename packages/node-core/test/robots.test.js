// @ts-check
// spec/fixtures/url.json `robots`, CrawlTest's robots case and CrawlerSecurityTest's fail-closed case.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadFixture } from './support.js';
import { Robots } from '../src/crawl/robots.js';

test('url.json: robots', () => {
  for (const f of loadFixture('url.json').robots) {
    const r = Robots.parse(f.robots_txt);
    assert.deepEqual(r.sitemaps(), f.sitemaps);
    for (const p of f.allowed) {
      assert.equal(r.allowed(p.path), p.allowed, JSON.stringify([f.robots_txt, p.path]));
    }
  }
});

test('robots.txt: longest rule wins, wildcards, own group first', () => {
  const r = Robots.parse('User-agent: *\nDisallow: /private/\nAllow: /private/open\nDisallow: /*.pdf$\nDisallow: /*?sort=\n');
  assert.equal(r.allowed('/private/x'), false);
  assert.equal(r.allowed('/private/open/page'), true);
  assert.equal(r.allowed('/files/a.pdf'), false);
  assert.equal(r.allowed('/files/a.pdf?x=1'), true);
  assert.equal(r.allowed('/shop?sort=price'), false);
  assert.equal(r.allowed('/about/'), true);
  const own = Robots.parse('User-agent: *\nDisallow: /\n\nUser-agent: YuzuBot\nDisallow: /secret\n');
  assert.equal(own.allowed('/about'), true);
  assert.equal(own.allowed('/secret/x'), false);
});

test('crawl security: a robots.txt rule that exhausts the matcher fails closed', () => {
  const limit = Robots.matchLimit;
  Robots.matchLimit = 50;
  try {
    const path = '/b' + 'a'.repeat(60);
    assert.equal(Robots.parse('User-agent: *\nDisallow: /*a*a*a*a*a*a*a*a*b\n').allowed(path), false, 'disallow rule that errors must block');
    assert.equal(Robots.parse('User-agent: *\nDisallow: /b\nAllow: /*a*a*a*a*a*a*a*a*a*a*a*a*b\n').allowed(path), false, 'allow rule that errors must not allow');
  } finally {
    Robots.matchLimit = limit;
  }
  assert.equal(Robots.parse('User-agent: *\nDisallow: /*a*b\n').allowed('/aaaa'), true, 'normal rules still work');
});

test('robots matcher is fast on adversarial rules with the default limit', () => {
  const r = Robots.parse('User-agent: *\nDisallow: /' + '*a'.repeat(40) + '*b\n');
  const t = Date.now();
  assert.equal(r.allowed('/' + 'a'.repeat(3000)), true);
  assert.ok(Date.now() - t < 500);
});

test('toArray / fromArray round trip (the {meta} crawl_robots cache)', () => {
  const r = Robots.parse('User-agent: *\nDisallow: /x\nAllow: /x/y\nSitemap: https://e.ae/s.xml\n');
  const back = Robots.fromArray(JSON.parse(JSON.stringify(r.toArray())));
  assert.deepEqual(back.toArray(), r.toArray());
  assert.deepEqual(Robots.fromArray({ r: [[1, 7], 'bad', [true]], s: [1] }).toArray(), { r: [[true, '7']], s: ['1'] });
});
