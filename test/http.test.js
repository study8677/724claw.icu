const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createHmac, randomBytes } = require('node:crypto');
const { createDatabase } = require('../src/config/database');
const { createApp, parseProxy } = require('../src/app');
const { deploy, webhookEnabled } = require('../src/webhook');

async function fixture(t, env = {}, execute = async () => {}) {
  const db = createDatabase({ dbPath: ':memory:', importFile: '' });
  const app = createApp(db, { env, execute });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    app.locals.dispose();
    if (db.open) db.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (url, options = {}) => fetch(base + url, options);
  const post = (url, body, headers = {}) => request(url, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...headers },
  });
  return { request, post, base, db };
}

test('post, comment, like, visit aliases and read-only site totals', async t => {
  const { post, request, db } = await fixture(t);
  const res = await post('/api/posts', { nickname: ' Ada ', content: ' Hi ', mood: ' 🦞 ' });
  assert.equal(res.status, 201);
  const row = await res.json();
  assert.deepEqual(row, { id: 1, nickname: 'Ada', content: 'Hi', mood: '🦞', comments: [], likes: 0, createdAt: row.createdAt });
  assert.equal(new Date(row.createdAt).toISOString(), row.createdAt);
  assert.equal((await post('/api/posts/2/comments', { content: 'test' })).status, 404);
  assert.equal((await post('/api/posts/2/like')).status, 404);
  const comment = await post('/api/posts/1/comments', { content: ' hi back ' });
  assert.equal(comment.status, 201);
  const reply = await comment.json();
  assert.equal(reply.content, 'hi back');
  assert.equal(reply.nickname, '匿名小龙虾');
  const likes = await Promise.all(Array.from({ length: 15 }, () => post('/api/posts/1/like').then(r => r.json())));
  assert.equal(new Set(likes.map(r => r.likes)).size, 15);
  assert.deepEqual(await (await request('/api/posts')).json(), [{ ...row, comments: [reply], likes: 15 }]);
  db.exec('DELETE FROM app_stats');
  const visits = await Promise.all(Array.from({ length: 10 }, (_, i) =>
    post(i % 2 ? '/api/visit' : '/api/stats/visitors').then(r => r.json())));
  assert.equal(new Set(visits.map(r => r.count)).size, 10);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await (await request('/api/stats')).json(), { posts: 1, comments: 1, visitors: 1010, likes: 15 });
  }
});

test('message schema, normalization and filter apply to both writes', async t => {
  const { post, request } = await fixture(t);
  const valid = { content: 'small smart SMS' };
  assert.equal((await post('/api/posts', valid)).status, 201);
  for (const url of ['/api/posts', '/api/posts/1/comments']) {
    for (const body of [[], {}, { content: ['text'] }, { content: '  ' }, { content: 'f u c k' },
      { ...valid, nickname: '色.情' }, { ...valid, nickname: 'a'.repeat(21) },
      { content: 'a'.repeat(url.endsWith('comments') ? 201 : 501) }, { ...valid, mood: 'SM' }]) {
      const result = await post(url, body);
      assert.equal(result.status, 400, JSON.stringify(body));
      assert.ok((await result.json()).error);
    }
  }
  assert.equal((await request('/api/posts')).status, 200);
  assert.equal((await post('/api/posts', valid)).status, 429);
  assert.equal((await post('/api/posts/1/like')).status, 200);
  assert.equal((await post('/api/posts/1/comments', valid)).status, 201);
});

