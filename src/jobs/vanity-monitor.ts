import type { Job } from 'bullmq';
import { vanityService } from '../services/vanity.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('job-vanity-monitor');

export async function processVanityMonitor(_job: Job): Promise<void> {
  try {
    await vanityService.syncAllGuilds();
  } catch (err: any) {
    log.error({ err: err?.message }, 'Error during vanity monitor job');
  }
}
