const env = process.env;

const num = (value: string | undefined, fallback: number) => (value ? Number(value) : fallback);
const trimSlash = (url: string) => url.replace(/\/$/, '');

// Anything with a real database or a hosting platform counts as deployed and
// must bring its own secrets. The defaults below only work on a local machine.
const deployed = env.NODE_ENV === 'production' || Boolean(env.DATABASE_URL || env.RENDER);

if (deployed) {
  for (const name of ['APP_SECRET', 'OPS_PASSWORD', 'DATABASE_URL']) {
    if (!env[name] || env[name].startsWith('change-me')) throw new Error(`${name} must be set when deployed`);
  }
}

export const config = {
  port: num(env.PORT, 3000),
  databaseUrl: env.DATABASE_URL ?? '',
  databaseSslVerify: env.DATABASE_SSL_VERIFY !== 'false',
  dataDir: env.DATA_DIR ?? 'data/pg',
  appSecret: env.APP_SECRET || 'local-only-secret',
  opsUser: env.OPS_USER || 'ops',
  opsPassword: env.OPS_PASSWORD || 'rescue-demo',
  publicUrl: trimSlash(env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || ''),
  evalEnabled: env.ENABLE_EVAL_ENDPOINTS === 'true',
  pollSeconds: num(env.POLL_SECONDS, 300),
  autoStartLimit: num(env.AUTO_START_LIMIT, 200),
  reminderMinutes: num(env.REMINDER_MINUTES, 30),
  messageCostInr: num(env.MESSAGE_COST_INR, 0),
  tms: {
    baseUrl: trimSlash(env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net'),
    apiKey: env.TMS_API_KEY ?? '',
    requestsPerMinute: num(env.TMS_REQUESTS_PER_MINUTE, 29),
    timeoutMs: num(env.TMS_TIMEOUT_MS, 8000),
    // How long a customer waits for a write before it moves to background retries.
    writeDeadlineMs: num(env.TMS_WRITE_DEADLINE_MS, 45_000),
    retryBaseMs: num(env.TMS_RETRY_BASE_MS, 400),
  },
  llm: {
    baseUrl: trimSlash(env.LLM_BASE_URL ?? ''),
    apiKey: env.LLM_API_KEY ?? '',
    model: env.LLM_MODEL ?? '',
    inrPerMillionInput: num(env.LLM_INR_PER_M_INPUT, 0),
    inrPerMillionOutput: num(env.LLM_INR_PER_M_OUTPUT, 0),
  },
};
