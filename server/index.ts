import { buildApp } from './app.ts';
import { config } from './config.ts';
import { db } from './db.ts';
import { startHeartbeat } from './realtime.ts';
import { startWorker } from './reminders.ts';

const app = await buildApp({ logger: true });
const stopWorker = startWorker((e) => app.log.error(e, 'background job failed'));
startHeartbeat();
if (!config.turnUrls.length) app.log.warn('No TURN_URLS set: video and audio calls will fail on many mobile networks.');
if (!config.smsUrl) app.log.warn('No SMS_WEBHOOK_URL set: reminders will only appear inside the app.');
await app.listen({ port: config.port, host: config.host });

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, async () => { stopWorker(); await app.close(); db.close(); process.exit(0); });
}
