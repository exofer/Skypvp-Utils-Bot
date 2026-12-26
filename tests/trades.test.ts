import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { tradeCommands, tradeOfferButton } from '../src/commands/public/trade.js';
import { PermissionLevel } from '../src/permissions/levels.js';
import { OFFER_PREFIX } from '../src/services/trades.js';

vi.mock('../src/db/prisma.js', () => ({ get prisma() { return db; } }));
vi.mock('../src/permissions/guard.js', () => ({ checkPermission: vi.fn(async () => ({ allowed: true })) }));
vi.mock('../src/utils/logger.js', () => ({ createLogger: () => ({ error: vi.fn(), warn: vi.fn() }) }));

let db: PrismaClient;
let directory: string;

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'skypvp-trades-'));
  const url = `file:${join(directory, 'trades.db')}`;
  execFileSync(process.execPath, [
    'node_modules/prisma/build/index.js', 'db', 'push', '--skip-generate',
  ], { env: { ...process.env, DATABASE_URL: url } });
  db = new PrismaClient({ datasourceUrl: url });
}, 30_000);

afterAll(async () => {
  await db?.$disconnect();
  if (directory) rmSync(directory, { recursive: true, force: true });
});

beforeEach(async () => {
  await db.tradeListing.deleteMany();
  await db.guildConfig.deleteMany();
  await db.minecraftLink.deleteMany();
});

function server(id = 'guild') {
  const channels = new Map<string, any>();
  const guild = {
    id,
    members: {
      me: { id: 'bot' },
      fetch: vi.fn(async (id: string) => ({ id })),
    },
    channels: { fetch: vi.fn(async (id: string) => channels.get(id) ?? null) },
  };
  const threads: any[] = [];
  const permissions = vi.fn(() => ({ has: (_flag: unknown) => true }));
  const channel = {
    id: 'trade-' + id, guild, type: ChannelType.GuildText, permissionsFor: permissions,
    send: vi.fn(async (_payload: any) => ({ id: 'message-' + channels.size, delete: vi.fn(async () => {}) })),
    messages: { edit: vi.fn() },
    threads: {
      create: vi.fn(async (_options: any) => {
        const thread = {
          id: 'thread-' + threads.length, type: ChannelType.PrivateThread, parentId: 'trade-' + id,
          members: { add: vi.fn(async (_id: string) => {}) },
          send: vi.fn(), edit: vi.fn(), delete: vi.fn(async () => {}), setArchived: vi.fn(),
        };
        threads.push(thread);
        channels.set(thread.id, thread);
        return thread;
      }),
    },
  };
  channels.set(channel.id, channel);

  async function slash(command: string, userId: string, options: Record<string, any> = {}) {
    const editReply = vi.fn();
    const module = tradeCommands.find((c) => c.data.name === command)!;
    await module.execute({
      guild, guildId: id, user: { id: userId },
      deferReply: vi.fn(), editReply,
      options: {
        getString: (key: string) => options[key] ?? null,
        getChannel: () => channel,
        getUser: () => options.user,
        getInteger: () => options.page,
        getSubcommand: () => options.sub,
        getBoolean: () => options.sold,
      },
    } as any);
    return editReply.mock.calls[0]![0];
  }
  async function offer(listing: { id: string; messageId: string | null }, userId: string) {
    const editReply = vi.fn();
    await tradeOfferButton.execute({
      customId: OFFER_PREFIX + listing.id, guild, guildId: id, channel, user: { id: userId },
      message: { id: listing.messageId }, deferReply: vi.fn(), editReply,
    } as any);
    return editReply.mock.calls[0]![0];
  }
  async function post() {
    await slash('tradeadmin', 'admin', { sub: 'set' });
    await slash('trade', 'seller', { item: 'Diamond Sword', asking_price: '2.5m', currency: 'igm' });
    return db.tradeListing.findFirstOrThrow({ where: { guildId: id } });
  }
  return { guild, channel, threads, permissions, slash, offer, post };
}

