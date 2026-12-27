const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createDatabase } = require('../src/config/database');
const createPosts = require('../src/models/Post');
const { checkSensitive, loadWords } = require('../src/middleware/contentFilter');
const createRateLimiter = require('../src/middleware/rateLimiter');
const errorHandler = require('../src/middleware/errorHandler');

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '724-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dbPath: path.join(dir, 'tmp.db'), importFile: path.join(dir, 'data.json') };
}

test('normalized text and ASCII boundaries, non-string safety, mandatory dictionary', t => {
  for (const value of ['smart small SMS smile esm wasm prisma dismiss', 'shirt', 1, null, {}, []]) {
    assert.equal(checkSensitive(value), null);
  }
  for (const value of ['sm!', 'S - M', 'f\u200buck', 'ＦＵＣＫ', '色 🦞 . 情', 'kill yourself']) {
    assert.ok(checkSensitive(value));
  }
  const { importFile } = temp(t);
  assert.throws(() => loadWords(importFile), /ENOENT/);
  fs.writeFileSync(importFile, '  \n');
  assert.throws(() => loadWords(importFile), /Empty/);
});

test('limiter uses LRU, reset headers, expiry and disposal', t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000 });
  const limiter = createRateLimiter({ windowMs: 2000, maxRequests: 2, maxEntries: 2 });
  function hit(ip) {
    const res = {
      headers: {},
      set(key, value) {
        if (typeof key === 'string') this.headers[key] = value;
        else Object.assign(this.headers, key);
        return this;
      },
      status(code) { this.code = code; return this; },
      json(data) { this.data = data; },
    };
    limiter({ ip, socket: { remoteAddress: 'local' } }, res, () => { res.code = 200; });
    return res;
  }
  assert.equal(hit('a').headers['RateLimit-Remaining'], '1');
  hit('b');
  hit('b');
  hit('a');
  hit('c');
  const blocked = hit('a');
  assert.equal(blocked.code, 429);
  assert.equal(blocked.headers['Retry-After'], '2');
  assert.equal(hit('b').code, 200);
  hit();
  hit();
  assert.equal(hit().code, 429);
  t.mock.timers.tick(2001);
  assert.equal(hit().headers['RateLimit-Remaining'], '1');
  limiter.destroy();
});

test('error mapping handles extended codes and redacts internal details', t => {
  t.mock.method(console, 'error', () => {});
  for (const [err, status] of [[{ code: 'SQLITE_CONSTRAINT_FOREIGNKEY' }, 400],
    [{ code: 'SQLITE_BUSY' }, 503], [{ statusCode: 413 }, 413], [new Error('secret'), 500]]) {
    errorHandler(err, {}, {
      status(code) { assert.equal(code, status); return this; },
      json(data) { assert.doesNotMatch(data.error, /secret|SQLITE|at /); },
    }, assert.fail);
  }
  const error = new Error();
  errorHandler(error, {}, { headersSent: true }, e => assert.equal(e, error));
});

test('pagination uses two reads including comments, deterministic ties and literal search', t => {
  const db = createDatabase({ dbPath: ':memory:', importFile: '' });
  t.after(() => db.close());
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1);
  assert.equal(db.pragma('busy_timeout', { simple: true }), 5000);
  const model = createPosts(db);
  const value = { content: 'ok', nickname: 'name', mood: '🦞' };
  for (let i = 0; i < 25; i++) model.create({ ...value, content: i ? 'OK' : '100%_a' });
  model.addComment(1, value);
  model.addComment(1, value);
  model.addComment(2, value);
  model.like(2);
  db.exec("UPDATE posts SET created_at='2026-01-01T00:00:00.000Z'; UPDATE comments SET created_at='2026-01-01T00:00:00.000Z'");
  const query = { limit: 20, offset: 0, sort: 'newest', q: '' };
  const spy = t.mock.method(db, 'prepare');
  const rows = model.getAll(query);
  assert.equal(spy.mock.callCount(), 2);
  assert.equal(rows.length, 20);
  assert.equal(rows[0].id, 25);
  const rest = model.getAll({ ...query, offset: 20 });
  assert.deepEqual(rest.map(p => p.id), [5, 4, 3, 2, 1]);
  assert.deepEqual(rest[4].comments.map(c => c.id), [1, 2]);
  assert.equal(rest[3].comments[0].id, 3);
  assert.equal(model.getAll({ ...query, sort: 'hottest' })[0].id, 1);
  assert.equal(model.getAll({ ...query, q: '%_A' }).length, 1);
  assert.equal(model.getAll({ ...query, q: 'NAME' }).length, 20);
  assert.deepEqual(model.getAll({ ...query, q: 'absent' }), []);
});

