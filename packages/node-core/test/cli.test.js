// @ts-check
/**
 * bin/yuzu.js (spec/v0.3.md 15.2): every command, run as a real process where it needs nothing
 * else, and through main() with fakes for createYuzu, the runtime, serve and the database (packages
 * N2, N5 and N7) otherwise.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main, databaseKind, parseOptions, hostConfig, resolveSecret, CRON_EVERY_MS, CRON_BUDGET_SECONDS } from '../bin/yuzu.js';
import { PACKAGE_DIR, loadFixture } from './support.js';

const BIN = join(PACKAGE_DIR, 'bin', 'yuzu.js');
const V = loadFixture('crypto.json');
const SECRET = V.secret;

/**
 * Runs the real CLI.
 * @param {string[]} args
 * @param {Record<string, string>} [env]
 */
function run(args, env = {}) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('YUZU_')));
  return spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: { ...clean, ...env } });
}

/**
 * main() with captured output and fake modules.
 * @param {string[]} argv
 * @param {Record<string, string|undefined>} env
 * @param {Partial<import('../bin/yuzu.js').CliDeps>} [deps]
 */
async function cli(argv, env, deps = {}) {
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const err = [];
  const code = await main(argv, { env, out: (s) => out.push(s), err: (s) => err.push(s), deps });
  return { code, out, err };
}

/** Fakes for createYuzu, nodeRuntime, serve, smtpMailer and the database, recording calls. */
function fakes() {
  /** @type {any[]} */
  const calls = [];
  const app = {
    async install() {
      calls.push(['install']);
      return 5;
    },
    async scheduled(/** @type {any} */ opts) {
      calls.push(['scheduled', opts]);
      return { ok: true, crawl: 'skipped' };
    },
    async close() {
      calls.push(['close']);
    },
  };
  /** @type {Array<() => void>} */
  const timers = [];
  /** @type {Partial<import('../bin/yuzu.js').CliDeps>} */
  const deps = {
    createYuzu: async () => (options) => {
      calls.push(['createYuzu', options]);
      return app;
    },
    nodeRuntime: async () => () => ({ name: 'node' }),
    serve: async () => (a, options) => {
      calls.push(['serve', a === app, options]);
      return { close() {} };
    },
    smtpMailer: async () => (url) => ({ smtp: url }),
    database: async (url, prefix) => {
      calls.push(['database', url, prefix]);
      return { url, prefix, async close() { calls.push(['db-close']); } };
    },
    setInterval: (fn, ms) => {
      calls.push(['setInterval', ms]);
      timers.push(fn);
      return 0;
    },
    onSignal: (signal) => {
      calls.push(['signal', signal]);
    },
  };
  return { calls, deps, timers, app };
}

test('cli: secret prints 64 new hex characters (real process)', () => {
  const a = run(['secret']);
  const b = run(['secret']);
  assert.equal(a.status, 0);
  assert.match(a.stdout, /^[0-9a-f]{64}\n$/);
  assert.notEqual(a.stdout, b.stdout);
});

test('cli: setup-code --secret computes PHP\'s code from the secret alone (real process)', () => {
  const r = run(['setup-code', '--secret', SECRET]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), V.setup_code);
  assert.match(r.stdout.trim(), /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(run(['setup-code', `--secret=${SECRET}`]).stdout.trim(), V.setup_code);
  const short = run(['setup-code', '--secret', 'short']);
  assert.equal(short.status, 1);
  assert.match(short.stderr, /at least 32 characters/);
  assert.equal(short.stdout, '');
});

test('cli: help, unknown commands and options (real process)', () => {
  const none = run([]);
  assert.equal(none.status, 2);
  assert.match(none.stdout, /Usage: yuzu <command>/);
  for (const cmd of ['serve', 'install', 'setup-code', 'cron', 'secret']) {
    assert.ok(none.stdout.includes(cmd), cmd);
  }
  assert.equal(run(['help']).status, 0);
  const unknown = run(['frobnicate']);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /unknown command "frobnicate"/);
  const badOption = run(['secret', '--loud']);
  assert.equal(badOption.status, 1);
  assert.match(badOption.stderr, /unknown option --loud/);
});

