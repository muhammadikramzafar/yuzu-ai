#!/usr/bin/env node
// @ts-check
/**
 * The Yuzu command line (spec/v0.3.md 15.2). Node only.
 *
 *   npx yuzu serve [--port 8080] [--host 0.0.0.0]   start the node:http server (Docker entrypoint)
 *   npx yuzu install                                create or upgrade the tables
 *   npx yuzu setup-code [--secret <hex>]            print the admin setup code (only while setup is needed;
 *                                                   with --secret: computed from the secret alone, no database)
 *   npx yuzu cron [--budget 50] [--no-crawl]        one scheduled() run
 *   npx yuzu secret                                 print a new 64-hex secret
 *
 * Configuration comes from the environment: YUZU_SECRET or YUZU_SECRET_FILE; YUZU_DATABASE
 * (sqlite:/data/yuzu.sqlite, mysql://user:pass@host:3306/db, postgres://…); YUZU_TABLE_PREFIX;
 * YUZU_CONFIG (a JSON file of host config) or YUZU_SITE_URL and YUZU_SITE_NAME; YUZU_PUBLIC_PATH,
 * YUZU_ADMIN_PATH; YUZU_TRUST_PROXY=1 or YUZU_IP_HEADER; YUZU_SMTP_URL, YUZU_MAIL_FROM; YUZU_PORT,
 * YUZU_HOST; YUZU_DEV=1 (refused when NODE_ENV=production). Provider keys (YUZU_<PROVIDER>_<FIELD>)
 * are read by the core itself.
 *
 * Without YUZU_SECRET or YUZU_SECRET_FILE, a SQLite install keeps its secret in a file named
 * "secret" next to the database: `serve` creates it (mode 0600) on first start and says so once.
 *
 * The modules this file loads are imported lazily, so `secret` and `setup-code --secret` work on
 * their own: createYuzu (package N5), nodeRuntime, serve and smtpMailer (N7), the drivers and
 * Store (N2).
 */

import { readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Crypto } from '../src/support/crypto.js';
import { PasswordAuth } from '../src/admin/password-auth.js';

/** Minutes between two scheduled() runs while serving (spec 17.1: every 10 minutes, 50 s budget). */
export const CRON_EVERY_MS = 10 * 60 * 1000;
export const CRON_BUDGET_SECONDS = 50;

const USAGE = `Usage: yuzu <command> [options]

Commands:
  serve [--port 8080] [--host 0.0.0.0]   start the HTTP server (runs install, then serves; scheduled tasks every 10 minutes)
  install                                create or upgrade the tables
  setup-code [--secret <hex>]            print the admin setup code (only while setup is needed)
  cron [--budget 50] [--no-crawl]        one scheduled run, printed as JSON
  secret                                 print a new 64-hex secret

Environment: YUZU_SECRET or YUZU_SECRET_FILE, YUZU_DATABASE (sqlite:/path, mysql://…, postgres://…),
YUZU_TABLE_PREFIX, YUZU_CONFIG or YUZU_SITE_URL and YUZU_SITE_NAME, YUZU_PUBLIC_PATH, YUZU_ADMIN_PATH,
YUZU_TRUST_PROXY=1 or YUZU_IP_HEADER, YUZU_SMTP_URL, YUZU_MAIL_FROM, YUZU_PORT, YUZU_HOST, YUZU_DEV=1.
`;

/** A user-facing error: printed without a stack trace, exit code 1. */
export class CliError extends Error {}

/**
 * Imports a module of this package by its path relative to this file, with a clear message when it
 * doesn't exist yet.
 * @param {string} path e.g. '../src/index.js'
 * @param {string} what what the command needs it for
 * @returns {Promise<any>}
 */
async function load(path, what) {
  const url = new URL(path, import.meta.url);
  if (!existsSync(fileURLToPath(url))) {
    throw new CliError(`Yuzu: this command needs ${what} (${path.replace('../', '')}), which this install does not have yet`);
  }
  return import(url.href);
}

/**
 * The modules the commands use. Tests replace them.
 * @typedef {object} CliDeps
 * @property {() => Promise<(options: Record<string, unknown>) => any>} createYuzu
 * @property {() => Promise<(options?: Record<string, unknown>) => any>} nodeRuntime
 * @property {() => Promise<(app: any, options: Record<string, unknown>) => any>} serve
 * @property {() => Promise<(url: string) => any>} smtpMailer
 * @property {(url: string, prefix: string|undefined) => Promise<any>} database
 * @property {(database: any) => Promise<import('../src/admin/password-auth.js').AuthStore>} store
 * @property {(fn: () => void, ms: number) => unknown} setInterval
 * @property {(signal: string, fn: () => void) => void} onSignal
 */

