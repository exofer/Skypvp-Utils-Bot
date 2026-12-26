import { describe, it, expect, vi, beforeEach } from 'vitest';
import { shouldDeliverLog, DiscordLoggingService, discordLogger } from '../src/services/logging.js';
import { prisma } from '../src/db/prisma.js';
import { client, commands } from '../src/bot.js';
import { handleInteraction } from '../src/events/interactionCreate.js';
import { checkPermission } from '../src/permissions/guard.js';
import { PermissionLevel } from '../src/permissions/levels.js';
import { logsOwnerCommand } from '../src/commands/owner/logsOwner.js';
import { ApplicationCommandOptionType } from 'discord.js';

vi.mock('../src/db/prisma.js', () => ({
  prisma: {
    logConfiguration: { findUnique: vi.fn(), findMany: vi.fn(), upsert: vi.fn() },
    guildConfig: { upsert: vi.fn() },
    $transaction: vi.fn(),
    adminAuditLog: { create: vi.fn(), findMany: vi.fn() },
  },
}));
vi.mock('../src/bot.js', () => ({ client: { channels: { fetch: vi.fn() } }, commands: new Map() }));
vi.mock('../src/permissions/guard.js', () => ({ checkPermission: vi.fn() }));
vi.mock('../src/utils/logger.js', () => ({
  createLogger: () => ({ warn: vi.fn(), error: vi.fn() }),
}));

describe('DiscordLoggingService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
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
      guildId: 'g1',
      isSendable: () => true,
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
    expect(payload.embeds[0].toJSON()).toMatchObject({
      title: 'Executed /ping', author: { name: 'COMMAND • INFO' },
      fields: [{ name: 'User', value: 'TestUser', inline: true }],
    });
    expect(payload.allowedMentions).toEqual({ parse: [] });

    findUniqueSpy.mockRestore();
    fetchSpy.mockRestore();
  });
});

describe('Discord log delivery and diagnostics', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  const config = { guildId: 'guild', channelId: 'logs', enabled: true, level: 'INFO' };

  it('reports why a record was skipped before trying to fetch a channel', async () => {
    const lookup = vi.mocked(prisma.logConfiguration.findUnique);
    lookup.mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...config, enabled: false } as any)
      .mockResolvedValueOnce({ ...config, level: 'WARN' } as any);
    for (const result of ['unconfigured', 'disabled', 'filtered']) {
      expect(await discordLogger.logEvent('guild', 'ADMIN', 'Test')).toBe(result);
    }
    expect(client.channels.fetch).not.toHaveBeenCalled();
  });

  it('prevents delivery to another server and reports rejected sends', async () => {
    vi.mocked(prisma.logConfiguration.findUnique).mockResolvedValue(config as any);
    const send = vi.fn().mockRejectedValue(new Error('Missing permissions'));
    const channel = { isSendable: () => true, send };
    vi.mocked(client.channels.fetch)
      .mockResolvedValueOnce({ ...channel, guildId: 'other' } as any)
      .mockResolvedValueOnce({ ...channel, guildId: 'guild' } as any);
    expect(await discordLogger.logEvent('guild', 'SYSTEM', 'Test')).toBe('unavailable');
    expect(send).not.toHaveBeenCalled();
    expect(await discordLogger.logEvent('guild', 'SYSTEM', 'Test')).toBe('failed');
  });

  it('keeps large events within embed limits and masks secrets in structured and plain text', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    vi.mocked(prisma.logConfiguration.findUnique).mockResolvedValue(config as any);
    vi.mocked(client.channels.fetch).mockResolvedValue({ guildId: 'guild', isSendable: () => true, send } as any);
    const details = {
      Config: { password: 'secret-value', proxy: 'socks5://alice:pass@host' },
      Reason: 'token=hidden-value https://discord.com/api/webhooks/123/hide-me',
      ...Object.fromEntries(Array.from({ length: 30 }, (_, index) => [String(index), 'x'.repeat(1800)])),
    };
    expect(await discordLogger.logEvent('guild', 'SYSTEM', 'x'.repeat(400), details)).toBe('sent');
    const embed = send.mock.calls[0]![0].embeds[0];
    expect(embed.length).toBeLessThanOrEqual(6000);
    expect(embed.toJSON().fields.length).toBeLessThanOrEqual(25);
    expect(JSON.stringify(embed.toJSON())).not.toMatch(/secret-value|alice:pass|hidden-value|hide-me/);
  });

  it('does not change any routes if a later channel would expose private logs', async () => {
    let created = 0;
    const create = vi.fn(async () => {
      const id = String(++created);
      return { id, permissionsFor: () => ({ has: () => id === '3' }) };
    });
    const editReply = vi.fn();
    await logsOwnerCommand.execute({
      guildId: 'guild',
      guild: {
        id: 'guild',
        roles: { everyone: { id: 'guild' } },
        members: { me: { permissions: { has: () => true } } },
        channels: { fetch: vi.fn(async () => []), create },
      },
      client: { user: { id: 'bot' } },
      options: { getSubcommand: () => 'autosetup', getString: () => null },
      deferReply: vi.fn(), editReply,
    } as any);
    expect(create).toHaveBeenCalledTimes(3);
    expect(editReply.mock.calls[0]![0].embeds[0].data.description).toContain('<#3>');
    expect(prisma.logConfiguration.upsert).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('explains an INFO test blocked by the severity threshold', async () => {
    vi.mocked(prisma.logConfiguration.findUnique).mockResolvedValue({ ...config, level: 'ERROR' } as any);
    const editReply = vi.fn();
    await logsOwnerCommand.execute({
      guildId: 'guild', user: { id: 'tester' }, deferReply: vi.fn(), editReply,
      options: { getSubcommand: () => 'test', getString: () => 'ADMIN' },
    } as any);
    expect(editReply.mock.calls[0]![0].embeds[0].data.description).toContain('/ownerlogs level');
    expect(client.channels.fetch).not.toHaveBeenCalled();
  });
});

