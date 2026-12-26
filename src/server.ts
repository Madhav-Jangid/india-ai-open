import { config } from './config.ts';
import { openDb } from './db/index.ts';
import { createApp } from './http/app.ts';
import { webhookPath } from './http/security.ts';
import { log } from './lib/privacy.ts';
import { createService } from './services/index.ts';

// A free database can be slow to wake up, so a failed first connection is retried.
async function connect(attempts = 8) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await openDb();
    } catch (error) {
      log(`database connection ${attempt}/${attempts} failed`, error);
      if (attempt === attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
    }
  }
}

const db = await connect();
const service = createService(db);

// The console and poller use the TMS key from the environment. Without one the
// eval endpoints still work, because each request brings its own key.
const tenant = config.tms.apiKey ? await service.ensureTenant(config.tms.apiKey) : 'none';

createApp(service, () => tenant).listen(config.port, () => log(`listening on port ${config.port}`));

// Runs a job repeatedly without ever overlapping itself.
function every(seconds: number, name: string, job: () => Promise<unknown>) {
  const run = async () => {
    try {
      await job();
    } catch (error) {
      log(`${name} failed`, error);
    }
    setTimeout(run, seconds * 1000);
  };
  setTimeout(run, 1000);
}

every(30, 'reminders', () => service.followups.runReminders());
every(30, 'reconcile', () => service.followups.reconcile());

if (tenant !== 'none') {
  every(config.pollSeconds, 'poll', async () => log('poll done', await service.ingestion.sync(tenant)));

  if (config.publicUrl) {
    const tms = await service.tmsFor(tenant);
    tms.registerWebhook(config.publicUrl + webhookPath()).then(
      () => log('webhook registered'),
      (error) => log('webhook registration failed; polling still runs', error),
    );
  }
}