/** @type {CliDeps} */
const defaultDeps = {
  createYuzu: async () => (await load('../src/index.js', 'createYuzu')).createYuzu,
  nodeRuntime: async () => (await load('../src/runtime/node/index.js', 'the Node runtime')).nodeRuntime,
  serve: async () => (await load('../src/adapters/http.js', 'the node:http adapter')).serve,
  smtpMailer: async () => (await load('../src/runtime/node/mail.js', 'the SMTP mailer')).smtpMailer,
  database: (url, prefix) => openDatabase(url, prefix),
  store: async (database) => new (await load('../src/store/store.js', 'the Store')).Store(database),
  setInterval: (fn, ms) => setInterval(fn, ms),
  onSignal: (signal, fn) => {
    process.once(signal, fn);
  },
};

/**
 * Opens YUZU_DATABASE with N2's drivers.
 * @param {string} url
 * @param {string|undefined} prefix
 * @returns {Promise<any>}
 */
async function openDatabase(url, prefix) {
  const opts = prefix === undefined ? {} : { prefix };
  const kind = databaseKind(url);
  if (kind.driver === 'sqlite') {
    return (await load('../src/runtime/node/sqlite.js', 'the SQLite driver')).sqlite(kind.file, opts);
  }
  if (kind.driver === 'mysql') {
    return (await load('../src/runtime/node/mysql.js', 'the MySQL driver')).mysql(url, opts);
  }
  return (await load('../src/runtime/node/postgres.js', 'the Postgres driver')).postgres(url, opts);
}

/**
 * The driver for a YUZU_DATABASE value.
 * @param {string} url
 * @returns {{ driver: 'sqlite', file: string } | { driver: 'mysql'|'postgres' }}
 */
export function databaseKind(url) {
  if (/^sqlite:/i.test(url)) {
    const file = url.slice('sqlite:'.length).replace(/^\/\/(?=\/)/, '');
    if (file === '') {
      throw new CliError('Yuzu: YUZU_DATABASE=sqlite: needs a file, e.g. sqlite:/data/yuzu.sqlite');
    }
    return { driver: 'sqlite', file: file === ':memory:' ? file : resolve(file) };
  }
  if (/^(mysql|mariadb):\/\//i.test(url)) {
    return { driver: 'mysql' };
  }
  if (/^postgres(ql)?:\/\//i.test(url)) {
    return { driver: 'postgres' };
  }
  throw new CliError('Yuzu: YUZU_DATABASE must start with sqlite:, mysql:// or postgres://');
}

/**
 * Parses `--name value`, `--name=value` and `--flag`.
 * @param {string[]} args
 * @param {string[]} valued options that take a value
 * @param {string[]} flags options without a value
 * @returns {Record<string, string|true>}
 */
export function parseOptions(args, valued, flags) {
  /** @type {Record<string, string|true>} */
  const out = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const m = /^--([a-z-]+)(?:=(.*))?$/s.exec(arg);
    if (m === null) {
      throw new CliError(`Yuzu: unexpected argument ${JSON.stringify(arg)}`);
    }
    const [, name, inline] = m;
    if (flags.includes(name) && inline === undefined) {
      out[name] = true;
    } else if (valued.includes(name)) {
      const value = inline ?? args[++i];
      if (value === undefined) {
        throw new CliError(`Yuzu: --${name} needs a value`);
      }
      out[name] = value;
    } else {
      throw new CliError(`Yuzu: unknown option --${name}`);
    }
  }
  return out;
}

/**
 * An integer option in [min, max].
 * @param {string|true|undefined} value
 * @param {number} fallback
 * @param {string} name
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function intOption(value, fallback, name, min, max) {
  if (value === undefined) {
    return fallback;
  }
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new CliError(`Yuzu: ${name} must be a whole number from ${min} to ${max}`);
  }
  return n;
}

/**
 * @typedef {object} CliIo
 * @property {Readonly<Record<string, string|undefined>>} [env]
 * @property {(s: string) => void} [out]
 * @property {(s: string) => void} [err]
 * @property {Partial<CliDeps>} [deps]
 */

/**
 * The install secret: YUZU_SECRET, YUZU_SECRET_FILE, or (SQLite only) the "secret" file next to the
 * database, which `create` makes when it is missing.
 * @param {Readonly<Record<string, string|undefined>>} env
 * @param {boolean} create
 * @param {(s: string) => void} err
 * @returns {string}
 */