describe('Command log routing', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    commands.clear();
    vi.mocked(checkPermission).mockResolvedValue({ allowed: true });
  });

  function invoke(name: string, execute: () => Promise<void>, subcommand = 'set') {
    commands.set(name, { permission: PermissionLevel.OWNER, execute } as any);
    return handleInteraction({
      isChatInputCommand: () => true,
      commandName: name,
      guildId: 'guild',
      user: { id: 'owner', tag: 'owner' },
      id: 'interaction',
      channelId: 'channel',
      options: {
        getSubcommand: () => subcommand,
        data: [
          { type: ApplicationCommandOptionType.User, name: 'user', value: '123' },
          { type: ApplicationCommandOptionType.String, name: 'password', value: 'private-value' },
        ],
      },
      reply: vi.fn(async () => {}),
    } as any);
  }

  it('exposes the dedicated TRADE destination and keeps handled listing events out of general command logs', async () => {
    const channel = logsOwnerCommand.data.toJSON().options?.find((sub) => sub.name === 'channel') as any;
    expect(channel.options.find((opt: any) => opt.name === 'category').choices)
      .toContainEqual({ name: 'TRADE', value: 'TRADE' });
    const send = vi.spyOn(discordLogger, 'logEvent').mockResolvedValue('sent');
    await invoke('trade', async () => {});
    await invoke('trades', async () => {});
    expect(send).not.toHaveBeenCalled();
    await invoke('tradeadmin', async () => {}, 'set');
    expect(send).toHaveBeenCalledWith('guild', 'TRADE', 'Handled /tradeadmin set', expect.any(Object), 'INFO');
    await invoke('trade', async () => { throw new Error('test failure'); });
    expect(send).toHaveBeenLastCalledWith('guild', 'TRADE', expect.stringContaining('Failed /trade'), expect.any(Object), 'ERROR');
  });

  it.each(['set', 'remove', 'list', 'clear'])('keeps /gwinner %s out of Discord on completion, denial and failure', async (sub) => {
    const send = vi.spyOn(discordLogger, 'logEvent').mockResolvedValue('sent');
    await invoke('gwinner', async () => {}, sub);
    await invoke('gwinner', async () => { throw new Error('Test exception'); }, sub);
    vi.mocked(checkPermission).mockResolvedValueOnce({ allowed: false });
    await invoke('gwinner', async () => {}, sub);
    expect(send).not.toHaveBeenCalled();
    expect(prisma.adminAuditLog.create).toHaveBeenCalledTimes(2);
    expect(prisma.adminAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'CMD:gwinner', details: expect.stringContaining('"subcommand":"' + sub + '"') }),
    });
  });

  it('reports denied privileged commands as warnings without executing them', async () => {
    const send = vi.spyOn(discordLogger, 'logEvent').mockResolvedValue('sent');
    vi.mocked(checkPermission).mockResolvedValueOnce({ allowed: false, reason: 'Owner only' });
    const execute = vi.fn();
    await invoke('ownerlogs', execute, 'view');
    expect(execute).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith('guild', 'OWNER', 'Denied /ownerlogs view',
      expect.objectContaining({ Reason: 'Owner only' }), 'WARN');
  });

  it('records one result per command, includes targets and timing, and protects private input', async () => {
    const send = vi.spyOn(discordLogger, 'logEvent').mockResolvedValue('sent');
    await invoke('owneraccount', async () => { expect(send).not.toHaveBeenCalled(); }, 'configure');
    expect(send).toHaveBeenCalledWith('guild', 'OWNER', 'Handled /owneraccount configure',
      expect.objectContaining({ Duration: expect.stringMatching(/^\d+ ms$/), Targets: '<@123>', Channel: '<#channel>' }), 'INFO');
    expect(JSON.stringify(send.mock.calls)).not.toContain('private-value');
    expect(JSON.stringify(vi.mocked(prisma.adminAuditLog.create).mock.calls)).not.toContain('private-value');

    await invoke('ownerlogs', async () => { throw new Error('private-value'); }, 'view');
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith('guild', 'SYSTEM', 'Failed /ownerlogs view',
      expect.objectContaining({ Interaction: 'interaction' }), 'ERROR');
    expect(JSON.stringify(send.mock.calls)).not.toContain('private-value');
  });

  it('excludes private commands before applying the Discord export limit and redacts old options', async () => {
    vi.mocked(prisma.adminAuditLog.findMany).mockResolvedValue([{
      id: 'audit', createdAt: new Date(), userId: 'owner', action: 'CMD:owneraccount',
      details: JSON.stringify({ options: [{ name: 'password', value: 'old-value' }] }),
    }] as any);
    const editReply = vi.fn();
    await logsOwnerCommand.execute({
      guildId: 'guild', deferReply: vi.fn(), editReply,
      options: { getSubcommand: () => 'export', getInteger: () => 10 },
    } as any);
    expect(prisma.adminAuditLog.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { guildId: 'guild', action: { notIn: ['CMD:gwinner'] } }, take: 10,
    }));
    const file = editReply.mock.calls[0]![0].files[0].attachment.toString();
    expect(file).toContain('CMD:owneraccount');
    expect(file).not.toContain('old-value');
  });
});