test('invalid fields, strict IDs, sort and pagination bounds', async t => {
  const { post, request } = await fixture(t);
  for (const fields of [{ mood: true }, { mood: 'x'.repeat(31) }, { nickname: 1 }, { nickname: 'a\nb' },
    { content: 23 }, { content: '\u200b' }, { unknown: true }]) {
    assert.equal((await post('/api/posts', { content: 'ok', ...fields })).status, 400);
  }
  for (const id of ['-1', '0', '01', '1.1', '1abc', '9007199254740992']) {
    assert.equal((await post('/api/posts/' + id + '/like')).status, 400);
    assert.equal((await post('/api/posts/' + id + '/comments', { content: 'x' })).status, 400);
  }
  for (const query of ['offset=-1', 'offset=1000001', 'limit=0', 'limit=101', 'limit=1.2',
    'limit=1&limit=2', 'extra=1', 'q=a&q=b', 'sort=no', 'q=' + 'a'.repeat(101)]) {
    assert.equal((await request('/api/posts?' + query)).status, 400, query);
  }
  assert.equal((await request('/api/posts?limit=100&offset=1000000')).status, 200);
  assert.equal((await request('/api/stats?x=true')).status, 400);
  assert.equal((await post('/api/visit', { content: 'x' })).status, 400);
});

test('malformed and oversized requests, unsupported type, 404 and health failures', async t => {
  const { request, post, db } = await fixture(t);
  const invalid = await request('/api/posts', {
    method: 'POST', body: '{', headers: { 'Content-Type': 'application/json' },
  });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: '请求格式错误' });
  assert.equal((await post('/api/posts', { content: 'a'.repeat(11000) })).status, 413);
  assert.equal((await request('/api/visit', { method: 'POST', body: 'text' })).status, 415);
  assert.equal((await request('/api/posts', { method: 'POST' })).status, 415);
  const missing = await request('/api/no-route');
  assert.equal(missing.status, 404);
  assert.ok((await missing.json()).error);
  assert.deepEqual(await (await request('/healthz')).json(), { ok: true });
  db.close();
  assert.equal((await request('/healthz')).status, 503);
});

test('CSP, static cache, exact read origins, same-origin writes', async t => {
  const { request, post, base } = await fixture(t, { CORS_ORIGIN: 'https://reader.example, https://second.example' });
  for (const url of ['/', '/index.html', '/styles.css', '/app.js']) {
    const r = await request(url);
    assert.equal(r.status, 200);
    const policy = r.headers.get('content-security-policy');
    assert.match(policy, /script-src 'self'/);
    assert.doesNotMatch(policy, /unsafe/);
    assert.equal(r.headers.get('cache-control'), url === '/' || url.endsWith('html') ? 'no-cache' : 'public, max-age=300');
  }
  const origin = 'https://reader.example';
  const read = headers => request('/api/stats', { headers });
  assert.equal((await read({ origin })).headers.get('access-control-allow-origin'), origin);
  assert.equal((await read({ origin: 'https://other.example' })).headers.get('access-control-allow-origin'), null);
  for (const headers of [{ origin }, { origin: 'null' }, { 'Sec-Fetch-Site': 'cross-site' },
    { origin: base, 'Sec-Fetch-Site': 'same-site' }]) {
    assert.equal((await post('/api/visit', undefined, headers)).status, 403);
  }
  assert.equal((await post('/api/visit', undefined, { origin: base, 'Sec-Fetch-Site': 'same-origin' })).status, 200);
  assert.throws(() => createApp(null, { env: { CORS_ORIGIN: '*' } }), /Invalid/);
});

test('only configured reverse proxies split client buckets', async t => {
  assert.equal(parseProxy(), false);
  assert.equal(parseProxy('true'), true);
  assert.equal(parseProxy('1'), 1);
  assert.equal(parseProxy('127.0.0.0/8'), '127.0.0.0/8');
  for (const trusted of [false, true]) {
    const { request } = await fixture(t, { TRUST_PROXY: trusted ? 'loopback' : 'false' });
    for (const n of [1, 2]) {
      const r = await request('/api/posts', { headers: { 'X-Forwarded-For': '192.0.2.' + n, origin: 'https://reader.example' } });
      assert.equal(r.headers.get('ratelimit-remaining'), String(120 - (trusted ? 1 : n)));
      assert.equal(r.headers.get('access-control-allow-origin'), null);
    }
  }
});

