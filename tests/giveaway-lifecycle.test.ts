import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GiveawayService } from '../src/services/giveaway.js';
import { buttonHandlers, commands, modalHandlers } from '../src/bot.js';
import { handleInteraction } from '../src/events/interactionCreate.js';
import { giveawayCommand, giveawayCustomizeModal, giveawayRerollButton } from '../src/commands/admin/giveaway.js';
import { giveawayHostCommand } from '../src/commands/admin/giveawayHost.js';
import { checkPermission } from '../src/permissions/guard.js';
import { PermissionLevel } from '../src/permissions/levels.js';

vi.mock('../src/db/prisma.js', () => ({ get prisma() { return database; } }));
vi.mock('../src/bot.js', () => ({
  client: { channels: { fetch: vi.fn(async () => null) } },
  commands: new Map(),
  buttonHandlers: [],
  modalHandlers: [],
}));
vi.mock('../src/services/system.js', () => ({
  systemService: {
    isOwner: (id: string) => id === 'owner',
    isMaintenance: () => false,
    isBlacklisted: () => false,
  },
}));
vi.mock('../src/services/logging.js', () => ({ discordLogger: { logEvent: vi.fn(async () => {}) } }));

const service = new GiveawayService();
let directory: string;
let database: PrismaClient;

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'skypvp-giveaway-'));
  const url = `file:${join(directory, 'test.db')}`;
  execFileSync(process.execPath, [
    'node_modules/prisma/build/index.js', 'db', 'push', '--skip-generate',
  ], { env: { ...process.env, DATABASE_URL: url } });
  database = new PrismaClient({ datasourceUrl: url });
  commands.set('giveaway', giveawayCommand);
  commands.set('giveaway-host', giveawayHostCommand);
  buttonHandlers.push(giveawayRerollButton);
  modalHandlers.push(giveawayCustomizeModal);
}, 30_000);

afterAll(async () => {
  await database?.$disconnect();
  if (directory) rmSync(directory, { recursive: true, force: true });
});

beforeEach(async () => {
  await database.giveawayHost.deleteMany();
  await database.giveaway.deleteMany();
});

function command(name: string, sub: string, userId: string, giveawayId = '') {
  return {
    isChatInputCommand: () => true,
    commandName: name,
    guildId: 'guild',
    user: { id: userId },
    memberPermissions: { has: () => userId === 'admin' },
    options: {
      getSubcommand: () => sub,
      getUser: () => ({ id: 'host', bot: false }),
      getMember: () => ({ id: 'host' }),
      getString: (key: string) => ({ giveaway_id: giveawayId, prize: 'Gold', duration: '1h' }[key] ?? null),
      getInteger: () => null,
      getChannel: () => null,
      getRole: () => null,
      getFocused: () => '',
    },
    reply: vi.fn(),
    deferReply: vi.fn(),
    editReply: vi.fn(),
    respond: vi.fn(),
  };
}

describe('Giveaway host access', () => {
  it('allows only admins or owners to grant access, limits grants to one guild and revokes immediately', async () => {
    expect(giveawayHostCommand.data.toJSON().options?.map((option) => option.name)).toEqual(['grant', 'revoke', 'list']);
    const host = command('giveaway', 'list', 'host');
    await handleInteraction(command('giveaway-host', 'grant', 'host') as any);
    expect((await checkPermission(host as any, giveawayCommand.permission)).allowed).toBe(false);

    await handleInteraction(command('giveaway-host', 'grant', 'admin') as any);
    await handleInteraction(command('giveaway-host', 'grant', 'owner') as any);
    expect(await database.giveawayHost.count()).toBe(1);
    expect((await checkPermission(host as any, giveawayCommand.permission)).allowed).toBe(true);
    expect((await checkPermission({ ...host, guildId: 'other' } as any, giveawayCommand.permission)).allowed).toBe(false);
    expect((await checkPermission(host as any, PermissionLevel.ADMIN)).allowed).toBe(false);
    expect((await checkPermission(host as any, PermissionLevel.OWNER)).allowed).toBe(false);

    const list = command('giveaway-host', 'list', 'admin');
    await handleInteraction(list as any);
    expect(list.editReply.mock.calls[0]![0].embeds[0].data.description).toContain('<@host>');
    await handleInteraction(command('giveaway-host', 'revoke', 'admin') as any);
    expect((await checkPermission(host as any, giveawayCommand.permission)).allowed).toBe(false);
  });

  it('scopes slash commands, autocomplete, buttons and modals to the host’s own giveaways', async () => {
    const mine = await createGiveaway();
    const other = await createGiveaway();
    await database.giveaway.update({ where: { id: other.id }, data: { hostId: 'other' } });
    await handleInteraction(command('giveaway-host', 'grant', 'admin') as any);
    const host = command('giveaway', 'end', 'host', other.id);
    await giveawayCommand.autocomplete!(host as any);
    expect(host.respond).toHaveBeenCalledWith([expect.objectContaining({ value: mine.id })]);
    await handleInteraction(host as any);
    expect((await database.giveaway.findUniqueOrThrow({ where: { id: other.id } })).status).toBe('ACTIVE');
    await handleInteraction(command('giveaway', 'end', 'host', mine.id) as any);
    await handleInteraction(command('giveaway', 'end', 'admin', other.id) as any);

    const button = {
      ...host, isChatInputCommand: () => false, isAutocomplete: () => false, isButton: () => true,
      customId: 'giveaway_reroll:' + other.id,
    };
    await handleInteraction(button as any);
    const history = async (id: string) => JSON.parse((await database.giveaway.findUniqueOrThrow({ where: { id } })).winnerHistoryIds!);
    expect(await history(other.id)).toHaveLength(1);
    button.customId = 'giveaway_reroll:' + mine.id;
    await handleInteraction(button as any);
    expect(await history(mine.id)).toHaveLength(2);

    await handleInteraction(command('giveaway-host', 'revoke', 'admin') as any);
    await handleInteraction(button as any);
    expect(await history(mine.id)).toHaveLength(2);
    const modal = {
      ...button, isButton: () => false, isModalSubmit: () => true,
      customId: 'giveaway_customize_modal:' + mine.id, reply: vi.fn(), deferReply: vi.fn(),
    };
    await handleInteraction(modal as any);
    expect(modal.reply).toHaveBeenCalled();
    expect(modal.deferReply).not.toHaveBeenCalled();
  });

  it('checks the host’s channel and role permissions before posting', async () => {
    await handleInteraction(command('giveaway-host', 'grant', 'admin') as any);
    const send = vi.fn(async () => ({ id: 'post' }));
    const canSend = vi.fn(() => false);
    const channel = { id: 'channel', send, isSendable: () => true, isThread: () => false, permissionsFor: () => ({ has: canSend }) };
    const create = {
      ...command('giveaway', 'create', 'host'),
      channel,
      guild: { channels: { resolve: () => channel } },
    };
    await handleInteraction(create as any);
    expect(send).not.toHaveBeenCalled();
    canSend.mockImplementation((flags?: unknown) => Array.isArray(flags));
    const role = { id: 'private-role', mentionable: false };
    await handleInteraction({
      ...create, options: { ...create.options, getRole: (name: string) => name === 'ping_role' ? role : null },
    } as any);
    expect(send).not.toHaveBeenCalled();
    await handleInteraction(create as any);
    expect(send).toHaveBeenCalledOnce();
    expect(await database.giveaway.findFirst()).toMatchObject({ guildId: 'guild', hostId: 'host' });
  });
});

