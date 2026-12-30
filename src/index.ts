import cron from 'node-cron';
import { loadConfig } from './config.js';
import { createPool, migrate } from './db/pool.js';
import { Store, type Trigger } from './db/store.js';
import { FallbackJudge } from './judge/judge.js';
import { modelsFromConfig } from './judge/models.js';
import { UrlGuard } from './net.js';
import { Runner } from './pipeline/runner.js';
import { createApp } from './server.js';
import { GoogleCompanySheet } from './sheets/client.js';
import { SiteReader } from './signals/browser.js';
import { SignalCollector } from './signals/collect.js';

async function main() {
  const config = loadConfig();
  const pool = createPool(config);
  await migrate(pool);

  const store = new Store(pool);
  const reader = new SiteReader(new UrlGuard(config.ALLOW_PRIVATE_HOSTS), config.ALLOW_PRIVATE_HOSTS);
  const runner = new Runner(
    store,
    GoogleCompanySheet.fromConfig(config),
    new SignalCollector(reader, config.GITHUB_API_TOKEN),
    new FallbackJudge(modelsFromConfig(config)),
    {
      maxPerRun: config.MAX_COMPANIES_PER_RUN,
      refreshDays: config.REFRESH_DAYS,
      signalTtlHours: config.SIGNAL_TTL_HOURS,
    },
  );

  const app = createApp({ store, runner, runToken: config.RUN_TOKEN, sheetId: config.GOOGLE_SHEET_ID });
  const server = app.listen(config.PORT, () => console.log(`listening on port ${config.PORT}`));

  const start = (trigger: Trigger) =>
    void runner.start(trigger).catch((err) => console.error(`${trigger} run failed to start:`, err.message));
  const schedule = cron.schedule(config.SCHEDULE_CRON, () => start('schedule'));
  // A sleeping free host misses its ticks, so catch up as soon as it wakes.
  start('startup');

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await schedule.stop();
    server.close();
    await runner.shutdown().catch((err) => console.error('shutdown:', err.message));
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
