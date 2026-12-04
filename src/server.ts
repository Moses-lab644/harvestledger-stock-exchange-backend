import { buildApp } from './app.js';
/**
 * Starts the HTTP server on PORT (default 3000) and HOST (default 0.0.0.0).
 */
const start = async () => {
  const app = buildApp({ logger: true });
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  try {
    await app.listen({ port, host });
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
};
start();