function createGiveaway(status = 'ACTIVE', winnerIds: string | null = null) {
  return database.giveaway.create({
    data: {
      guildId: 'guild',
      channelId: 'channel',
      hostId: 'host',
      prize: 'Gold',
      status,
      winnerCount: 1,
      winnerIds,
      endsAt: new Date(Date.now() + 60_000),
      entries: { create: ['u1', 'u2', 'u3'].map((userId) => ({ userId })) },
    },
  });
}

describe('Giveaway lifecycle', () => {
  it('excludes original and rerolled winners from every later draw', async () => {
    const { id } = await createGiveaway();
    const first = await service.endGiveaway(id);
    const second = await service.rerollGiveaway(id);
    const third = await service.rerollGiveaway(id, 3);
    expect(first.winners).toHaveLength(1);
    expect(second.winners).toHaveLength(1);
    expect(third.winners).toHaveLength(1);
    const allWinners = [...first.winners, ...second.winners, ...third.winners];
    expect(new Set(allWinners)).toEqual(new Set(['u1', 'u2', 'u3']));

    const exhausted = await service.rerollGiveaway(id);
    expect(exhausted).toMatchObject({ ok: false, winners: [], error: expect.stringContaining('No eligible entrants') });
    const saved = await database.giveaway.findUniqueOrThrow({ where: { id } });
    expect(saved.winnerIds).toBe(JSON.stringify(third.winners));
    expect(saved.winnerHistoryIds).toBe(JSON.stringify(allWinners));
  });

  it('uses the saved winner from a legacy giveaway and serializes concurrent rerolls', async () => {
    const { id } = await createGiveaway('ENDED', '["u1"]');
    const results = await Promise.all([service.rerollGiveaway(id), service.rerollGiveaway(id)]);
    expect(results.every((result) => result.ok)).toBe(true);
    expect(results.flatMap((result) => result.winners).sort()).toEqual(['u2', 'u3']);
  });

  it('prevents ending a cancelled giveaway and cancelling an ended one', async () => {
    const { id: cancelled } = await createGiveaway();
    expect(await service.cancelGiveaway(cancelled)).toMatchObject({ status: 'CANCELLED' });
    expect(await service.endGiveaway(cancelled)).toMatchObject({ ok: false });
    expect(await database.giveaway.findUnique({ where: { id: cancelled } })).toMatchObject({
      status: 'CANCELLED', winnerIds: null,
    });

    const { id: ended } = await createGiveaway();
    expect(await service.endGiveaway(ended)).toMatchObject({ ok: true });
    expect(await service.cancelGiveaway(ended)).toBeNull();
    expect(await service.endGiveaway(ended)).toMatchObject({ ok: false });
  });

  it('keeps an active giveaway open when the monitor sees an extended deadline', async () => {
    const { id } = await createGiveaway();
    expect(await service.endGiveaway(id, true)).toMatchObject({ ok: false });
    expect(await database.giveaway.findUnique({ where: { id } })).toMatchObject({ status: 'ACTIVE' });
  });
});
