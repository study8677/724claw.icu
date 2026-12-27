const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const runFile = promisify(execFile);

async function deploy(run = runFile) {
  const cwd = path.resolve(__dirname, '..');
  const env = { ...process.env };
  delete env.WEBHOOK_SECRET;
  /** @type {import("node:child_process").ExecFileOptions} */
  const options = { cwd, env, shell: false, timeout: 60000, killSignal: 'SIGKILL' };
  await run('git', ['pull', '--ff-only', 'origin', 'main'], options);
  await run('npm', ['ci', '--omit=dev'], options);
  await run('pm2', ['restart', '724claw'], options);
}

/** @param {NodeJS.ProcessEnv} env */
function webhookEnabled(env) {
  const secret = env.WEBHOOK_SECRET;
  return env.ENABLE_DEPLOY_WEBHOOK === 'true' && typeof secret === 'string' &&
    /^[!-~]{32,256}$/.test(secret) && new Set(secret).size >= 12;
}

/** @param {string} secret
 * @param {() => Promise<void>} execute
 * @returns {import('express').RequestHandler} */
function createWebhook(secret, execute = deploy) {
  let busy = false;
  return (req, res) => {
    const rawBody = req.body;
    if (!Buffer.isBuffer(rawBody)) return res.status(415).json({ error: 'Expected JSON' });
    const signature = req.get('x-hub-signature-256') || '';
    const expected = Buffer.from('sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex'));
    const supplied = Buffer.from(signature);
    if (!/^sha256=[0-9a-f]{64}$/.test(signature) || supplied.length !== expected.length ||
        !crypto.timingSafeEqual(supplied, expected)) {
      return res.status(401).json({ error: 'Invalid signature' });
    }
    let payload;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return res.status(400).json({ error: 'Invalid JSON' });
    }
    if (req.get('x-github-event') !== 'push' || payload?.ref !== 'refs/heads/main' || payload.deleted) {
      return res.json({ message: 'Ignored' });
    }
    if (busy) return res.status(409).json({ error: 'Deployment in progress' });
    busy = true;
    res.status(202).json({ message: 'Deployment accepted' });
    Promise.resolve().then(execute)
      .catch(() => console.error('Deployment failed'))
      .finally(() => { busy = false; });
  };
}

module.exports = { webhookEnabled, createWebhook, deploy };
