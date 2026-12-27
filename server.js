const path = require('node:path');
const fs = require('node:fs');
const { createApp } = require('./src/app');
const { createDatabase } = require('./src/config/database');

function start(envFile = path.join(__dirname, '.env')) {
  if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
  const port = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid PORT');
  const db = createDatabase();
  const app = createApp(db);
  const server = app.listen(port, process.env.HOST || '127.0.0.1', () => {
    const address = /** @type {import('node:net').AddressInfo} */ (server.address());
    console.log('724claw listening on port', address.port);
  });

  function shutdown() {
    console.log('Draining HTTP requests');
    process.off('SIGTERM', shutdown);
    process.off('SIGINT', shutdown);
    const timer = setTimeout(() => server.closeAllConnections(), 10000);
    timer.unref();
    server.close(() => {
      clearTimeout(timer);
      app.locals.dispose();
      try {
        if (!db.memory) db.pragma('wal_checkpoint(TRUNCATE)');
      } finally {
        db.close();
      }
    });
  }
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

if (require.main === module) start();
module.exports = { start };
