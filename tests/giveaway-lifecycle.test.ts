import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GiveawayService } from '../src/services/giveaway.js';

vi.mock('../src/db/prisma.js', () => ({ get prisma() { return database; } }));
vi.mock('../src/bot.js', () => ({
  client: { channels: { fetch: vi.fn(async () => null) } },
}));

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
}, 30_000);

afterAll(async () => {
  await database?.$disconnect();
  if (directory) rmSync(directory, { recursive: true, force: true });
});

beforeEach(async () => {
  await database.giveaway.deleteMany();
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
