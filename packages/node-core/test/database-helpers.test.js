// @ts-check
// store/database.js helpers (package F) and the temporary SQLite Database of test/support.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  bindParams, checkPrefix, columnsOf, dbNow, expandTables, memoryLock, questionToDollar, sqlHasQuestionInLiteral, sqlInt,
} from '../src/store/database.js';
import { InvalidArgumentError } from '../src/support/errors.js';
import { PACKAGE_DIR, tempSqlite } from './support.js';

test('prefix and name checks follow PHP', () => {
  assert.equal(checkPrefix(''), '');
  assert.equal(checkPrefix('t1a2b3c4d_'), 't1a2b3c4d_');
  assert.throws(() => checkPrefix('bad-prefix'), InvalidArgumentError);
  assert.throws(() => checkPrefix('x'.repeat(33)), InvalidArgumentError);
  assert.deepEqual(columnsOf('settings', { name: 'a', value: 'b' }), ['name', 'value']);
  assert.throws(() => columnsOf('settings; DROP', { name: 'a' }), InvalidArgumentError);
  assert.throws(() => columnsOf('settings', { 'value)': 'a' }), InvalidArgumentError);
  assert.throws(() => columnsOf('Settings', { name: 'a' }), InvalidArgumentError);
});

test('table expansion and Postgres placeholders', () => {
  assert.equal(expandTables('SELECT * FROM {settings} s JOIN {ai_holds} h', 'yuzu_'), 'SELECT * FROM yuzu_settings s JOIN yuzu_ai_holds h');
  assert.equal(expandTables('{Bad} {a1}', 'p_'), '{Bad} {a1}');
  assert.equal(questionToDollar('a = ? AND b IN (?, ?)'), 'a = $1 AND b IN ($2, $3)');
  assert.equal(sqlHasQuestionInLiteral("WHERE a = ? AND b = 'x'"), false);
  assert.equal(sqlHasQuestionInLiteral("WHERE a = 'what?'"), true);
  assert.equal(sqlHasQuestionInLiteral("WHERE a = 'it''s' AND b = ?"), false);
});

test('parameters: numbers stay numbers, BigInt refused', () => {
  assert.deepEqual(bindParams([1, 'a', null, undefined, true, false, 2.5]), [1, 'a', null, null, 1, 0, 2.5]);
  assert.throws(() => bindParams([10n]), InvalidArgumentError);
  assert.throws(() => bindParams([NaN]), InvalidArgumentError);
  assert.throws(() => bindParams([{}]), InvalidArgumentError);
  assert.equal(sqlInt(-5), '0');
  assert.equal(sqlInt(20.9), '20');
  assert.equal(dbNow(Date.UTC(2026, 11, 8, 1, 2, 3), 60), '2026-12-08 01:03:03');
});

test('memoryLock runs holders one at a time, in order', async () => {
  const lock = memoryLock();
  /** @type {string[]} */
  const log = [];
  const slow = lock.run(async () => {
    log.push('a start');
    await new Promise((r) => setTimeout(r, 20));
    log.push('a end');
  });
  const fast = lock.run(() => { log.push('b'); return 2; });
  const failing = lock.run(() => { throw new Error('x'); });
  const after = lock.run(() => 'ok');
  await slow;
  assert.equal(await fast, 2);
  await assert.rejects(failing);
  assert.equal(await after, 'ok');
  assert.deepEqual(log, ['a start', 'a end', 'b']);
  assert.equal(lock.busy(), false);
});

test('no SQL string in src/ has a ? inside a string literal', () => {
  /** @param {string} dir @returns {string[]} */
  const walk = (dir) => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.js') ? [p] : [];
  });
  for (const file of walk(join(PACKAGE_DIR, 'src'))) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/(['"`])((?:SELECT|INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER)\b(?:(?!\1)[\s\S])*)\1/g)) {
      assert.equal(sqlHasQuestionInLiteral(m[2]), false, `${file}: ${m[2]}`);
    }
  }
});

test('tempSqlite: run, one, all, value, insert, insertIgnore, replace', async () => {
  const db = tempSqlite();
  try {
    await db.run('CREATE TABLE {settings} (name TEXT PRIMARY KEY, value TEXT NOT NULL, encrypted INTEGER NOT NULL DEFAULT 0)');
    await db.run('CREATE TABLE {facts} (id INTEGER PRIMARY KEY AUTOINCREMENT, fact TEXT)');
    assert.equal(await db.insert('facts', { fact: 'a' }), 1);
    assert.equal(await db.insert('facts', { fact: 'b' }), 2);
    assert.equal(await db.insertIgnore('settings', { name: 'x', value: '1' }), true);
    assert.equal(await db.insertIgnore('settings', { name: 'x', value: '2' }), false);
    await db.replace('settings', { name: 'x', value: '3', encrypted: 1 });
    assert.deepEqual({ ...(await db.one('SELECT name, value, encrypted FROM {settings} WHERE name = ?', ['x'])) }, { name: 'x', value: '3', encrypted: 1 });
    assert.equal(await db.value('SELECT COUNT(*) FROM {facts}'), 2);
    assert.equal(await db.one('SELECT * FROM {facts} WHERE id = ?', [9]), null);
    assert.equal(await db.value('SELECT fact FROM {facts} WHERE id = ?', [9]), null);
    assert.equal((await db.all('SELECT * FROM {facts} ORDER BY id')).length, 2);
    assert.deepEqual(await db.run('UPDATE {facts} SET fact = ? WHERE id > ?', ['z', 0]), { changes: 2, lastId: 2 });
    // numbers are bound as numbers: '10' > 9 compares as text in SQLite, 10 > 9 as numbers
    assert.equal(await db.value('SELECT ? > 9', [10]), 1);
  } finally {
    await db.close();
  }
});

test('tempSqlite: transactions roll back, savepoints nest, batch is atomic', async () => {
  const db = tempSqlite();
  try {
    await db.run('CREATE TABLE {facts} (id INTEGER PRIMARY KEY AUTOINCREMENT, fact TEXT UNIQUE)');
    await assert.rejects(db.transaction(async (tx) => {
      await tx.insert('facts', { fact: 'lost' });
      throw new Error('boom');
    }));
    assert.equal(await db.value('SELECT COUNT(*) FROM {facts}'), 0);
    await db.transaction(async (tx) => {
      await tx.insert('facts', { fact: 'kept' });
      await assert.rejects(tx.transaction(async (inner) => {
        await inner.insert('facts', { fact: 'inner' });
        throw new Error('inner');
      }));
    });
    assert.deepEqual((await db.all('SELECT fact FROM {facts}')).map((r) => r.fact), ['kept']);
    await assert.rejects(db.batch([
      { sql: 'INSERT INTO {facts} (fact) VALUES (?)', params: ['one'] },
      { sql: 'INSERT INTO {facts} (fact) VALUES (?)', params: ['kept'] },
    ]));
    assert.equal(await db.value('SELECT COUNT(*) FROM {facts}'), 1);
    const res = await db.batch([
      { sql: 'INSERT INTO {facts} (fact) VALUES (?)', params: ['two'] },
      { sql: 'INSERT INTO {facts} (fact) SELECT ? WHERE changes() = 0 RETURNING id', params: ['three'] },
    ]);
    assert.equal(res[0].changes, 1);
    assert.deepEqual(res[1].rows, [], 'changes() inside a batch sees the previous statement');
  } finally {
    await db.close();
  }
});
