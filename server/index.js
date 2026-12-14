import { loadConfig } from './config.js';
import { buildApp } from './app.js';

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(JSON.stringify({ level: 'fatal', msg: err.message }));
  process.exit(1);
}

let app;
try {
  app = await buildApp(config);
} catch (err) {
  console.error(JSON.stringify({ level: 'fatal', msg: err.message }));
  process.exit(1);
}

const shutdown = async (signal) => {
  app.log.info({ signal }, 'shutting down');
  try {
    await app.close();
  } finally {
    process.exit(0);
  }
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

try {
  await app.listen({ port: config.port, host: config.host });
} catch (err) {
  app.log.fatal({ err }, 'failed to start');
  process.exit(1);
}
