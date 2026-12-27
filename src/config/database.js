const Database = require('better-sqlite3');
const path = require('node:path');
const fs = require('node:fs');
const { parseMessage } = require('../middleware/validate');
const { checkSensitive } = require('../middleware/contentFilter');

const root = path.resolve(__dirname, '../..');
const schema = `
  CREATE TABLE IF NOT EXISTS posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nickname TEXT NOT NULL, content TEXT NOT NULL, mood TEXT NOT NULL,
    likes INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    nickname TEXT NOT NULL, content TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX IF NOT EXISTS posts_newest ON posts(created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS comments_thread ON comments(post_id, created_at, id);
  CREATE TABLE IF NOT EXISTS app_stats (key TEXT PRIMARY KEY, value INTEGER DEFAULT 0);
  INSERT OR IGNORE INTO app_stats VALUES ('visitors_count', 1000);
  CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY);
`;

/** @param {Record<string,unknown>} row */
function legacyRow(row, comment = false) {
  const value = parseMessage(row, comment);
  if (!value || Object.values(value).some(checkSensitive)) return null;
  const raw = row.createdAt ?? new Date().toISOString();
  if (typeof raw !== 'string') return null;
  const date = /(Z|[+-]\d\d:\d\d)$/i.test(raw) ? raw : raw.replace(' ', 'T') + 'Z';
  if (!Number.isFinite(Date.parse(date))) return null;
  return { ...value, createdAt: new Date(date).toISOString() };
}

/** @param {Database.Database} db @param {string} file */
function importJson(db, file) {
  const { posts } = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(posts)) throw new Error('Expected a posts array');
  const insert = db.prepare(`INSERT INTO posts(id,nickname,content,mood,likes,created_at)
    VALUES (@id,@nickname,@content,@mood,@likes,@createdAt)`);
  const reply = db.prepare(`INSERT INTO comments(post_id,nickname,content,created_at)
    VALUES (@id,@nickname,@content,@createdAt)`);
  let skipped = 0;
  for (const post of posts) {
    const value = legacyRow(post);
    const likes = post?.likes ?? 0;
    if (!value || !Number.isSafeInteger(post.id) || post.id < 1 || !Number.isSafeInteger(likes) || likes < 0) {
      skipped++;
      continue;
    }
    insert.run({ ...value, id: post.id, likes });
    for (const row of Array.isArray(post.comments) ? post.comments : []) {
      const comment = legacyRow(row, true);
      if (comment) reply.run({ ...comment, id: post.id });
      else skipped++;
    }
  }
  if (skipped) console.warn('Skipped invalid legacy records:', skipped);
}

function createDatabase({
  dbPath = process.env.DB_PATH || path.join(root, 'data/claw.db'),
  importFile = process.env.IMPORT_JSON === 'true' ? path.join(root, 'data.json') : '',
} = {}) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  try {
    db.pragma('busy_timeout = 5000');
    if (!db.memory) db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('synchronous = NORMAL');
    db.transaction(() => {
      db.exec(schema);
      const applied = db.prepare('SELECT 1 FROM migrations WHERE name = ?');
      const mark = db.prepare('INSERT INTO migrations VALUES (?)');
      if (!applied.get('utc-v1')) {
        for (const table of ['posts', 'comments']) {
          db.exec(`UPDATE ${table} SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at)
            WHERE julianday(created_at) IS NOT NULL`);
        }
        mark.run('utc-v1');
      }
      if (importFile && !applied.get('json-v1') && !db.prepare('SELECT 1 FROM posts LIMIT 1').get()) {
        importJson(db, importFile);
        mark.run('json-v1');
      }
    }).immediate();
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

module.exports = { createDatabase };
