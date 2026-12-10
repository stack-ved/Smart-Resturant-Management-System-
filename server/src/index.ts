import { createApp } from './app.js';

const instance = createApp();

instance.httpServer.listen(instance.config.port, () => {
  console.log(
    `[RMS Server] Listening on http://localhost:${instance.config.port} (${instance.config.nodeEnv})`
  );
});

process.on('SIGINT', async () => {
  await instance.close();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  await instance.close();
  process.exit(0);
});
