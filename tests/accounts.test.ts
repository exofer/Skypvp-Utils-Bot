import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountCommands } from '../src/commands/public/accounts.js';
import { PermissionLevel } from '../src/permissions/levels.js';
import { checkPermission } from '../src/permissions/guard.js';
import type { ChatInputCommandInteraction } from 'discord.js';

vi.mock('../src/db/prisma.js', () => ({ get prisma() { return db; } }));
vi.mock('../src/permissions/guard.js', () => ({ checkPermission: vi.fn() }));
vi.mock('../src/utils/logger.js', () => ({ createLogger: () => ({ error: vi.fn(), warn: vi.fn() }) }));

let db: PrismaClient;
let directory: string;

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'skypvp-links-'));
  const url = `file:${join(directory, 'links.db')}`;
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
  await db.minecraftLink.deleteMany();
  vi.mocked(checkPermission).mockResolvedValue({ allowed: true });
});

function player(id = 'player', nickname: string | null = null, guildId = 'guild') {
  const member = {
    id,
    guild: { id: guildId },
    nickname,
    setNickname: vi.fn(async (name: string | null) => { member.nickname = name; }),
  };
  return member;
}

function request(
  member: ReturnType<typeof player>,
  command: string,
  ign?: string,
  target?: string
) {
  const user = { id: member.id };
  const button = {
    user, guildId: member.guild.id, customId: 'ign_confirm:prompt',
    update: vi.fn(), deferUpdate: vi.fn(),
  };
  const awaitMessageComponent = vi.fn().mockResolvedValue(button);
  const interaction = {
    user, id: 'prompt', guildId: member.guild.id,
    guild: { id: member.guild.id, members: { fetch: vi.fn(async () => member) } },
    options: { getString: () => ign ?? null, getUser: () => target ? { id: target } : null },
    deferReply: vi.fn(),
    reply: vi.fn(),
    editReply: vi.fn(async (_payload: any) => ({ awaitMessageComponent })),
  };
  const module = accountCommands.find((entry) => entry.data.name === command)!;
  return {
    interaction, button, awaitMessageComponent,
    run: () => module.execute(interaction as unknown as ChatInputCommandInteraction),
    result: () => interaction.editReply.mock.calls.at(-1)?.[0],
  };
}

