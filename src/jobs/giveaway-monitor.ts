import type { Job } from 'bullmq';
import { giveawayService } from '../services/giveaway.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('job-giveaway-monitor');

export async function processGiveawayMonitor(_job: Job): Promise<void> {
  try {
    const endedCount = await giveawayService.processExpiredGiveaways();
    if (endedCount > 0) {
      log.info({ endedCount }, 'Processed expired giveaways');
    }
  } catch (err: any) {
    log.error({ err: err?.message }, 'Error during giveaway monitor job');
  }
}