export function resolveSecret(env, create, err) {
  let secret;
  if (env.YUZU_SECRET) {
    secret = env.YUZU_SECRET;
  } else if (env.YUZU_SECRET_FILE) {
    try {
      secret = readFileSync(env.YUZU_SECRET_FILE, 'utf8').trim();
    } catch {
      throw new CliError(`Yuzu: cannot read YUZU_SECRET_FILE (${env.YUZU_SECRET_FILE})`);
    }
  } else {
    const kind = env.YUZU_DATABASE ? databaseKind(env.YUZU_DATABASE) : null;
    if (kind === null || kind.driver !== 'sqlite' || kind.file === ':memory:') {
      throw new CliError('Yuzu: set YUZU_SECRET (or YUZU_SECRET_FILE) to the install secret; `yuzu secret` makes one');
    }
    const file = join(dirname(kind.file), 'secret');
    if (existsSync(file)) {
      secret = readFileSync(file, 'utf8').trim();
    } else if (create) {
      secret = Crypto.generateSecret();
      writeFileSync(file, secret + '\n', { mode: 0o600, flag: 'wx' });
      err(`Yuzu: created a new install secret in ${file}. Back it up: it lives next to the database, and without it the stored keys and the admin password can't be used.`);
    } else {
      throw new CliError(`Yuzu: no secret: set YUZU_SECRET or YUZU_SECRET_FILE (no ${file} yet; \`yuzu serve\` creates it)`);
    }
  }
  if (new TextEncoder().encode(secret).length < 32) {
    throw new CliError('Yuzu: the secret must be at least 32 characters (use `yuzu secret`)');
  }
  return secret;
}

/**
 * Host config from YUZU_CONFIG (a JSON file), with YUZU_SITE_URL and YUZU_SITE_NAME on top.
 * @param {Readonly<Record<string, string|undefined>>} env
 * @returns {Record<string, any>}
 */
export function hostConfig(env) {
  /** @type {Record<string, any>} */
  let config = {};
  if (env.YUZU_CONFIG) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(env.YUZU_CONFIG, 'utf8'));
    } catch (e) {
      throw new CliError(`Yuzu: YUZU_CONFIG (${env.YUZU_CONFIG}) is not a readable JSON file`);
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new CliError('Yuzu: YUZU_CONFIG must hold a JSON object');
    }
    config = parsed;
  }
  if (env.YUZU_SITE_URL || env.YUZU_SITE_NAME) {
    const site = config.site !== null && typeof config.site === 'object' && !Array.isArray(config.site) ? { ...config.site } : {};
    if (env.YUZU_SITE_URL) {
      site.url = env.YUZU_SITE_URL;
    }
    if (env.YUZU_SITE_NAME) {
      site.name = env.YUZU_SITE_NAME;
    }
    config = { ...config, site };
  }
  return config;
}

/**
 * The createYuzu() options from the environment (spec 14.1 and 15.2).
 * @param {Readonly<Record<string, string|undefined>>} env
 * @param {CliDeps} deps
 * @param {boolean} createSecret
 * @param {(s: string) => void} err
 * @returns {Promise<Record<string, unknown>>}
 */
async function appOptions(env, deps, createSecret, err) {
  if (env.YUZU_DEV === '1' && env.NODE_ENV === 'production') {
    throw new CliError('Yuzu: YUZU_DEV=1 is refused when NODE_ENV=production');
  }
  const url = env.YUZU_DATABASE;
  if (!url) {
    throw new CliError('Yuzu: set YUZU_DATABASE (e.g. sqlite:/data/yuzu.sqlite)');
  }
  databaseKind(url);
  const secret = resolveSecret(env, createSecret, err);
  const config = hostConfig(env);
  const runtime = (await deps.nodeRuntime())();
  const database = await deps.database(url, env.YUZU_TABLE_PREFIX);
  /** @type {Record<string, unknown>} */
  const options = { secret, database, runtime, config, dev: env.YUZU_DEV === '1' };
  if (env.YUZU_PUBLIC_PATH) {
    options.publicPath = env.YUZU_PUBLIC_PATH;
  }
  if (env.YUZU_ADMIN_PATH) {
    options.adminPath = env.YUZU_ADMIN_PATH;
  }
  if (env.YUZU_SMTP_URL) {
    options.mailer = (await deps.smtpMailer())(env.YUZU_SMTP_URL);
  }
  if (env.YUZU_MAIL_FROM) {
    options.mailFrom = env.YUZU_MAIL_FROM;
  }
  return options;
}

/**
 * Runs one command. Returns the exit code (0 ok, 1 error, 2 usage); `serve` resolves once the
 * server listens and keeps the process alive.
 * @param {string[]} argv the arguments after `yuzu`
 * @param {CliIo} [io]
 * @returns {Promise<number>}
 */