test('cli: setup-code reads the secret and the database, and prints only while setup is needed', async () => {
  const f = fakes();
  /** @type {string|null} */
  let stored = null;
  f.deps.store = async () => /** @type {any} */ ({ setting: async () => stored });
  const env = { YUZU_DATABASE: 'mysql://u:p@db/yuzu', YUZU_SECRET: SECRET, YUZU_TABLE_PREFIX: 'site1_' };
  const first = await cli(['setup-code'], env, f.deps);
  assert.equal(first.code, 0);
  assert.deepEqual(first.out, [V.setup_code]);
  assert.deepEqual(f.calls.find((c) => c[0] === 'database'), ['database', 'mysql://u:p@db/yuzu', 'site1_']);
  assert.ok(f.calls.some((c) => c[0] === 'db-close'), 'the database is closed');

  stored = '$2y$10$abcdefghijklmnopqrstuuMFdJu9yVgmagVAIC24fOZkaFqd3s9JC';
  const done = await cli(['setup-code'], env, f.deps);
  assert.equal(done.code, 1);
  assert.deepEqual(done.out, [], 'the code is never printed once a password is set');
  assert.match(done.err.join('\n'), /setup is done/);

  f.deps.store = async () => /** @type {any} */ ({ setting: async () => { throw new Error('no such table: yuzu_settings'); } });
  const notInstalled = await cli(['setup-code'], env, f.deps);
  assert.equal(notInstalled.code, 1);
  assert.match(notInstalled.err.join('\n'), /run `yuzu install` first/);
  assert.ok(!notInstalled.err.join('\n').includes('no such table'), 'driver messages are not shown');

  const noDb = await cli(['setup-code'], { YUZU_SECRET: SECRET }, f.deps);
  assert.equal(noDb.code, 1);
  assert.match(noDb.err.join('\n'), /--secret/);
});

