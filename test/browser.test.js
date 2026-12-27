const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const { init, i18n, stressLevel, formatTime } = require('../public/app');

const html = fs.readFileSync('public/index.html', 'utf8');
const text = '<b data-test="literal">text</b>';
const post = {
  id: 1, content: text, mood: text, nickname: text, likes: 4, createdAt: new Date().toISOString(),
  comments: [{ nickname: text, content: text, createdAt: '2026-01-01T00:00:00.000Z' }],
};
const flush = () => new Promise(resolve => setImmediate(resolve));
const json = (data, status = 200) => Response.json(data, { status });

async function browser(t, { lang = 'zh', mock = () => undefined } = {}) {
  const { window } = new JSDOM(html, { url: 'https://wall.example/' });
  t.after(() => window.close());
  const doc = window.document;
  const find = selector => doc.querySelector(selector);
  const click = selector => find(selector).click();
  const type = (selector, content) => {
    const field = find(selector);
    field.value = content;
    field.dispatchEvent(new window.Event('input'));
  };
  // jsdom does not implement the native modal methods.
  for (const dialog of doc.querySelectorAll('dialog')) {
    dialog.showModal = () => dialog.setAttribute('open', '');
    dialog.close = () => dialog.removeAttribute('open');
  }
  if (lang === null) Object.defineProperty(window, 'localStorage', { get() { throw new Error('private'); } });
  else window.localStorage.setItem('lang', lang);
  const calls = [];
  const stats = { posts: 11, likes: 4, comments: 1, visitors: 22 };
  window.fetch = async (url, options) => {
    calls.push({ url, ...options });
    const response = mock(url, options, stats);
    if (response) return response;
    if (url === '/api/stats') return json(stats);
    if (url === '/api/visit') return json({ count: 22 });
    if (url.startsWith('/api/posts?')) return json([post]);
    throw new Error('unexpected request');
  };
  init(window);
  await flush();
  return { window, doc, find, click, type, calls };
}

