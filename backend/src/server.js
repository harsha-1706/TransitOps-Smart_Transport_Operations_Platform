import { loadDotenvFiles, loadEnv } from './config/env.js';
import { closeDbPool, createDbPool } from './config/db.js';
import { createApp } from './app.js';

loadDotenvFiles();
const config = loadEnv(process.env, { requireDatabase: true, requireJwtSecret: true });
const pool = createDbPool(config);
const app = createApp(config, { pool });

const server = app.listen(config.port, () => {
  console.log(`[transitops-api] Listening on http://127.0.0.1:${config.port} (${config.nodeEnv})`);
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[transitops-api] Received ${signal}, shutting down gracefully...`);
  server.close(async () => {
    await closeDbPool(pool);
    process.exit(0);
  });
  setTimeout(async () => {
    await closeDbPool(pool);
    process.exit(1);
  }, 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
