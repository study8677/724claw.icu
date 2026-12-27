/** @typedef {{id:number,nickname:string,content:string,createdAt:string}} CommentRow */
/** @typedef {CommentRow & {mood:string, likes:number}} PostRow */
/** @typedef {PostRow & {comments:CommentRow[]}} PostWithComments */
/** @param {import('better-sqlite3').Database} db */
function createPosts(db) {
  const columns = 'id, nickname, content, mood, likes, created_at AS createdAt';
  const insert = db.prepare(`INSERT INTO posts(nickname,content,mood,created_at)
    VALUES (?,?,?,?) RETURNING ${columns}`);
  const like = db.prepare('UPDATE posts SET likes = likes + 1 WHERE id = ? RETURNING likes');
  const reply = db.prepare(`INSERT INTO comments(post_id,nickname,content,created_at)
    SELECT id, ?, ?, ? FROM posts WHERE id = ?
    RETURNING id, nickname, content, created_at AS createdAt`);

  // Read both result sets from one snapshot, even with another SQLite writer.
  /** @param {{limit:number,offset:number,sort:string,q:string}} page */
  function list({ limit, offset, sort, q }) {
    const hottest = sort === 'hottest';
    const join = hottest ? `LEFT JOIN (
      SELECT post_id, count(*) AS replies FROM comments GROUP BY post_id
    ) ON post_id = posts.id` : '';
    const order = hottest ? 'likes + 2 * coalesce(replies,0) DESC, ' : '';
    const search = q ? "WHERE instr(lower(content),lower(?)) OR instr(lower(nickname),lower(?))" : '';
    const params = q ? [q, q, limit, offset] : [limit, offset];
    const rows = /** @type {PostRow[]} */ (db.prepare(`SELECT ${columns} FROM posts ${join} ${search}
      ORDER BY ${order}created_at DESC, id DESC LIMIT ? OFFSET ?`).all(...params));
    const posts = rows.map(row => ({ ...row, comments: /** @type {CommentRow[]} */ ([]) }));
    if (posts.length) {
      const byId = new Map(posts.map(post => [post.id, post]));
      const ids = [...byId.keys()];
      const comments = /** @type {(CommentRow & {post_id:number})[]} */ (db.prepare(`SELECT post_id, id, nickname, content, created_at AS createdAt
        FROM comments WHERE post_id IN (${ids.map(() => '?').join(',')})
        ORDER BY post_id, created_at, id`).all(...ids));
      for (const { post_id, ...comment } of comments) byId.get(post_id).comments.push(comment);
    }
    return posts;
  }

  return {
    getAll: db.transaction(list),
    /** @param {{nickname:string,content:string,mood:string}} value @returns {PostWithComments} */
    create({ nickname, content, mood }) {
      const row = /** @type {PostRow} */ (insert.get(nickname, content, mood, new Date().toISOString()));
      return { ...row, comments: [] };
    },
    /** @param {number} id */
    like: id => like.get(id),
    /** @param {number} id @param {{nickname:string,content:string}} value */
    addComment: (id, { nickname, content }) => reply.get(nickname, content, new Date().toISOString(), id),
  };
}

module.exports = createPosts;
