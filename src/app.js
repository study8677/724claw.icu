const express = require('express');
const path = require('node:path');
const helmet = require('helmet').default;
const compression = require('compression');
const cors = require('cors');
const createPostRouter = require('./routes/posts');
const statsController = require('./controllers/statsController');
const errorHandler = require('./middleware/errorHandler');
const createRateLimiter = require('./middleware/rateLimiter');
const { empty } = require('./middleware/validate');
const { webhookEnabled, createWebhook } = require('./webhook');

function parseProxy(value = 'false') {
  const setting = value.trim();
  if (!setting || setting === 'false') return false;
  if (setting === 'true') return true;
  if (/^\d+$/.test(setting)) return Number(setting);
  return setting;
}

/** @param {import('better-sqlite3').Database} db
 * @param {{env?: NodeJS.ProcessEnv, execute?: () => Promise<void>}} options */
function createApp(db, { env = process.env, execute } = {}) {
  const app = express();
  app.set('trust proxy', parseProxy(env.TRUST_PROXY));
  app.set('query parser', 'simple');
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"],
        objectSrc: ["'none'"], baseUri: ["'none'"], frameAncestors: ["'none'"], formAction: ["'self'"],
      },
    },
  }));
  app.use(compression());
  const origins = (env.CORS_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean);
  for (const origin of origins) {
    if (!/^https?:\/\//.test(origin) || new URL(origin).origin !== origin) throw new Error('Invalid CORS_ORIGIN');
  }
  // The allowlist grants read access. Browser writes always require the site's own origin.
  app.use((req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.get('Origin');
    const site = req.get('Sec-Fetch-Site');
    if ((origin !== undefined && origin !== req.protocol + '://' + req.get('host')) ||
        (site !== undefined && site !== 'same-origin')) {
      return res.status(403).json({ error: '请求来源不受信任' });
    }
    next();
  });
  const limits = {
    read: createRateLimiter({ maxRequests: 120 }),
    post: createRateLimiter({ maxRequests: 10 }),
    comment: createRateLimiter({ maxRequests: 20 }),
    like: createRateLimiter({ maxRequests: 60 }),
    visit: createRateLimiter({ maxRequests: 30 }),
    webhook: createRateLimiter({ maxRequests: 10 }),
  };
  app.locals.dispose = () => Object.values(limits).forEach(limit => limit.destroy());

  if (webhookEnabled(env)) {
    app.post('/webhook/deploy', limits.webhook,
      express.raw({ type: 'application/json', inflate: false, limit: '256kb' }),
      createWebhook(env.WEBHOOK_SECRET, execute));
  }
  app.get('/healthz', (req, res) => {
    try {
      db.prepare('SELECT 1').get();
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });
  app.use('/api', cors({ origin: origins, methods: ['GET', 'HEAD'] }), (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method === 'POST' && (req.headers['transfer-encoding'] || Number(req.headers['content-length']) > 0) && !req.is('application/json')) {
      return res.status(415).json({ error: '请使用 application/json' });
    }
    if (Object.keys(req.query).length && !(req.method === 'GET' && /^\/posts\/?$/.test(req.path))) {
      return res.status(400).json({ error: '无需查询参数' });
    }
    next();
  }, express.json({ limit: '10kb', inflate: false }));
  app.use('/api/posts', createPostRouter(db, limits));
  const stats = statsController(db);
  app.get('/api/stats', limits.read, stats.read);
  app.post(['/api/visit', '/api/stats/visitors'], limits.visit, empty, stats.incrementVisitors);
  app.use('/api', (req, res) => res.status(404).json({ error: '接口不存在' }));
  app.use(express.static(path.join(__dirname, '../public'), {
    maxAge: '5m',
    setHeaders(res, file) {
      if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    },
  }));
  app.use(errorHandler);
  return app;
}

module.exports = { createApp, parseProxy };