test('read-only opt-in import, invalid rows, UTC normalization and durable marker', t => {
  const options = temp(t);
  const json = JSON.stringify({ posts: [
    null, { id: -1, content: 'bad' }, { id: 2, content: '色情' },
    { id: 3, content: 'x', createdAt: 'invalid' }, { id: 4, content: 'x', createdAt: 100 },
    { id: 5, content: ' hi ', createdAt: '2026-01-01 12:00:00', comments: [
      { content: 'reply', createdAt: '2026-01-01T20:00:00+08:00' }, { content: '' },
    ] },
  ] });
  fs.writeFileSync(options.importFile, json);
  const warn = t.mock.method(console, 'warn', () => {});
  let db = createDatabase(options);
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(db.pragma('journal_mode', { simple: true }), 'wal');
  assert.equal(db.pragma('synchronous', { simple: true }), 1);
  for (const table of ['posts', 'comments']) {
    assert.deepEqual(db.prepare('SELECT created_at FROM ' + table).all(), [{ created_at: '2026-01-01T12:00:00.000Z' }]);
  }
  assert.equal(fs.readFileSync(options.importFile, 'utf8'), json);
  db.exec('DELETE FROM posts');
  db.close();
  db = createDatabase(options);
  assert.equal(db.prepare('SELECT count(*) FROM posts').pluck().get(), 0);
  db.close();
});

test('failed import rolls back, nonempty existing DB is preserved and upgraded', t => {
  const options = temp(t);
  const row = { id: 1, content: 'hi' };
  fs.writeFileSync(options.importFile, '{}');
  assert.throws(() => createDatabase(options), /posts array/);
  fs.writeFileSync(options.importFile, JSON.stringify({ posts: [row, row] }));
  assert.throws(() => createDatabase(options), /UNIQUE/);
  const db = createDatabase({ ...options, importFile: '' });
  assert.equal(db.prepare('SELECT count(*) FROM posts').pluck().get(), 0);
  db.exec("DELETE FROM migrations; INSERT INTO posts(nickname,mood,content,created_at) VALUES('a','b','existing','2026-01-01 10:00:00')");
  db.close();
  const reopened = createDatabase(options);
  assert.deepEqual(reopened.prepare('SELECT content,created_at FROM posts').all(), [
    { content: 'existing', created_at: '2026-01-01T10:00:00.000Z' },
  ]);
  reopened.close();
});

test('server drains HTTP and closes WAL on SIGTERM', { timeout: 15000 }, async t => {
  const { dbPath } = temp(t);
  const file = path.join(path.dirname(dbPath), '.env');
  fs.writeFileSync(file, 'PORT=3000\nDB_PATH="' + dbPath + '"\n');
  const env = { ...process.env, PORT: '0', HOST: '127.0.0.1', IMPORT_JSON: 'false', ENABLE_DEPLOY_WEBHOOK: 'false' };
  delete env.DB_PATH;
  const child = spawn(process.execPath, ['-e', "require('./server').start(process.argv[1])", file], {
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  const exited = once(child, 'exit');
  const [message] = await Promise.race([
    once(child.stdout, 'data'),
    exited.then(() => { throw new Error('Server exited before startup'); }),
  ]);
  const port = Number(message.toString().trim().split(' ').at(-1));
  const response = await fetch('http://127.0.0.1:' + port + '/api/visit', { method: 'POST' });
  assert.deepEqual(await response.json(), { count: 1001 });
  // Hold the JSON request open until after the shutdown signal.
  const body = JSON.stringify({ content: 'in flight' });
  const request = http.request({
    hostname: '127.0.0.1', port, method: 'POST', path: '/api/posts',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Expect: '100-continue', Connection: 'close' },
  });
  const ready = once(request, 'continue');
  request.flushHeaders();
  await ready;
  const draining = once(child.stdout, 'data');
  child.kill('SIGTERM');
  await draining;
  const result = once(request, 'response');
  request.end(body);
  const [saved] = await result;
  saved.resume();
  assert.equal(saved.statusCode, 201);
  assert.deepEqual(await exited, [0, null]);
  assert.equal(fs.existsSync(dbPath + '-wal'), false);
  const db = createDatabase({ dbPath, importFile: '' });
  assert.equal(db.prepare('SELECT content FROM posts').pluck().get(), 'in flight');
  assert.equal(db.prepare('SELECT value FROM app_stats').pluck().get(), 1001);
  db.close();
});