test('static markup supports strict CSP, landmarks, keyboard and six complete locales', () => {
  assert.doesNotMatch(html, /\son\w+=|\sstyle=|<style|<script(?! src=)|fonts\.google/i);
  const doc = new JSDOM(html).window.document;
  for (const selector of ['header', 'nav', 'main', 'footer', 'label[for="inputNickname"]',
    'label[for="inputContent"]', '#toast[aria-live="polite"]', '#searchBox[aria-label]']) assert.ok(doc.querySelector(selector));
  for (const a of doc.querySelectorAll('a[target="_blank"]')) assert.equal(a.rel, 'noopener noreferrer');
  assert.equal(doc.querySelectorAll('dialog[role="dialog"][aria-modal="true"]').length, 2);
  const css = fs.readFileSync('public/styles.css', 'utf8');
  assert.match(css, /:focus-visible/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.equal(Object.keys(i18n).length, 6);
  for (const locale of Object.values(i18n)) {
    assert.deepEqual(Object.keys(locale).sort(), Object.keys(i18n.zh).sort());
    assert.equal(locale.moods.length, 6);
    for (const el of doc.querySelectorAll('[data-i18n]')) assert.ok(locale[el.dataset.i18n]);
  }
});

test('time labels and bounded stress', () => {
  const ago = seconds => formatTime(Date.now() - seconds * 1000, key => i18n.zh[key]);
  assert.equal(ago(2), '刚刚');
  assert.equal(ago(180), '3分钟前');
  assert.equal(ago(7200), '2小时前');
  assert.equal(stressLevel({ posts: 1, likes: 2, comments: 1 }), 74);
  assert.equal(stressLevel({ posts: 50, likes: 100, comments: 200 }), 100);
});

test('text-only rendering, language fallback, modal focus and Escape', async t => {
  const { window, doc, find, click } = await browser(t, { lang: 'de' });
  assert.equal(doc.documentElement.lang, 'zh-CN');
  assert.equal(find('#statVisitors').textContent, '22');
  for (const selector of ['.post-mood', '.post-name', '.post-content', '.comment-author', '.comment-text']) {
    assert.equal(find(selector).textContent, text);
  }
  const escape = selector => find(selector).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  find('#gateBtn').focus();
  click('#gateBtn');
  assert.equal(doc.activeElement, find('.gate-yes'));
  escape('#gateModal');
  assert.equal(doc.activeElement, find('#gateBtn'));
  click('#gateBtn');
  click('.gate-no');
  assert.equal(find('#toast').textContent, i18n.zh.toast_not_lobster);
  click('.random-btn');
  click('.fortune-btn-again');
  assert.equal(find('.fortune-content').textContent, text);
  assert.equal(find('[data-test]'), null);
  escape('#randomModal');
  assert.equal(find('dialog[open]'), null);
  click('.random-btn');
  click('.fortune-btn-close');
  assert.equal(find('dialog[open]'), null);
});

test('language and mood survive blocked storage, failed and successful posts', async t => {
  let success = false;
  const { find, click, type, calls } = await browser(t, { lang: null, mock(url) {
    if (url === '/api/posts') return success ? json(post, 201) : json({ error: '请修改昵称' }, 400);
  } });
  click('#gateBtn');
  click('.gate-yes');
  click('#gateBtn');
  click('#gateBtn');
  assert.equal(find('#gateBtn').getAttribute('aria-expanded'), 'true');
  click('.mood-btn:nth-child(3)');
  click('[data-lang=en]');
  assert.equal(find('.mood-btn.active').textContent, i18n.en.moods[2].label);
  click('#submitBtn');
  assert.equal(find('#toast').textContent, i18n.en.toast_empty);
  type('#inputContent', 'draft');
  click('#submitBtn');
  assert.ok(find('#submitBtn').disabled);
  await flush();
  assert.equal(find('#inputContent').value, 'draft');
  assert.equal(find('#toast').textContent, '请修改昵称');
  assert.equal(JSON.parse(calls.at(-1).body).mood, i18n.en.moods[2].key);
  success = true;
  click('#submitBtn');
  await flush();
  assert.equal(find('#inputContent').value, '');
  assert.ok(!find('#submitBtn').disabled);
});

test('failed likes preserve totals, repeated clicks lock, comment failures keep drafts', async t => {
  const likes = [json({ error: 'slow' }, 429), json({}), json({ likes: 5 })];
  let success = false;
  const { find, click, type } = await browser(t, { mock(url, options, stats) {
    if (url.endsWith('/like')) {
      if (likes.length === 1) stats.likes++;
      return likes.shift();
    }
    if (url.endsWith('/comments')) {
      if (!success) return json({ error: 'comment denied' }, 400);
      stats.comments++;
      return json({ ...post.comments[0], content: JSON.parse(options.body).content }, 201);
    }
  } });
  click('#gateBtn');
  click('.gate-yes');
  for (const message of ['slow', i18n.zh.toast_fail]) {
    click('.like-btn');
    click('.like-btn');
    assert.equal(find('.like-btn').disabled, true);
    await flush();
    assert.equal(find('#toast').textContent, message);
    assert.equal(find('.like-btn').textContent, '🦞 4');
    assert.equal(find('#statLikes').textContent, '4');
  }
  click('.like-btn');
  await flush();
  assert.equal(find('#statLikes').textContent, '5');
  assert.equal(find('.like-btn').getAttribute('aria-pressed'), 'true');
  assert.equal(find('.pinned-badge').hidden, false);
  click('.comments-btn');
  type('.comment-input-row input', 'hello');
  click('.comment-send');
  assert.ok(find('.comment-send').disabled);
  await flush();
  assert.equal(find('#toast').textContent, 'comment denied');
  assert.equal(find('.comment-input-row input').value, 'hello');
  click('[data-lang=ko]');
  assert.equal(find('.comment-input-row input').value, 'hello');
  success = true;
  click('.comment-send');
  await flush();
  assert.equal(find('.comment-input-row input').value, '');
  assert.equal(find('.comments-btn').getAttribute('aria-expanded'), 'true');
  assert.equal(find('.comment-item:last-child .comment-text').textContent, 'hello');
  assert.equal(find('#statComments').textContent, '2');
  click('.comments-btn');
  assert.equal(find('.comments-btn').getAttribute('aria-expanded'), 'false');
});

test('clipboard and fallback report actual results in selected language', async t => {
  const { window, doc, click, find } = await browser(t, { lang: 'fr' });
  doc.execCommand = () => false;
  click('.copy-btn');
  await flush();
  assert.equal(find('#toast').textContent, i18n.fr.copy_fail);
  assert.equal(doc.querySelectorAll('textarea').length, 1);
  doc.execCommand = () => true;
  click('.copy-btn');
  await flush();
  assert.equal(find('.copy-btn').textContent, i18n.fr.copy_success);
  let copied;
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: value => { copied = value; } } });
  click('.copy-btn');
  await flush();
  assert.ok(copied.includes(text));
});

