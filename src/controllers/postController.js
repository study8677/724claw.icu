const createPosts = require('../models/Post');

/** @param {import('better-sqlite3').Database} db
 * @returns {Record<string, import('express').RequestHandler>} */
module.exports = function postController(db) {
  const posts = createPosts(db);
  return {
    getPosts(req, res) {
      res.json(posts.getAll(res.locals.page));
    },
    createPost(req, res) {
      res.status(201).json(posts.create(req.body));
    },
    likePost(req, res) {
      const result = posts.like(Number(req.params.id));
      if (!result) return res.status(404).json({ error: '找不到这条吐槽' });
      res.json(result);
    },
    addComment(req, res) {
      const comment = posts.addComment(Number(req.params.id), req.body);
      if (!comment) return res.status(404).json({ error: '找不到这条吐槽' });
      res.status(201).json(comment);
    },
  };
};
