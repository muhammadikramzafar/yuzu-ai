#!/usr/bin/env node
// @ts-check
/**
 * Fails when the shared core of the Node package uses a Node-only API (spec/v0.3.md 0, invariant 6;
 * 18.1). The shared core is every file under packages/node-core/src/ except src/runtime/node/ and
 * src/adapters/; it must run unchanged on Cloudflare Workers.
 *
 *   node tools/check-runtime-imports.mjs
 *
 * Refused in the shared core (comments and string contents are ignored):
 * - imports of `node:*`, of Node built-ins by their bare name (`fs`, `path`, …) and of `cloudflare:*`
 *   (the one exception: `cloudflare:email` in src/runtime/worker/mail.js, spec 12.2);
 * - `require(`, `module.exports`, `__dirname`, `__filename`;
 * - the globals `Buffer` and `process`.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'packages', 'node-core', 'src');

/** Folders (relative to src/, with '/') where Node APIs are allowed. */
const NODE_ONLY = ['runtime/node/', 'adapters/'];
/** Exact files allowed to import a given cloudflare: module. */
const CLOUDFLARE_ALLOWED = { 'runtime/worker/mail.js': ['cloudflare:email'] };

const builtins = new Set(builtinModules.flatMap((m) => [m, m.split('/')[0]]));

/**
 * Removes comments and the contents of string and template literals (keeps the quotes and
 * `${…}` expressions), so text that mentions `node:fs` or `process` doesn't count.
 * @param {string} code
 * @returns {{ code: string, strings: { value: string, index: number }[] }}
 */
function strip(code) {
  let out = '';
  /** @type {{ value: string, index: number }[]} */
  const strings = [];
  let i = 0;
  const n = code.length;
  while (i < n) {
    const c = code[i];
    const d = code[i + 1];
    if (c === '/' && d === '/') {
      while (i < n && code[i] !== '\n') {
        i++;
      }
    } else if (c === '/' && d === '*') {
      const end = code.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      out += code.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    } else if (c === '"' || c === "'" || c === '`') {
      const start = i;
      i++;
      let value = '';
      while (i < n && code[i] !== c) {
        if (code[i] === '\\') {
          value += code[i + 1] ?? '';
          i += 2;
          continue;
        }
        if (c === '`' && code[i] === '$' && code[i + 1] === '{') {
          // keep template expressions as code
          let depth = 0;
          let j = i + 1;
          for (; j < n; j++) {
            if (code[j] === '{') {
              depth++;
            } else if (code[j] === '}' && --depth === 0) {
              break;
            }
          }
          out += ' ' + code.slice(i, j + 1);
          i = j + 1;
          continue;
        }
        value += code[i];
        i++;
      }
      strings.push({ value, index: out.length });
      out += c + ' '.repeat(Math.max(0, i - start - 1)) + c;
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return { code: out, strings };
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
function walk(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : /\.(m?js|cjs)$/.test(p) ? [p] : [];
  });
}

/** @type {string[]} */
const problems = [];
let checked = 0;
for (const file of walk(src)) {
  const rel = relative(src, file).split(sep).join('/');
  if (NODE_ONLY.some((prefix) => rel.startsWith(prefix))) {
    continue;
  }
  checked++;
  const text = readFileSync(file, 'utf8');
  const { code, strings } = strip(text);
  const lineOf = (/** @type {number} */ index) => code.slice(0, index).split('\n').length;

  // module specifiers: `from '…'`, `import '…'`, `import('…')`, `export … from '…'`
  for (const s of strings) {
    const before = code.slice(Math.max(0, s.index - 30), s.index);
    if (!/(?:\bfrom\s*|\bimport\s*\(?\s*)$/.test(before)) {
      continue;
    }
    const spec = s.value;
    if (spec.startsWith('node:') || builtins.has(spec) || builtins.has(spec.split('/')[0]) && !spec.startsWith('.')) {
      problems.push(`${rel}:${lineOf(s.index)} imports the Node module "${spec}"`);
    } else if (spec.startsWith('cloudflare:') && !(CLOUDFLARE_ALLOWED[/** @type {keyof typeof CLOUDFLARE_ALLOWED} */ (rel)] ?? []).includes(spec)) {
      problems.push(`${rel}:${lineOf(s.index)} imports "${spec}" (only src/runtime/worker/mail.js may import cloudflare:email)`);
    }
  }
  for (const [re, what] of /** @type {[RegExp, string][]} */ ([
    [/\brequire\s*\(/g, 'require()'],
    [/\bmodule\.exports\b/g, 'module.exports'],
    [/\b__dirname\b|\b__filename\b/g, '__dirname/__filename'],
    [/(?<![.\w$])Buffer\b/g, 'the Buffer global'],
    [/(?<![.\w$])process\b(?!\s*:)/g, 'the process global'],
  ])) {
    for (const m of code.matchAll(re)) {
      problems.push(`${rel}:${lineOf(m.index ?? 0)} uses ${what}`);
    }
  }
}

if (problems.length > 0) {
  console.error('Node-only APIs in the shared core (spec/v0.3.md 18.1):\n  ' + problems.join('\n  '));
  process.exit(1);
}
console.log(`Shared core is runtime-neutral (${checked} files checked).`);