describe('Minecraft account commands', () => {
  it('exposes all four commands to members with the right options', () => {
    const data = accountCommands.map((command) => command.data.toJSON());
    expect(data.map((item) => item.name)).toEqual(['linkacc', 'showign', 'unlink', 'rename']);
    expect(data[0]!.options?.[0]).toMatchObject({ name: 'ign', required: true });
    expect(data[1]!.options?.[0]).toMatchObject({ name: 'user' });
    expect(data.every((item) => item.dm_permission === false)).toBe(true);
    expect(accountCommands.every((command) => command.permission === PermissionLevel.PUBLIC)).toBe(true);
  });

  it('requires private confirmation before the first write and accepts only the invoking member', async () => {
    const member = player('player', 'Old nickname');
    const req = request(member, 'linkacc', 'Sky_123');
    const checks = vi.fn();
    req.awaitMessageComponent.mockImplementationOnce(async ({ filter }) => {
      checks(filter(req.button), filter({ ...req.button, user: { id: 'other' } }), filter({ ...req.button, guildId: 'other' }));
      expect(await db.minecraftLink.count()).toBe(0);
      expect(member.setNickname).not.toHaveBeenCalled();
      return req.button;
    });
    await req.run();
    expect(checks).toHaveBeenCalledWith(true, false, false);
    expect(req.interaction.deferReply).toHaveBeenCalledWith({ ephemeral: true });
    const preview = req.interaction.editReply.mock.calls[0]![0];
    expect(preview.embeds[0].data.description).toContain('Sky_123');
    expect(preview.components[0].toJSON().components.map((c: any) => c.custom_id))
      .toEqual(['ign_confirm:prompt', 'ign_cancel:prompt']);
    expect(member.nickname).toBe('Sky_123');
    expect(await db.minecraftLink.findFirst()).toMatchObject({
      guildId: 'guild', userId: 'player', ign: 'Sky_123', previousNickname: 'Old nickname',
    });
    expect(req.result().components).toEqual([]);
  });

  it('leaves the database and nickname alone on invalid input, cancellation, expiry or loss of permission', async () => {
    const member = player();
    const invalid = request(member, 'linkacc', '@everyone');
    await invalid.run();
    expect(invalid.awaitMessageComponent).not.toHaveBeenCalled();
    const cancelled = request(member, 'linkacc', 'Alex');
    cancelled.button.customId = 'ign_cancel:prompt';
    await cancelled.run();
    expect(cancelled.button.update).toHaveBeenCalledWith(expect.objectContaining({ components: [] }));
    const timeout = request(member, 'linkacc', 'Alex');
    timeout.awaitMessageComponent.mockRejectedValueOnce(new Error('time'));
    await timeout.run();
    expect(timeout.result().components).toEqual([]);
    vi.mocked(checkPermission).mockResolvedValueOnce({ allowed: false });
    await request(member, 'linkacc', 'Alex').run();
    expect(member.setNickname).not.toHaveBeenCalled();
    expect(await db.minecraftLink.count()).toBe(0);
  });

  it('preserves the initial nickname through renames and releases the IGN on unlink', async () => {
    const member = player('player', 'Original');
    await request(member, 'linkacc', 'Alex').run();
    await request(member, 'rename', 'NewName').run();
    expect(member.nickname).toBe('NewName');
    const lookup = request(player('viewer'), 'showign', undefined, member.id);
    await lookup.run();
    expect(lookup.interaction.reply.mock.calls[0]![0].embeds[0].data.description).toContain('NewName');
    await request(member, 'unlink').run();
    expect(member.nickname).toBe('Original');
    expect(await db.minecraftLink.count()).toBe(0);
    await request(player('other'), 'linkacc', 'newname').run();
    expect(await db.minecraftLink.findFirst()).toMatchObject({ userId: 'other', ign: 'newname' });
  });

  it('handles unavailable Discord nickname permissions and supports retry with /rename', async () => {
    const member = player();
    member.setNickname.mockRejectedValueOnce(new Error('Missing Permissions'));
    const link = request(member, 'linkacc', 'Alex');
    await link.run();
    expect(link.result().embeds[0].data.description).toContain('/rename');
    const self = request(member, 'showign');
    await self.run();
    expect(self.interaction.reply.mock.calls[0]![0].embeds[0].data.description).toContain('Alex');
    await request(member, 'rename').run();
    expect(member.nickname).toBe('Alex');
    await request(member, 'unlink').run();
    expect(member.nickname).toBeNull();
  });

  it('protects a later nickname change when unlinking', async () => {
    const member = player();
    await request(member, 'linkacc', 'Alex').run();
    member.nickname = 'New nickname';
    await request(member, 'unlink').run();
    expect(member.nickname).toBe('New nickname');
    expect(await db.minecraftLink.count()).toBe(0);
  });

  it('isolates guilds and rejects duplicate IGNs case-insensitively, including on rename', async () => {
    await request(player(), 'linkacc', 'Alex').run();
    const otherGuild = player('player', null, 'other-server');
    const lookup = request(otherGuild, 'showign');
    await lookup.run();
    expect(lookup.interaction.reply).toHaveBeenCalledWith(expect.objectContaining({ ephemeral: true }));
    await request(otherGuild, 'linkacc', 'ALEX').run();
    expect(otherGuild.nickname).toBe('ALEX');
    const other = player('other');
    await request(other, 'linkacc', 'alex').run();
    expect(other.setNickname).not.toHaveBeenCalled();
    await request(other, 'linkacc', 'Steve').run();
    await request(other, 'rename', 'aLeX').run();
    expect(other.nickname).toBe('Steve');
    expect(await db.minecraftLink.count()).toBe(3);
  });

  it('rejects stale prompts after the member replaces their link', async () => {
    const member = player();
    await request(member, 'linkacc', 'Alex').run();
    const stale = request(member, 'unlink');
    stale.awaitMessageComponent.mockImplementationOnce(async () => {
      await request(member, 'rename', 'Steve').run();
      return stale.button;
    });
    await stale.run();
    expect(stale.result().embeds[0].data.title).toBe('Link changed');
    expect(member.nickname).toBe('Steve');
    expect(await db.minecraftLink.findFirst()).toMatchObject({ ign: 'Steve' });
  });
});