test('cli: install builds the app from the environment and creates the tables', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yuzu-cli-'));
  try {
    const configFile = join(dir, 'config.json');
    writeFileSync(configFile, JSON.stringify({ site: { name: 'From file', url: 'https://file.example' }, assistant: { name: 'Yuzu' } }));
    const f = fakes();
    const r = await cli(['install'], {
      YUZU_DATABASE: `sqlite:${join(dir, 'yuzu.sqlite')}`,
      YUZU_SECRET: SECRET,
      YUZU_CONFIG: configFile,
      YUZU_SITE_URL: 'https://acme.ae',
      YUZU_PUBLIC_PATH: '/chat/',
      YUZU_ADMIN_PATH: '/chat-admin/',
      YUZU_SMTP_URL: 'smtp://mail:25',
      YUZU_MAIL_FROM: 'yuzu@acme.ae',
    }, f.deps);
    assert.equal(r.code, 0, r.err.join('\n'));
    assert.deepEqual(r.out, ['Yuzu: tables are ready (schema version 5).']);
    const options = f.calls.find((c) => c[0] === 'createYuzu')[1];
    assert.equal(options.secret, SECRET);
    assert.deepEqual(options.runtime, { name: 'node' });
    assert.deepEqual(options.config, { site: { name: 'From file', url: 'https://acme.ae' }, assistant: { name: 'Yuzu' } });
    assert.equal(options.publicPath, '/chat/');
    assert.equal(options.adminPath, '/chat-admin/');
    assert.deepEqual(options.mailer, { smtp: 'smtp://mail:25' });
    assert.equal(options.mailFrom, 'yuzu@acme.ae');
    assert.equal(options.dev, false);
    assert.deepEqual(f.calls.map((c) => c[0]).filter((n) => n !== 'database'), ['createYuzu', 'install', 'close']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cli: cron runs scheduled() once with --budget and --no-crawl, and prints the report', async () => {
  const env = { YUZU_DATABASE: 'postgres://u@h/db', YUZU_SECRET: SECRET };
  const f = fakes();
  const r = await cli(['cron', '--budget', '30', '--no-crawl'], env, f.deps);
  assert.equal(r.code, 0);
  assert.deepEqual(f.calls.find((c) => c[0] === 'scheduled')[1], { budgetSeconds: 30, crawl: false });
  assert.deepEqual(JSON.parse(r.out[0]), { ok: true, crawl: 'skipped' });

  const g = fakes();
  await cli(['cron'], env, g.deps);
  assert.deepEqual(g.calls.find((c) => c[0] === 'scheduled')[1], { budgetSeconds: CRON_BUDGET_SECONDS, crawl: true });

  for (const bad of [['--budget', '0'], ['--budget', 'x'], ['--budget'], ['--crawl']]) {
    const res = await cli(['cron', ...bad], env, fakes().deps);
    assert.equal(res.code, 1, bad.join(' '));
  }
});

test('cli: serve installs, listens with the proxy settings and runs scheduled() every 10 minutes', async () => {
  const f = fakes();
  const r = await cli(['serve', '--port', '9090', '--host', '127.0.0.1'], {
    YUZU_DATABASE: 'mysql://u:p@db/yuzu',
    YUZU_SECRET: SECRET,
    YUZU_TRUST_PROXY: '1',
    YUZU_IP_HEADER: 'cf-connecting-ip',
  }, f.deps);
  assert.equal(r.code, 0, r.err.join('\n'));
  const names = f.calls.map((c) => c[0]);
  assert.ok(names.indexOf('install') < names.indexOf('serve'), 'install before serving');
  const serve = f.calls.find((c) => c[0] === 'serve');
  assert.equal(serve[1], true, 'the app is served');
  assert.deepEqual(serve[2], { port: 9090, host: '127.0.0.1', trustProxy: true, ipHeader: 'cf-connecting-ip' });
  assert.deepEqual(f.calls.find((c) => c[0] === 'setInterval'), ['setInterval', CRON_EVERY_MS]);
  assert.equal(CRON_EVERY_MS, 600_000);
  assert.deepEqual(f.calls.filter((c) => c[0] === 'signal').map((c) => c[1]), ['SIGTERM', 'SIGINT']);
  f.timers[0]();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(f.calls.find((c) => c[0] === 'scheduled')[1], { budgetSeconds: 50 });

  const g = fakes();
  await cli(['serve'], { YUZU_DATABASE: 'mysql://u:p@db/yuzu', YUZU_SECRET: SECRET, YUZU_PORT: '8181' }, g.deps);
  assert.deepEqual(g.calls.find((c) => c[0] === 'serve')[2], { port: 8181, host: '0.0.0.0', trustProxy: false });
  const h = fakes();
  await cli(['serve'], { YUZU_DATABASE: 'mysql://u:p@db/yuzu', YUZU_SECRET: SECRET }, h.deps);
  assert.equal(h.calls.find((c) => c[0] === 'serve')[2].port, 8080);
  assert.equal((await cli(['serve', '--port', '70000'], { YUZU_DATABASE: 'mysql://u:p@db/yuzu', YUZU_SECRET: SECRET }, fakes().deps)).code, 1);
});

test('cli: serve creates the SQLite install\'s secret file once; other commands only read it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yuzu-cli-'));
  try {
    const env = { YUZU_DATABASE: `sqlite:${join(dir, 'data', 'yuzu.sqlite')}` };
    const file = join(dir, 'data', 'secret');
    const missing = await cli(['install'], env, fakes().deps);
    assert.equal(missing.code, 1);
    assert.match(missing.err.join('\n'), /no secret/);
    assert.equal(existsSync(file), false, 'install does not create it');

    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(dir, 'data'));
    const f = fakes();
    const first = await cli(['serve'], env, f.deps);
    assert.equal(first.code, 0, first.err.join('\n'));
    const secret = readFileSync(file, 'utf8').trim();
    assert.match(secret, /^[0-9a-f]{64}$/);
    assert.match(first.err.join('\n'), /created a new install secret/);
    assert.ok(!first.err.join('\n').includes(secret), 'the secret itself is never printed');
    assert.equal(f.calls.find((c) => c[0] === 'createYuzu')[1].secret, secret);

    const second = await cli(['serve'], env, fakes().deps);
    assert.ok(!second.err.join('\n').includes('created'), 'said once');
    const code = await cli(['setup-code'], env, { ...fakes().deps, store: async () => /** @type {any} */ ({ setting: async () => null }) });
    assert.equal(code.code, 0);
    assert.match(code.out[0], /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cli: YUZU_SECRET_FILE, short secrets and YUZU_DEV in production', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yuzu-cli-'));
  try {
    const file = join(dir, 'secret.txt');
    writeFileSync(file, `  ${SECRET}\n`);
    assert.equal(resolveSecret({ YUZU_SECRET_FILE: file }, false, () => {}), SECRET);
    assert.throws(() => resolveSecret({ YUZU_SECRET_FILE: join(dir, 'nope') }, false, () => {}), /cannot read YUZU_SECRET_FILE/);
    assert.throws(() => resolveSecret({ YUZU_SECRET: 'short' }, false, () => {}), /at least 32/);
    assert.throws(() => resolveSecret({ YUZU_DATABASE: 'mysql://h/db' }, true, () => {}), /set YUZU_SECRET/);
    assert.equal(resolveSecret({ YUZU_SECRET: SECRET, YUZU_SECRET_FILE: file }, false, () => {}), SECRET, 'YUZU_SECRET wins');

    const env = { YUZU_DATABASE: 'mysql://u:p@db/yuzu', YUZU_SECRET: SECRET, YUZU_DEV: '1' };
    const refused = await cli(['install'], { ...env, NODE_ENV: 'production' }, fakes().deps);
    assert.equal(refused.code, 1);
    assert.match(refused.err.join('\n'), /YUZU_DEV=1 is refused when NODE_ENV=production/);
    const f = fakes();
    assert.equal((await cli(['install'], env, f.deps)).code, 0);
    assert.equal(f.calls.find((c) => c[0] === 'createYuzu')[1].dev, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cli: database URLs, options and host config parsing', () => {
  assert.deepEqual(databaseKind('sqlite::memory:'), { driver: 'sqlite', file: ':memory:' });
  assert.equal(databaseKind('sqlite:/data/yuzu.sqlite').driver, 'sqlite');
  assert.match(/** @type {any} */ (databaseKind('sqlite:///data/yuzu.sqlite')).file, /data[\\/]yuzu\.sqlite$/);
  assert.equal(databaseKind('mysql://u:p@h:3306/db').driver, 'mysql');
  assert.equal(databaseKind('mariadb://u@h/db').driver, 'mysql');
  assert.equal(databaseKind('postgres://u@h/db').driver, 'postgres');
  assert.equal(databaseKind('postgresql://u@h/db').driver, 'postgres');
  assert.throws(() => databaseKind('mongodb://h/db'), /must start with/);
  assert.throws(() => databaseKind('sqlite:'), /needs a file/);

  assert.deepEqual(parseOptions(['--port', '1', '--host=::', '--no-crawl'], ['port', 'host'], ['no-crawl']), { port: '1', host: '::', 'no-crawl': true });
  assert.throws(() => parseOptions(['extra'], [], []), /unexpected argument/);
  assert.throws(() => parseOptions(['--port'], ['port'], []), /needs a value/);

  assert.deepEqual(hostConfig({}), {});
  assert.deepEqual(hostConfig({ YUZU_SITE_NAME: 'Acme' }), { site: { name: 'Acme' } });
  const dir = mkdtempSync(join(tmpdir(), 'yuzu-cli-'));
  try {
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, '[1, 2]');
    assert.throws(() => hostConfig({ YUZU_CONFIG: bad }), /JSON object/);
    writeFileSync(bad, '{ nope');
    assert.throws(() => hostConfig({ YUZU_CONFIG: bad }), /not a readable JSON file/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cli: commands that need packages not built yet say so plainly (real process)', () => {
  const missing = ['src/index.js', 'src/runtime/node/index.js'].filter((p) => !existsSync(join(PACKAGE_DIR, p)));
  if (missing.length === 0) {
    return; // N5 and N7 have landed; their own tests cover the wiring
  }
  const r = run(['install'], { YUZU_DATABASE: 'sqlite::memory:', YUZU_SECRET: SECRET });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /this command needs .* which this install does not have yet/);
  assert.ok(!r.stderr.includes('    at '), 'no stack trace');
});

test('cli: the package declares the bin', () => {
  const pkg = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8'));
  assert.equal(pkg.bin.yuzu, './bin/yuzu.js');
  assert.ok(readFileSync(BIN, 'utf8').startsWith('#!/usr/bin/env node\n'));
  assert.equal(execFileSync(process.execPath, [BIN, 'secret'], { encoding: 'utf8' }).trim().length, 64);
});
