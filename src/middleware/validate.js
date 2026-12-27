const invisible = /[\s\p{Cf}\p{Mn}]/gu;

/** @param {unknown} value @returns {value is Record<string,unknown>} */
function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @param {unknown} value @param {number} max @returns {value is string} */
function validText(value, max, multiline = false) {
  if (typeof value !== 'string' || value.length > max || !value.replace(invisible, '')) return false;
  const line = multiline ? value.replace(/[\r\n\t]/g, '') : value;
  return !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(line);
}

/** @param {unknown} body */
function parseMessage(body, comment = false) {
  if (!isObject(body)) return null;
  const { content, nickname = '', mood = '' } = body;
  if (typeof content !== 'string' || !validText(content.trim(), comment ? 200 : 500, true)) return null;
  if (nickname !== '' && !validText(nickname, 20)) return null;
  if (mood !== '' && !validText(mood, 30)) return null;
  return {
    content: content.trim(),
    nickname: nickname.trim() || '匿名小龙虾',
    mood: mood.trim() || '🦞',
  };
}

/** @returns {import('express').RequestHandler} */
function message(comment = false) {
  return (req, res, next) => {
    if (!req.is('application/json')) return res.status(415).json({ error: '请使用 application/json' });
    const value = parseMessage(req.body, comment);
    const keys = comment ? ['nickname', 'content'] : ['nickname', 'content', 'mood'];
    if (!value || Object.keys(req.body).some(k => !keys.includes(k))) {
      return void res.status(400).json({ error: '请检查内容、昵称或心情的格式和长度' });
    }
    req.body = value;
    next();
  };
}

/** @type {import('express').RequestHandler} */
function empty(req, res, next) {
  if (!isObject(req.body) || Object.keys(req.body).length) return void res.status(400).json({ error: '无需请求参数' });
  next();
}

/** @param {unknown} value @param {number} min @param {number} max */
function integer(value, min, max) {
  return typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) &&
    Number(value) >= min && Number(value) <= max;
}

/** @type {import('express').RequestHandler} */
function id(req, res, next) {
  if (!integer(req.params.id, 1, Number.MAX_SAFE_INTEGER)) return void res.status(400).json({ error: '无效的帖子 ID' });
  next();
}

/** @type {import('express').RequestHandler} */
function page(req, res, next) {
  const { limit = '20', offset = '0', sort = 'newest', q = '' } = req.query;
  if (Object.keys(req.query).some(k => !['limit', 'offset', 'sort', 'q'].includes(k)) ||
      !integer(limit, 1, 100) || !integer(offset, 0, 1000000) ||
      (sort !== 'newest' && sort !== 'hottest') || typeof q !== 'string' || (q !== '' && !validText(q, 100))) {
    return void res.status(400).json({ error: '分页、排序或搜索参数无效' });
  }
  res.locals.page = { limit: Number(limit), offset: Number(offset), sort, q: q.trim() };
  next();
}

module.exports = { parseMessage, message, empty, id, page };