export async function main(argv, io = {}) {
  const env = io.env ?? process.env;
  const out = io.out ?? ((s) => process.stdout.write(s + '\n'));
  const err = io.err ?? ((s) => process.stderr.write(s + '\n'));
  /** @type {CliDeps} */
  const deps = { ...defaultDeps, ...(io.deps ?? {}) };
  const [command, ...rest] = argv;
  try {
    switch (command) {
      case 'secret': {
        parseOptions(rest, [], []);
        out(Crypto.generateSecret());
        return 0;
      }
      case 'setup-code': {
        const opts = parseOptions(rest, ['secret'], []);
        if (typeof opts.secret === 'string') {
          // For a Worker: the code depends only on the secret, so no database is needed
          if (new TextEncoder().encode(opts.secret).length < 32) {
            throw new CliError('Yuzu: the secret must be at least 32 characters');
          }
          out(await (await Crypto.create(opts.secret)).setupCode());
          return 0;
        }
        const url = env.YUZU_DATABASE;
        if (!url) {
          throw new CliError('Yuzu: set YUZU_DATABASE, or pass --secret <hex> to compute the code from the secret alone');
        }
        databaseKind(url);
        const crypto = await Crypto.create(resolveSecret(env, false, err));
        const database = await deps.database(url, env.YUZU_TABLE_PREFIX);
        try {
          let needed;
          try {
            needed = await new PasswordAuth(await deps.store(database), crypto).setupNeeded();
          } catch (e) {
            if (e instanceof CliError) {
              throw e;
            }
            throw new CliError('Yuzu: cannot read the admin password setting (run `yuzu install` first?)');
          }
          if (!needed) {
            err('Yuzu: setup is done: the admin panel already has a password. Log in with it.');
            return 1;
          }
          out(await crypto.setupCode());
          return 0;
        } finally {
          await database?.close?.();
        }
      }
      case 'install': {
        parseOptions(rest, [], []);
        const app = (await deps.createYuzu())(await appOptions(env, deps, false, err));
        try {
          const version = await app.install();
          out(`Yuzu: tables are ready (schema version ${version}).`);
        } finally {
          await app.close?.();
        }
        return 0;
      }
      case 'cron': {
        const opts = parseOptions(rest, ['budget'], ['no-crawl']);
        const budgetSeconds = intOption(opts.budget, CRON_BUDGET_SECONDS, '--budget', 1, 3600);
        const app = (await deps.createYuzu())(await appOptions(env, deps, false, err));
        try {
          const report = await app.scheduled({ budgetSeconds, crawl: opts['no-crawl'] !== true });
          out(JSON.stringify(report));
        } finally {
          await app.close?.();
        }
        return 0;
      }
      case 'serve': {
        const opts = parseOptions(rest, ['port', 'host'], []);
        const port = intOption(opts.port ?? env.YUZU_PORT, 8080, '--port', 0, 65535);
        const host = typeof opts.host === 'string' ? opts.host : env.YUZU_HOST || '0.0.0.0';
        const app = (await deps.createYuzu())(await appOptions(env, deps, true, err));
        await app.install();
        /** @type {Record<string, unknown>} */
        const listen = { port, host, trustProxy: env.YUZU_TRUST_PROXY === '1' };
        if (env.YUZU_IP_HEADER) {
          listen.ipHeader = env.YUZU_IP_HEADER;
        }
        const server = await (await deps.serve())(app, listen);
        let running = false;
        const timer = deps.setInterval(() => {
          if (running) {
            return;
          }
          running = true;
          Promise.resolve()
            .then(() => app.scheduled({ budgetSeconds: CRON_BUDGET_SECONDS }))
            .catch((/** @type {unknown} */ e) => err(`Yuzu: scheduled run failed (${e instanceof Error ? e.constructor.name : 'error'})`))
            .finally(() => {
              running = false;
            });
        }, CRON_EVERY_MS);
        /** @type {any} */ (timer)?.unref?.();
        const stop = () => {
          clearInterval(/** @type {any} */ (timer));
          Promise.resolve(server?.close?.())
            .then(() => app.close?.())
            .finally(() => process.exit(0));
        };
        deps.onSignal('SIGTERM', stop);
        deps.onSignal('SIGINT', stop);
        err(`Yuzu: listening on http://${host.includes(':') ? `[${host}]` : host}:${port}/`);
        return 0;
      }
      case undefined:
      case 'help':
      case '--help':
      case '-h':
        out(USAGE);
        return command === undefined ? 2 : 0;
      default:
        err(`Yuzu: unknown command ${JSON.stringify(command)}\n\n${USAGE}`);
        return 2;
    }
  } catch (e) {
    if (e instanceof CliError) {
      err(e.message);
      return 1;
    }
    throw e;
  }
}

/** True when this file is the program (also through npm's bin link), not imported by a test. */
function invokedDirectly() {
  try {
    return process.argv[1] !== undefined && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

const invoked = invokedDirectly();
if (invoked) {
  main(process.argv.slice(2)).then(
    (code) => {
      if (code !== 0 || process.argv[2] !== 'serve') {
        process.exitCode = code;
      }
    },
    (e) => {
      process.stderr.write(`Yuzu: ${e instanceof Error ? e.message : String(e)}\n`);
      process.exitCode = 1;
    },
  );
}
