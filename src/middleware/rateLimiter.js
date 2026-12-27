function createRateLimiter({ windowMs = 60000, maxRequests = 15, maxEntries = 10000 } = {}) {
  const requests = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [ip, record] of requests) {
      if (now >= record.reset) requests.delete(ip);
    }
  }, windowMs);
  timer.unref();

  /** @type {import('express').RequestHandler} */
  const limit = (req, res, next) => {
    const ip = req.ip || req.socket.remoteAddress;
    const now = Date.now();
    let record = requests.get(ip);
    if (!record || now >= record.reset) record = { count: 0, reset: now + windowMs };
    requests.delete(ip);
    if (requests.size >= maxEntries) requests.delete(requests.keys().next().value);
    requests.set(ip, record);
    record.count++;
    const seconds = String(Math.ceil((record.reset - now) / 1000));
    res.set({
      'RateLimit-Limit': String(maxRequests),
      'RateLimit-Remaining': String(Math.max(0, maxRequests - record.count)),
      'RateLimit-Reset': seconds,
    });
    if (record.count > maxRequests) {
      res.set('Retry-After', seconds).status(429).json({ error: '操作太频繁，请稍后再试' });
      return;
    }
    next();
  };
  return Object.assign(limit, {
    destroy() {
      clearInterval(timer);
      requests.clear();
    },
  });
}

module.exports = createRateLimiter;
