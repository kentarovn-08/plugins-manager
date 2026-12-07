import { isDirectEntrypoint } from '../../src/server/environment.mjs';
import { createAppServer } from '../../src/server/index.mjs';

const isDirectRun = isDirectEntrypoint(process.argv[1], import.meta.url);

if (isDirectRun) {
  let srv = null;
  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      if (srv) await srv.stop();
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  srv = createAppServer({ argv: process.argv.slice(2) });
  const port = await srv.start();
  if (srv.portInfo?.fellBack) {
    console.warn(
      `[plugins-manager] Port ${srv.portInfo.fellBackFromPort} was already in use; fell back to free port ${port}.`
    );
  }
  const mode = srv.portInfo?.isSidecar ? 'sidecar' : 'local-preview';
  console.log(`[plugins-manager] listening on http://127.0.0.1:${port} (mode: ${mode})`);
}
