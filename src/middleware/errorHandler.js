const messages = new Map([
  [400, '请求格式错误'], [403, '请求来源不受信任'], [404, '资源不存在'],
  [413, '请求体过大'], [415, '不支持的请求格式'], [503, '服务暂时不可用'],
]);

/** @type {import('express').ErrorRequestHandler} */
function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  let status = err.statusCode || err.status;
  if (err.code?.startsWith('SQLITE_CONSTRAINT') || err.type === 'entity.parse.failed') status = 400;
  if (err.type === 'entity.too.large') status = 413;
  if (/^SQLITE_(BUSY|LOCKED)/.test(err.code)) status = 503;
  if (!messages.has(status)) status = 500;
  if (status >= 500) console.error('Request failed', req.method, err.code || status);
  res.status(status).json({ error: messages.get(status) || '服务器内部错误' });
}

module.exports = errorHandler;