test('deploy defaults off, requires explicit flag and strong secret', async t => {
  const { post } = await fixture(t);
  assert.equal((await post('/webhook/deploy', {})).status, 404);
  for (const secret of ['', 'short', 'x'.repeat(64), ' '.repeat(64)]) {
    assert.equal(webhookEnabled({ ENABLE_DEPLOY_WEBHOOK: 'true', WEBHOOK_SECRET: secret }), false);
  }
  assert.equal(webhookEnabled({ WEBHOOK_SECRET: randomBytes(32).toString('hex') }), false);
});

test('deploy validates exact bytes before JSON, branch and single-flight execution', async t => {
  const secret = randomBytes(32).toString('base64');
  const task = Promise.withResolvers();
  let calls = 0;
  const { request } = await fixture(t, { ENABLE_DEPLOY_WEBHOOK: 'true', WEBHOOK_SECRET: secret }, () => {
    calls++;
    return task.promise;
  });
  const sign = body => 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
  const send = (body, signature = sign(body), event = 'push') => request('/webhook/deploy', {
    method: 'POST', body, headers: {
      'Content-Type': 'application/json', 'X-GitHub-Event': event,
      ...(signature && { 'X-Hub-Signature-256': signature }),
    },
  });
  const raw = '{  "ref": "refs/heads/main" }\n' + ' '.repeat(12000);
  for (const signature of ['', 'a', 'sha256=invalid', sign(raw.trim())]) {
    assert.equal((await send(raw, signature)).status, 401);
  }
  assert.equal((await send('{')).status, 400);
  assert.equal((await send(raw, sign(raw), 'ping')).status, 200);
  assert.equal((await send('{"ref":"refs/heads/dev"}')).status, 200);
  assert.equal(calls, 0);
  assert.equal((await send(raw)).status, 202);
  assert.equal((await send(raw)).status, 409);
  assert.equal(calls, 1);
  task.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await send(raw)).status, 202);
  assert.equal(calls, 2);
  assert.equal((await send(raw)).status, 429);
});

test('deploy uses bounded argv commands and stops on failure', async () => {
  const calls = [];
  await deploy(async (file, args, options) => {
    assert.equal(options.shell, false);
    assert.equal(options.timeout, 60000);
    assert.equal(options.env.WEBHOOK_SECRET, undefined);
    assert.equal(options.cwd, process.cwd());
    calls.push([file, ...args]);
  });
  assert.deepEqual(calls, [['git', 'pull', '--ff-only', 'origin', 'main'], ['npm', 'ci', '--omit=dev'], ['pm2', 'restart', '724claw']]);
  let attempts = 0;
  await assert.rejects(deploy(async () => { attempts++; throw new Error('timeout'); }));
  assert.equal(attempts, 1);
});

test('webhook size and type checks, executor failure releases the lock', async t => {
  const secret = randomBytes(32).toString('base64');
  const log = t.mock.method(console, 'error', () => {});
  const { request } = await fixture(t, { ENABLE_DEPLOY_WEBHOOK: 'true', WEBHOOK_SECRET: secret }, async () => {
    throw new Error('internal details');
  });
  const send = (body, type = 'application/json') => request('/webhook/deploy', {
    method: 'POST', body, headers: {
      'Content-Type': type, 'X-GitHub-Event': 'push',
      'X-Hub-Signature-256': 'sha256=' + createHmac('sha256', secret).update(body).digest('hex'),
    },
  });
  const raw = JSON.stringify({ ref: 'refs/heads/main' });
  assert.equal((await send(raw, 'text/plain')).status, 415);
  assert.equal((await send(raw + ' '.repeat(256 * 1024))).status, 413);
  for (let i = 0; i < 2; i++) assert.equal((await send(raw)).status, 202);
  assert.equal(log.mock.callCount(), 2);
  assert.deepEqual(log.mock.calls[0].arguments, ['Deployment failed']);
});
