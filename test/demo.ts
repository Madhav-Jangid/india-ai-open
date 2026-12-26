// Runs the app locally against the mock TMS, with a few NDRs, for trying the UI
// without a sandbox key:  npm run demo   (login: ops / test)
import { startStack } from './harness.ts';

const app = await startStack();
const reasons = [
  'CUSTOMER_NOT_REACHABLE',
  'ADDRESS_ISSUE',
  'FUTURE_DELIVERY_REQUESTED',
  'CUSTOMER_REFUSED',
  'COD_NOT_READY',
];
reasons.forEach((reason_code, i) =>
  app.tms.add({ awb: `DEMO${i + 1}`, reason_code, brand: ['Plum', 'boAt', 'Snitch'][i % 3] }),
);
await app.service.ingestion.sync(app.tenant);
console.log(`Console: ${app.base}/  (ops / test)`);
