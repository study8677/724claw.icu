const express = require('express');
const postController = require('../controllers/postController');
const { contentFilter } = require('../middleware/contentFilter');
const validate = require('../middleware/validate');

/** @param {import('better-sqlite3').Database} db
 * @param {Record<'read' | 'post' | 'like' | 'comment', import('express').RequestHandler>} limiters */
module.exports = function createPostRouter(db, limiters) {
  const router = express.Router();
  const controller = postController(db);
  router.get('/', limiters.read, validate.page, controller.getPosts);
  router.post('/', limiters.post, validate.message(), contentFilter, controller.createPost);
  router.post('/:id/like', limiters.like, validate.id, validate.empty, controller.likePost);
  router.post('/:id/comments', limiters.comment, validate.id, validate.message(true), contentFilter, controller.addComment);
  return router;
};