describe('Player trading', () => {
  it('defines the public listing, browser and close commands and the admin-only settings', () => {
    const data = tradeCommands.map((c) => c.data.toJSON());
    expect(data.map((command) => command.name)).toEqual(['trade', 'trades', 'tradeclose', 'tradeadmin']);
    expect(data[0]!.options!.map((option) => option.name)).toEqual(['item', 'asking_price', 'currency']);
    expect((data[0]!.options![2] as any).choices.map((option: any) => option.value)).toEqual(['gold', 'igm']);
    expect(tradeCommands[3]!.permission).toBe(PermissionLevel.ADMIN);
    expect(data[3]!.options!.map((option) => option.name)).toEqual(['set', 'view', 'disable', 'remove']);
  });

  it('validates price and configuration, posts an offer button, and lists the trade', async () => {
    const s = server();
    const input = { item: 'Helmet', asking_price: '1,000', currency: 'gold' };
    await s.slash('trade', 'seller', input);
    expect(s.channel.send).not.toHaveBeenCalled();
    await s.slash('tradeadmin', 'admin', { sub: 'set' });
    for (const asking_price of ['0', '-5', '0.00k', 'too much', '10,3']) {
      await s.slash('trade', 'seller', { ...input, asking_price });
    }
    expect(s.channel.send).not.toHaveBeenCalled();
    await s.slash('trade', 'seller', input);
    const listing = await db.tradeListing.findFirstOrThrow();
    const post = s.channel.send.mock.calls[0]![0];
    expect(post.components[0].toJSON().components[0]).toMatchObject({ label: 'Offer', custom_id: OFFER_PREFIX + listing.id });
    expect(JSON.stringify(post.embeds)).toContain('1,000 Gold');
    expect(post.allowedMentions.parse).toEqual([]);
    const view = await s.slash('trades', 'buyer');
    expect(view.embeds[0].data.fields[0].value).toContain(listing.messageId);
  });

  it('creates one private conversation per buyer, asks for an IGN and never exposes it in the listing', async () => {
    const s = server();
    await db.minecraftLink.create({ data: { guildId: 'guild', userId: 'buyer', ign: 'SkyGuy', ignKey: 'skyguy' } });
    const listing = await s.post();
    await s.offer(listing, 'seller');
    await s.offer({ ...listing, messageId: 'wrong' }, 'other');
    await server('other').offer(listing, 'buyer');
    expect(s.channel.threads.create).not.toHaveBeenCalled();
    await Promise.all([s.offer(listing, 'buyer'), s.offer(listing, 'buyer')]);
    expect(s.channel.threads.create).toHaveBeenCalledTimes(1);
    expect(s.channel.threads.create).toHaveBeenCalledWith(expect.objectContaining({
      type: ChannelType.PrivateThread, invitable: false,
    }));
    expect(s.channel.threads.create.mock.calls[0]![0]).not.toHaveProperty('startMessage');
    const thread = s.threads[0];
    expect(thread.members.add.mock.calls).toEqual([['seller'], ['buyer']]);
    expect(thread.send.mock.calls[0][0].content).toContain('SkyGuy');
    expect(JSON.stringify(s.channel.send.mock.calls)).not.toContain('SkyGuy');
    expect(await s.offer(listing, 'buyer')).toContain('<#thread-0>');
    await s.offer(listing, 'other');
    expect(s.threads).toHaveLength(2);
    expect(s.threads[1].members.add.mock.calls).toEqual([['seller'], ['other']]);
    expect(s.threads[1].send.mock.calls[0][0].content).toContain('IGN');
    expect(s.threads[1].send.mock.calls[0][0].content).not.toContain('SkyGuy');
  });

  it('prevents other sellers or admins in other guilds from closing, and archives every conversation on sale', async () => {
    const s = server();
    const listing = await s.post();
    await s.offer(listing, 'buyer');
    await s.offer(listing, 'buyer2');
    await s.slash('tradeclose', 'stranger', { listing: listing.id });
    await server('other').slash('tradeadmin', 'admin', { sub: 'remove', listing: listing.id });
    expect(s.channel.messages.edit).not.toHaveBeenCalled();
    expect((await db.tradeListing.findUniqueOrThrow({ where: { id: listing.id } })).status).toBe('OPEN');
    await s.slash('tradeclose', 'seller', { listing: listing.id, sold: true });
    expect(s.channel.messages.edit.mock.calls[0]![1].components[0].toJSON().components[0].disabled).toBe(true);
    expect((await db.tradeListing.findUniqueOrThrow({ where: { id: listing.id } })).status).toBe('SOLD');
    for (const thread of s.threads) {
      expect(thread.edit).toHaveBeenCalledWith(expect.objectContaining({ locked: true, archived: true }));
    }
    expect(await s.offer(listing, 'buyer3')).toContain('closed');
    expect(s.threads).toHaveLength(2);
  });

  it('supports pausing, resuming and moderating open listings', async () => {
    const s = server();
    const listing = await s.post();
    await s.slash('tradeadmin', 'admin', { sub: 'disable' });
    await s.offer(listing, 'buyer');
    expect(s.threads).toHaveLength(0);
    await s.slash('tradeadmin', 'admin', { sub: 'set' });
    await s.offer(listing, 'buyer');
    expect(s.threads).toHaveLength(1);
    const status = await s.slash('tradeadmin', 'admin', { sub: 'view' });
    expect(status.embeds[0].data.fields.slice(0, 2).map((f: any) => f.value)).toEqual(['1', '1']);
    await s.slash('tradeadmin', 'admin', { sub: 'remove', listing: listing.id });
    const edited = s.channel.messages.edit.mock.calls[0]![1];
    expect(edited.components).toEqual([]);
    expect(JSON.stringify(edited.embeds)).not.toContain('Diamond Sword');
  });

  it('discards an in-progress thread if the seller closes while Discord is creating it', async () => {
    const s = server();
    const listing = await s.post();
    const create = s.channel.threads.create.getMockImplementation()!;
    s.channel.threads.create.mockImplementationOnce(async (options) => {
      await s.slash('tradeclose', 'seller', { listing: listing.id });
      return create(options);
    });
    await s.offer(listing, 'buyer');
    expect(s.threads[0].delete).toHaveBeenCalledOnce();
    expect(await db.tradeOffer.count()).toBe(0);
  });

  it('rejects incomplete permissions and cleans up a failed post or a failed private invite', async () => {
    const s = server();
    s.permissions.mockReturnValueOnce({ has: (flag) => flag !== PermissionFlagsBits.CreatePrivateThreads });
    const blocked = await s.slash('tradeadmin', 'admin', { sub: 'set' });
    expect(blocked).toContain('Create Private Threads');
    expect(await db.guildConfig.count()).toBe(0);
    await s.slash('tradeadmin', 'admin', { sub: 'set' });
    s.channel.send.mockRejectedValueOnce(new Error('No access'));
    await s.slash('trade', 'seller', { item: 'Gold', asking_price: '500', currency: 'igm' });
    expect(await db.tradeListing.count()).toBe(0);
    const listing = await s.post();
    const create = s.channel.threads.create.getMockImplementation()!;
    s.channel.threads.create.mockImplementationOnce(async (options) => {
      const thread = await create(options);
      thread.members.add.mockRejectedValueOnce(new Error('Cannot add member'));
      return thread;
    });
    await s.offer(listing, 'buyer');
    expect(s.threads[0].delete).toHaveBeenCalledOnce();
    expect(await db.tradeOffer.count()).toBe(0);
    await s.offer(listing, 'buyer');
    expect(await db.tradeOffer.count()).toBe(1);
  });
});
