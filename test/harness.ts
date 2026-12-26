// Boots the whole app (database, service, HTTP server) against the mock TMS.
import type { AddressInfo } from 'node:net';
import { startMockTms } from './mock-tms.ts';

export async function startStack() {
  const tms = await startMockTms();
  Object.assign(process.env, {
    TMS_BASE_URL: tms.url,
    TMS_REQUESTS_PER_MINUTE: '1000000',
    TMS_RETRY_BASE_MS: '1',
    ENABLE_EVAL_ENDPOINTS: 'true',
    DATABASE_URL: '',
    DATA_DIR: 'memory://',
    APP_SECRET: 'test-secret',
    OPS_USER: 'ops',
    OPS_PASSWORD: 'test',
    LLM_API_KEY: '',
  });
  // Imported after the environment is set, because config is read at import time.
  const { openDb } = await import('../src/db/index.ts');
  const { createService } = await import('../src/services/index.ts');
  const { createApp } = await import('../src/http/app.ts');
  const db = await openDb();
  const service = createService(db);
  const tenant = await service.ensureTenant('test-key');
  const server = createApp(service, () => tenant).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    tms,
    db,
    service,
    tenant,
    base,
    async close() {
      server.closeAllConnections();
      server.close();
      await db.close();
      await tms.close();
    },
  };
}
