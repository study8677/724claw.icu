/** @param {import('better-sqlite3').Database} db
 * @returns {Record<string, import('express').RequestHandler>} */
module.exports = function statsController(db) {
  const stats = db.prepare(`SELECT count(*) AS posts, coalesce(sum(likes),0) AS likes,
    (SELECT count(*) FROM comments) AS comments,
    coalesce((SELECT value FROM app_stats WHERE key = 'visitors_count'),1000) AS visitors FROM posts`);
  const visit = db.prepare(`INSERT INTO app_stats(key,value) VALUES ('visitors_count',1001)
    ON CONFLICT(key) DO UPDATE SET value = value + 1 RETURNING value AS count`);
  return {
    read(req, res) {
      res.json(stats.get());
    },
    incrementVisitors(req, res) {
      res.json(visit.get());
    },
  };
};
