import { describe, it, expect, vi, beforeEach } from 'vitest';
import { shouldDeliverLog, DiscordLoggingService } from '../src/services/logging.js';

describe('DiscordLoggingService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('respects configured minimum log severity levels', () => {
    expect(shouldDeliverLog('DEBUG', 'DEBUG')).toBe(true);
    expect(shouldDeliverLog('DEBUG', 'ERROR')).toBe(true);

    expect(shouldDeliverLog('INFO', 'DEBUG')).toBe(false);
    expect(shouldDeliverLog('INFO', 'INFO')).toBe(true);
    expect(shouldDeliverLog('INFO', 'WARN')).toBe(true);
    expect(shouldDeliverLog('INFO', 'ERROR')).toBe(true);

    expect(shouldDeliverLog('WARN', 'INFO')).toBe(false);
    expect(shouldDeliverLog('WARN', 'WARN')).toBe(true);
    expect(shouldDeliverLog('ERROR', 'WARN')).toBe(false);
    expect(shouldDeliverLog('ERROR', 'ERROR')).toBe(true);
  });

  it('delivers log embeds to configured Discord channel when enabled and level matches', async () => {
    const { prisma } = await import('../src/db/prisma.js');
    const { client } = await import('../src/bot.js');

    const findUniqueSpy = vi.spyOn(prisma.logConfiguration, 'findUnique').mockResolvedValue({
      id: 'log_1',
      guildId: 'g1',
      category: 'COMMAND',
      channelId: 'ch_logs',
      enabled: true,
      level: 'INFO',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const sendSpy = vi.fn().mockResolvedValue(undefined);
    const fetchSpy = vi.spyOn(client.channels, 'fetch').mockResolvedValue({
      isTextBased: () => true,
      send: sendSpy,
    } as any);

    const logger = new DiscordLoggingService();

    // Below threshold (DEBUG < INFO) -> should NOT send
    await logger.logEvent('g1', 'COMMAND', 'Ignored debug', { foo: 'bar' }, 'DEBUG');
    expect(sendSpy).not.toHaveBeenCalled();

    // Meets threshold (INFO >= INFO) -> should send
    await logger.logEvent('g1', 'COMMAND', 'Executed /ping', { User: 'TestUser' }, 'INFO');
    expect(sendSpy).toHaveBeenCalledTimes(1);
    const payload = sendSpy.mock.calls[0]![0];
    expect(payload.embeds[0].toJSON().title).toContain('[INFO] [COMMAND] Executed /ping');

    findUniqueSpy.mockRestore();
    fetchSpy.mockRestore();
  });
});