test('offline retry, visitor fallback, load more, global sorting and search', async t => {
  let offline = true;
  const { doc, click, find, type, calls } = await browser(t, { mock(url) {
    if (url === '/api/visit') return json({}, 429);
    if (!url.startsWith('/api/posts?')) return;
    if (offline) throw new Error('offline');
    const query = new URL(url, 'https://wall.example').searchParams;
    if (query.get('q')) return json([]);
    const offset = Number(query.get('offset'));
    return json(Array.from({ length: offset ? 1 : 11 }, (_, i) => ({ ...post, id: i + 1 + offset })));
  } });
  assert.equal(find('#statVisitors').textContent, '22');
  assert.equal(find('#loadMoreBtn').textContent, i18n.zh.retry);
  offline = false;
  click('#loadMoreBtn');
  await flush();
  assert.equal(doc.querySelectorAll('.post-card').length, 10);
  click('#loadMoreBtn');
  await flush();
  assert.match(calls.at(-1).url, /offset=10/);
  assert.equal(doc.querySelectorAll('.post-card').length, 11);
  click('[data-sort=hottest]');
  await flush();
  assert.match(calls.at(-1).url, /sort=hottest/);
  type('#searchBox', 'no result');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.match(calls.at(-1).url, /q=no\+result/);
  assert.equal(find('#loadStatus').textContent, i18n.zh.empty_title);
  click('.random-btn');
  assert.equal(find('#toast').textContent, i18n.zh.empty_title);
});

test('malformed JSON and counters keep the dashboard numeric and the list retryable', async t => {
  const { find, click } = await browser(t, { mock(url) {
    if (url === '/api/stats' || url === '/api/visit') return json({});
    if (url.startsWith('/api/posts?')) return new Response('no JSON', { status: 502 });
  } });
  assert.equal(find('#statVisitors').textContent, '—');
  assert.equal(find('#statLikes').textContent, '0');
  assert.equal(find('#stressPercent').textContent, '0%');
  assert.equal(find('#loadStatus').textContent, i18n.zh.empty_error);
  click('#loadMoreBtn');
  await flush();
  assert.equal(find('#loadMoreBtn').disabled, false);
});

test('late list results cannot replace the current sort order', async t => {
  const original = Promise.withResolvers();
  const { find, click } = await browser(t, { mock(url) {
    if (url.includes('sort=newest')) return original.promise;
    if (url.includes('sort=hottest')) return json([{ ...post, content: 'hot' }]);
  } });
  click('[data-sort=hottest]');
  await flush();
  original.resolve(json([post]));
  await flush();
  assert.equal(find('.post-content').textContent, 'hot');
  assert.equal(find('#postsList').getAttribute('aria-busy'), 'false');
});
