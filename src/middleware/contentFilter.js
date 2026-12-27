const fs = require('node:fs');
const path = require('node:path');

/** @param {string} text */
function normalize(text) {
  return text.normalize('NFKC').toLowerCase().replace(/[\p{Cf}\p{Mn}]/gu, '');
}

/** @param {string} text */
function compact(text) {
  return text.replace(/[\s\p{P}\p{S}\p{Cc}]/gu, '');
}

/** @param {string} file */
function loadWords(file) {
  const words = fs.readFileSync(file, 'utf8').split(/\r?\n/).map(normalize).map(compact).filter(Boolean);
  if (!words.length) throw new Error('Empty content filter');
  return words.map(word => {
    // Only literal ASCII letters enter the pattern. Separators cannot consume a letter.
    const pattern = /^[a-z]+$/.test(word)
      ? new RegExp('(?<![a-z0-9])' + [...word].join('[\\s\\p{P}\\p{S}\\p{Cc}]*') + '(?![a-z0-9])', 'u')
      : null;
    return { word, pattern };
  });
}

const words = loadWords(path.join(__dirname, '../config/sensitive-words.txt'));

/** @param {unknown} text */
function checkSensitive(text) {
  if (typeof text !== 'string') return null;
  const normalized = normalize(text);
  const joined = compact(normalized);
  for (const { word, pattern } of words) {
    if (pattern ? pattern.test(normalized) : joined.includes(word)) return word;
  }
  return null;
}

/** @type {import('express').RequestHandler} */
function contentFilter(req, res, next) {
  const { content, nickname, mood } = req.body;
  if ([content, nickname, mood].some(checkSensitive)) {
    res.status(400).json({ error: '内容、昵称或心情包含敏感信息，请修改后重新提交' });
    return;
  }
  next();
}

module.exports = { contentFilter, checkSensitive, loadWords };
