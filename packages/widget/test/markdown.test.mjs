// Run: node --test packages/widget/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parseMarkdown, parseInline, safeUrl } = require('../src/yuzu.js');

// Collect every node of a given type anywhere in the AST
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

test('safeUrl allows http, https, mailto, tel and same-site paths', () => {
  assert.equal(safeUrl('https://example.com/a?b=1#c'), 'https://example.com/a?b=1#c');
  assert.equal(safeUrl('http://example.com'), 'http://example.com');
  assert.equal(safeUrl('HTTPS://EXAMPLE.COM'), 'HTTPS://EXAMPLE.COM');
  assert.equal(safeUrl('mailto:hi@example.com'), 'mailto:hi@example.com');
  assert.equal(safeUrl('tel:+971500000000'), 'tel:+971500000000');
  assert.equal(safeUrl('  https://example.com  '), 'https://example.com');
  assert.equal(safeUrl('/contact'), '/contact');
});

test('safeUrl rejects every other scheme and trick', () => {
  for (const bad of [
    'javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'java\nscript:alert(1)',
    'java\tscript:alert(1)', 'java\u0000script:alert(1)', 'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)', 'file:///etc/passwd', 'blob:https://x/y', '//evil.com', '/\\evil.com',
    'https:evil.com', 'https:/\\evil.com', 'javascript&#58;alert(1)', 'relative/path', '', null, undefined, 42,
    'https://' + 'a'.repeat(3000),
  ]) {
    assert.equal(safeUrl(bad), null, String(bad));
  }
});

test('javascript: markdown link renders as plain text, not a link', () => {
  const ast = parseMarkdown('Click [x](javascript:alert(1)) now');
  assert.equal(find(ast, 'link').length, 0);
  assert.equal(text(ast), 'Click x now');
});

test('other unsafe links are dropped too', () => {
  for (const md of ['[a](data:text/html;base64,PHNjcmlwdD4=)', '[a](vbscript:x)', '<javascript:alert(1)>', 'javascript:alert(1)']) {
    assert.equal(find(parseMarkdown(md), 'link').length, 0, md);
  }
});

test('safe links: markdown, angle brackets and bare URLs', () => {
  const links = find(parseMarkdown('See [the docs](https://example.com/docs), <https://a.com/x> or https://b.com/y.'), 'link');
  assert.deepEqual(links.map((l) => l.href), ['https://example.com/docs', 'https://a.com/x', 'https://b.com/y']);
  assert.equal(text(links[0].children), 'the docs');
  // trailing ")" kept only when balanced
  assert.equal(find(parseInline('(see https://x.com/a)'), 'link')[0].href, 'https://x.com/a');
  assert.equal(find(parseInline('https://en.wikipedia.org/wiki/Foo_(bar)'), 'link')[0].href, 'https://en.wikipedia.org/wiki/Foo_(bar)');
  assert.equal(find(parseInline('[mail](mailto:a@b.co) [call](tel:+1234)'), 'link').length, 2);
});

test('HTML in the text stays text', () => {
  const ast = parseMarkdown('<img src=x onerror=alert(1)> <script>alert(1)</script>');
  assert.equal(find(ast, 'link').length, 0);
  assert.equal(text(ast), '<img src=x onerror=alert(1)> <script>alert(1)</script>');
});

test('inline formatting', () => {
  const ast = parseInline('**bold** and *it* and _it2_ and `code *x*`');
  assert.equal(text(find(ast, 'strong')), 'bold');
  assert.deepEqual(find(ast, 'em').map((n) => text(n.children)), ['it', 'it2']);
  assert.equal(find(ast, 'code')[0].text, 'code *x*');
  // snake_case and lone asterisks are left alone
  assert.equal(find(parseInline('use my_var_name here'), 'em').length, 0);
  assert.equal(find(parseInline('2 * 3 * 4'), 'em').length, 0);
  assert.equal(text(parseInline('\\*not italic\\*')), '*not italic*');
});

test('paragraphs and line breaks', () => {
  const ast = parseMarkdown('line one\nline two\n\nsecond para');
  assert.deepEqual(ast.map((b) => b.type), ['p', 'p']);
  assert.equal(find(ast[0], 'br').length, 1);
});

test('headings become h blocks (level capped at 3)', () => {
  const ast = parseMarkdown('# One\n## Two\n### Three\n#### Four');
  assert.deepEqual(ast.map((b) => [b.type, b.level]), [['h', 1], ['h', 2], ['h', 3], ['h', 3]]);
  assert.equal(text(ast[1]), 'Two');
});

test('fenced code keeps its content raw and its language', () => {
  const ast = parseMarkdown('Before\n```js\nconst a = **1**; // [x](javascript:y)\n\n<b>hi</b>\n```\nAfter');
  assert.deepEqual(ast.map((b) => b.type), ['p', 'code', 'p']);
  assert.equal(ast[1].lang, 'js');
  assert.equal(ast[1].text, 'const a = **1**; // [x](javascript:y)\n\n<b>hi</b>');
  // unclosed fence runs to the end
  assert.equal(parseMarkdown('```\nopen').at(-1).text, 'open');
});

test('lists: unordered, ordered with start, one nesting level', () => {
  const ast = parseMarkdown('Options:\n- one\n- two\n  - two a\n  - two b\n- three\n\n3. c\n4. d');
  assert.deepEqual(ast.map((b) => b.type), ['p', 'list', 'list']);
  const [, ul, ol] = ast;
  assert.equal(ul.ordered, false);
  assert.equal(ul.items.length, 3);
  assert.equal(ul.items[1].sub.items.length, 2);
  assert.equal(text(ul.items[1].sub.items[1].children), 'two b');
  assert.equal(ol.ordered, true);
  assert.equal(ol.start, 3);
  assert.equal(ol.items.length, 2);
  // "* item" is a list, "**bold**" line is not
  assert.equal(parseMarkdown('* a\n* b')[0].type, 'list');
  assert.equal(parseMarkdown('**bold** line')[0].type, 'p');
});

test('pipe tables', () => {
  const ast = parseMarkdown('| Name | Price |\n|---|---:|\n| **A** | 10 |\n| B |\n\nafter');
  assert.equal(ast[0].type, 'table');
  assert.deepEqual(ast[0].head.map(text), ['Name', 'Price']);
  assert.deepEqual(ast[0].align, ['', 'right']);
  assert.equal(ast[0].rows.length, 2);
  assert.equal(text(find(ast[0].rows[0][0], 'strong')), 'A');
  assert.deepEqual(ast[0].rows[1][1], []); // missing cell padded
  assert.equal(ast[1].type, 'p');
});

test('Arabic and mixed text pass through unchanged', () => {
  const md = 'مرحباً **بك** في Yuzu';
  assert.equal(text(parseMarkdown(md)), 'مرحباً بك في Yuzu');
});

test('robust on empty, null and hostile input', () => {
  assert.deepEqual(parseMarkdown(''), []);
  assert.deepEqual(parseMarkdown(null), []);
  const big = '*'.repeat(5000) + '['.repeat(2000) + '`'.repeat(3000);
  const t = Date.now();
  parseMarkdown(big);
  assert.ok(Date.now() - t < 2000, 'parses pathological input quickly');
});
