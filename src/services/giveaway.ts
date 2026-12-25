import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  type TextBasedChannel,
} from 'discord.js';
import type { Giveaway, Prisma } from '@prisma/client';
import { prisma } from '../db/prisma.js';
import { client } from '../bot.js';
import { APP, COLORS, EMBED_LIMITS } from '../config/constants.js';
import { truncateField } from '../utils/embeds.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('giveaway-service');

const MIN_DURATION_MS = 10_000; // 10 seconds
const MAX_DURATION_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

const COLOR_PRESETS: Record<string, number> = {
  gold: 0xfee75c,
  yellow: 0xfee75c,
  blurple: 0x5865f2,
  blue: 0x3498db,
  green: 0x57f287,
  emerald: 0x2ecc71,
  red: 0xed4245,
  crimson: 0xe74c3c,
  purple: 0x9b59b6,
  pink: 0xeb459e,
  magenta: 0xeb459e,
  cyan: 0x00b0f4,
  aqua: 0x1abc9c,
  orange: 0xe67e22,
  white: 0xffffff,
  dark: 0x2b2d31,
};

/**
 * Parse duration strings like "10m", "2h", "3d", "1d 12h", "30s", "1w" into milliseconds.
 */
export function parseGiveawayDuration(input: string): number | null {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return null;

  const regex = /(\d+)\s*(w|weeks?|d|days?|h|hrs?|hours?|m|mins?|minutes?|s|secs?|seconds?)\b/gi;
  let totalMs = 0;
  if (trimmed.replace(regex, '').trim()) return null;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(trimmed)) !== null) {
    const val = parseInt(match[1]!, 10);
    const unit = match[2]!.toLowerCase();
    if (val === 0) continue;

    if (unit.startsWith('w')) totalMs += val * 7 * 86_400_000;
    else if (unit.startsWith('d')) totalMs += val * 86_400_000;
    else if (unit.startsWith('h')) totalMs += val * 3_600_000;
    else if (unit.startsWith('m')) totalMs += val * 60_000;
    else if (unit.startsWith('s')) totalMs += val * 1_000;
  }

  if (totalMs < MIN_DURATION_MS || totalMs > MAX_DURATION_MS) {
    return null;
  }

  return totalMs;
}

/**
 * Parse a hex color ("#FF5733", "FF5733") or preset name ("gold", "purple", etc.) into a 24-bit integer.
 */
export function parseEmbedColor(input?: string | null): number | null {
  if (!input || typeof input !== 'string') return null;
  const cleaned = input.trim().toLowerCase();
  if (!cleaned) return null;

  if (Object.hasOwn(COLOR_PRESETS, cleaned)) {
    return COLOR_PRESETS[cleaned]!;
  }

  const hexMatch = cleaned.match(/^#?([0-9a-f]{6})$/i);
  if (hexMatch && hexMatch[1]) {
    return parseInt(hexMatch[1], 16);
  }

  return null;
}

/**
 * Validate optional URL string for Discord embed image / thumbnail.
 */
export function isValidHttpUrl(url?: string | null): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export interface BonusRoleRule {
  roleId: string;
  entries: number;
}

/**
 * Parse a string of role mentions or IDs (e.g. "<@&123> <@&456>" or "123, 456") into unique role IDs.
 */
export function parseRoleIdsInput(raw?: string | null): string[] {
  if (!raw || typeof raw !== 'string') return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  const matches = raw.matchAll(/\b(\d{17,20})\b/g);
  for (const m of matches) {
    const id = m[1]!;
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

/**
 * Parse bonus role rules like "<@&123>:2, <@&456>:5" or "<@&123> <@&456>" (uses defaultEntries).
 */
export function parseBonusRolesInput(raw?: string | null, defaultEntries = 1): BonusRoleRule[] {
  if (!raw || typeof raw !== 'string') return [];
  const rules: BonusRoleRule[] = [];
  const seen = new Set<string>();
  const fallback = Math.max(1, Math.min(20, defaultEntries));

  // Split by comma or whitespace, keeping "role:count" pairs intact
  const tokens = raw.split(/[\s,]+/).filter(Boolean);
  for (const token of tokens) {
    const match = token.match(/(\d{17,20})>?[:=]?(\d+)?/);
    if (!match || !match[1]) continue;
    const roleId = match[1];
    if (seen.has(roleId)) continue;
    seen.add(roleId);

    const parsedCount = match[2] ? parseInt(match[2], 10) : fallback;
    const entries = isNaN(parsedCount) ? fallback : Math.max(1, Math.min(20, parsedCount));
    rules.push({ roleId, entries });
  }

  return rules;
}

export function getForcedWinnerIds(giveaway: Pick<Giveaway, 'forcedWinnerIds'>): string[] {
  if (!giveaway.forcedWinnerIds) return [];
  try {
    const parsed = JSON.parse(giveaway.forcedWinnerIds);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function getRequiredRoleIds(
  giveaway: Pick<Giveaway, 'requiredRoleId' | 'requiredRoleIds'>
): string[] {
  const set = new Set<string>();
  if (giveaway.requiredRoleIds) {
    try {
      const parsed = JSON.parse(giveaway.requiredRoleIds);
      if (Array.isArray(parsed)) {
        for (const id of parsed) {
          if (typeof id === 'string') set.add(id);
        }
      }
    } catch {}
  }
  if (giveaway.requiredRoleId) {
    set.add(giveaway.requiredRoleId);
  }
  return Array.from(set);
}

export function getExcludedRoleIds(giveaway: Pick<Giveaway, 'excludedRoleIds'>): string[] {
  if (!giveaway.excludedRoleIds) return [];
  try {
    const parsed = JSON.parse(giveaway.excludedRoleIds);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function getBonusRoleRules(
  giveaway: Pick<Giveaway, 'bonusRoleId' | 'bonusEntries' | 'bonusRolesJson'>
): BonusRoleRule[] {
  const map = new Map<string, number>();

  if (giveaway.bonusRolesJson) {
    try {
      const parsed = JSON.parse(giveaway.bonusRolesJson);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item.roleId === 'string' && typeof item.entries === 'number') {
            map.set(item.roleId, Math.max(1, Math.min(20, item.entries)));
          }
        }
      }
    } catch {}
  }

  if (giveaway.bonusRoleId && !map.has(giveaway.bonusRoleId)) {
    map.set(giveaway.bonusRoleId, Math.max(1, Math.min(20, giveaway.bonusEntries || 1)));
  }

  return Array.from(map.entries()).map(([roleId, entries]) => ({ roleId, entries }));
}

/**
 * Calculate a user's approximate probability (0-100) of winning at least one slot.
 */
export function calculateWinChancePercent(
  userWeight: number,
  totalTickets: number,
  winnerCount: number,
  totalEntrants: number
): number {
  if (userWeight <= 0 || totalTickets <= 0 || winnerCount <= 0 || totalEntrants <= 0) {
    return 0;
  }
  if (totalEntrants <= winnerCount) {
    return 100;
  }
  const singleDrawProb = Math.min(1, userWeight / totalTickets);
  const draws = Math.min(winnerCount, totalEntrants);
  const winProb = 1 - Math.pow(1 - singleDrawProb, draws);
  return Math.min(100, Math.max(0, winProb * 100));
}

export function formatWinChance(percent: number): string {
  if (percent <= 0) return '0%';
  if (percent < 0.01) return '< 0.01%';
  if (percent >= 99.995) return '100%';
  return `${percent.toFixed(2).replace(/\.?0+$/, '')}%`;
}

/**
 * Select up to `winnerCount` unique winners from weighted entries using Fisher-Yates / weighted sampling.
 */
export function selectWeightedWinners(
  entries: Array<{ userId: string; weight: number }>,
  winnerCount: number,
  excludeUserIds: Set<string> = new Set()
): string[] {
  const eligible = entries.filter((e) => !excludeUserIds.has(e.userId) && e.weight > 0);
  if (eligible.length === 0 || winnerCount <= 0) return [];

  const pool = eligible.map((e) => ({ userId: e.userId, weight: e.weight }));
  const winners: string[] = [];
  const target = Math.min(winnerCount, pool.length);

  for (let i = 0; i < target; i++) {
    const totalWeight = pool.reduce((sum, item) => sum + item.weight, 0);
    let roll = Math.random() * totalWeight;
    let chosenIdx = pool.length - 1;

    for (let j = 0; j < pool.length; j++) {
      roll -= pool[j]!.weight;
      if (roll < 0) {
        chosenIdx = j;
        break;
      }
    }

    const [picked] = pool.splice(chosenIdx, 1);
    if (picked) {
      winners.push(picked.userId);
    }
  }

  return winners;
}

export interface GiveawayWithStats extends Giveaway {
  entriesCount: number;
  totalTickets: number;
}

/**
 * Build a clean, customizable Discord embed for an active, ended, or cancelled giveaway.
 */
export function buildGiveawayEmbed(giveaway: GiveawayWithStats): EmbedBuilder {
  const isEnded = giveaway.status === 'ENDED';
  const isCancelled = giveaway.status === 'CANCELLED';
  const winners: string[] = giveaway.winnerIds ? safeParseWinnerIds(giveaway.winnerIds) : [];

  const color = isCancelled
    ? COLORS.ERROR
    : isEnded
    ? winners.length > 0
      ? COLORS.SUCCESS
      : COLORS.CHAT
    : giveaway.embedColor ?? COLORS.INFO;

  const baseHeading = giveaway.title || giveaway.prize;
  const title = truncateField(
    isCancelled
      ? `🚫 ${baseHeading} • Cancelled`
      : isEnded
      ? `🎊 ${baseHeading} • Ended`
      : `🎉 ${baseHeading}`,
    EMBED_LIMITS.TITLE
  );

  const endsUnix = Math.floor((giveaway.endedAt ?? giveaway.endsAt).getTime() / 1000);
  const timeLabel = isEnded ? 'Ended' : isCancelled ? 'Cancelled' : 'Ends';

  const descParts: string[] = [];
  if (giveaway.title) {
    descParts.push(`### 🎁 ${giveaway.prize}`);
  }
  if (giveaway.description) {
    descParts.push(giveaway.description);
  }
  if (descParts.length > 0) {
    descParts.push('');
  }
  descParts.push(
    `⏱️ **${timeLabel}:** <t:${endsUnix}:R> (<t:${endsUnix}:f>)`,
    `👑 **Hosted by:** <@${giveaway.hostId}>`
  );

  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(title)
    .setDescription(truncateField(descParts.join('\n'), EMBED_LIMITS.DESCRIPTION))
    .addFields(
      {
        name: '🏆 Winners',
        value: `**${giveaway.winnerCount}**`,
        inline: true,
      },
      {
        name: '👥 Entries',
        value: `**${giveaway.entriesCount}**`,
        inline: true,
      }
    )
    .setFooter({
      text: truncateField(
        giveaway.footerText
          ? `${giveaway.footerText} • ID: ${giveaway.id}`
          : `${APP.FOOTER} • ID: ${giveaway.id}`,
        EMBED_LIMITS.FOOTER_TEXT
      ),
    })
    .setTimestamp(giveaway.endedAt ?? giveaway.endsAt);

  // Requirements / Bonus section (only shown when configured)
  const rules: string[] = [];
  const requiredRoles = getRequiredRoleIds(giveaway);
  if (requiredRoles.length > 0) {
    rules.push(
      `• **Required ${requiredRoles.length === 1 ? 'Role' : 'Roles'}**: ${requiredRoles.map((id) => `<@&${id}>`).join(', ')}`
    );
  }
  const excludedRoles = getExcludedRoleIds(giveaway);
  if (excludedRoles.length > 0) {
    rules.push(
      `• **Excluded ${excludedRoles.length === 1 ? 'Role' : 'Roles'}**: ${excludedRoles.map((id) => `<@&${id}>`).join(', ')}`
    );
  }
  const bonusRules = getBonusRoleRules(giveaway);
  if (bonusRules.length > 0) {
    const bonusText = bonusRules
      .map((r) => `<@&${r.roleId}> (+${r.entries} extra)`)
      .join(', ');
    rules.push(`• **Bonus Entries**: ${bonusText}`);
  }
  if (giveaway.minAccountAgeDays && giveaway.minAccountAgeDays > 0) {
    rules.push(`• **Min Account Age**: ${giveaway.minAccountAgeDays} days`);
  }

  if (rules.length > 0 && !isCancelled) {
    embed.addFields({
      name: '📋 Requirements & Bonuses',
      value: truncateField(rules.join('\n'), EMBED_LIMITS.FIELD_VALUE),
      inline: false,
    });
  }

  if (isEnded) {
    embed.addFields({
      name: winners.length === 1 ? '🥇 Winner' : '🥇 Winners',
      value:
        winners.length > 0
          ? winners.map((id) => `<@${id}>`).join(', ')
          : '*No valid entries were submitted.*',
      inline: false,
    });
  }

  if (isValidHttpUrl(giveaway.imageUrl)) {
    embed.setImage(giveaway.imageUrl!.trim());
  }
  if (isValidHttpUrl(giveaway.thumbnailUrl)) {
    embed.setThumbnail(giveaway.thumbnailUrl!.trim());
  }

  return embed;
}

/**
 * Build interactive Enter & Participants buttons for a giveaway message.
 */
export function buildGiveawayComponents(giveaway: GiveawayWithStats): ActionRowBuilder<ButtonBuilder>[] {
  const disabled = giveaway.status !== 'ACTIVE';
  const label = `${giveaway.buttonLabel || 'Enter Giveaway'} (${giveaway.entriesCount})`;

  const enterBtn = new ButtonBuilder()
    .setCustomId(`giveaway_enter:${giveaway.id}`)
    .setLabel(label.slice(0, 80))
    .setStyle(disabled ? ButtonStyle.Secondary : ButtonStyle.Primary)
    .setDisabled(disabled);

  if (giveaway.buttonEmoji) {
    try {
      enterBtn.setEmoji(giveaway.buttonEmoji);
    } catch {
      enterBtn.setEmoji('🎉');
    }
  }

  const infoBtn = new ButtonBuilder()
    .setCustomId(`giveaway_participants:${giveaway.id}`)
    .setLabel('Participants')
    .setEmoji('👥')
    .setStyle(ButtonStyle.Secondary);

  const buttons: ButtonBuilder[] = [enterBtn, infoBtn];

  if (giveaway.status === 'ENDED') {
    const rerollBtn = new ButtonBuilder()
      .setCustomId(`giveaway_reroll:${giveaway.id}`)
      .setLabel('Reroll')
      .setEmoji('🎲')
      .setStyle(ButtonStyle.Secondary);
    buttons.push(rerollBtn);
  }

  return [new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons)];
}

function safeParseWinnerIds(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export interface CreateGiveawayInput {
  guildId: string;
  channelId: string;
  hostId: string;
  prize: string;
  durationMs: number;
  winnerCount?: number;
  description?: string | null;
  embedColor?: number | null;
  title?: string | null;
  imageUrl?: string | null;
  thumbnailUrl?: string | null;
  footerText?: string | null;
  buttonLabel?: string | null;
  buttonEmoji?: string | null;
  requiredRoleId?: string | null;
  requiredRoleIds?: string[];
  excludedRoleIds?: string[];
  bonusRoleId?: string | null;
  bonusEntries?: number;
  bonusRoles?: BonusRoleRule[];
  pingRoleId?: string | null;
  minAccountAgeDays?: number | null;
}

export interface UpdateGiveawayInput {
  prize?: string;
  description?: string | null;
  title?: string | null;
  embedColor?: number | null;
  imageUrl?: string | null;
  thumbnailUrl?: string | null;
  footerText?: string | null;
  buttonLabel?: string;
  buttonEmoji?: string;
  winnerCount?: number;
  addDurationMs?: number;
}

export class GiveawayService {
  private async lockGiveaway(tx: Prisma.TransactionClient, id: string): Promise<Giveaway | null> {
    // Start with a write so SQLite can serialize entry changes and draws.
    await tx.$executeRaw`UPDATE "Giveaway" SET "id" = "id" WHERE "id" = ${id}`;
    return tx.giveaway.findUnique({ where: { id } });
  }

  private async hydrateStats(giveaway: Giveaway): Promise<GiveawayWithStats> {
    const entries = await prisma.giveawayEntry.findMany({
      where: { giveawayId: giveaway.id },
      select: { weight: true },
    });
    const entriesCount = entries.length;
    const totalTickets = entries.reduce((sum, e) => sum + e.weight, 0);
    return { ...giveaway, entriesCount, totalTickets };
  }

  public async getGiveawayWithStats(
    giveawayId: string,
    scope?: { guildId: string; hostId?: string }
  ): Promise<GiveawayWithStats | null> {
    const giveaway = await prisma.giveaway.findUnique({ where: { id: giveawayId, ...scope } });
    if (!giveaway) return null;
    return this.hydrateStats(giveaway);
  }

  public async createGiveaway(
    input: CreateGiveawayInput,
    channel: TextBasedChannel
  ): Promise<GiveawayWithStats> {
    const endsAt = new Date(Date.now() + input.durationMs);

    const mergedRequiredSet = new Set<string>();
    if (input.requiredRoleId) mergedRequiredSet.add(input.requiredRoleId);
    if (input.requiredRoleIds) {
      for (const id of input.requiredRoleIds) mergedRequiredSet.add(id);
    }
    const mergedRequiredList = Array.from(mergedRequiredSet);

    const excludedRoleIds = input.excludedRoleIds && input.excludedRoleIds.length > 0
      ? JSON.stringify(Array.from(new Set(input.excludedRoleIds)))
      : null;

    const mergedBonusMap = new Map<string, number>();
    if (input.bonusRoleId) {
      mergedBonusMap.set(input.bonusRoleId, Math.max(1, Math.min(20, input.bonusEntries ?? 1)));
    }
    if (input.bonusRoles) {
      for (const r of input.bonusRoles) {
        mergedBonusMap.set(r.roleId, Math.max(1, Math.min(20, r.entries)));
      }
    }
    const mergedBonusList = Array.from(mergedBonusMap.entries()).map(([roleId, entries]) => ({ roleId, entries }));

    const created = await prisma.giveaway.create({
      data: {
        guildId: input.guildId,
        channelId: input.channelId,
        hostId: input.hostId,
        prize: input.prize,
        description: input.description ?? null,
        winnerCount: Math.max(1, Math.min(25, input.winnerCount ?? 1)),
        endsAt,
        status: 'ACTIVE',
        embedColor: input.embedColor ?? null,
        title: input.title ?? null,
        imageUrl: input.imageUrl ?? null,
        thumbnailUrl: input.thumbnailUrl ?? null,
        footerText: input.footerText ?? null,
        buttonLabel: input.buttonLabel?.trim() || 'Enter Giveaway',
        buttonEmoji: input.buttonEmoji?.trim() || '🎉',
        requiredRoleId: mergedRequiredList[0] ?? null,
        requiredRoleIds: mergedRequiredList.length > 0 ? JSON.stringify(mergedRequiredList) : null,
        excludedRoleIds,
        bonusRoleId: mergedBonusList[0]?.roleId ?? null,
        bonusEntries: mergedBonusList[0]?.entries ?? Math.max(1, Math.min(20, input.bonusEntries ?? 1)),
        bonusRolesJson: mergedBonusList.length > 0 ? JSON.stringify(mergedBonusList) : null,
        pingRoleId: input.pingRoleId ?? null,
        minAccountAgeDays: input.minAccountAgeDays ?? null,
      },
    });

    const hydrated: GiveawayWithStats = { ...created, entriesCount: 0, totalTickets: 0 };
    const isEveryone = input.pingRoleId === input.guildId;
    const content = input.pingRoleId
      ? isEveryone
        ? '@everyone'
        : `<@&${input.pingRoleId}>`
      : undefined;
    const allowedMentions = input.pingRoleId
      ? isEveryone
        ? { parse: ['everyone' as const] }
        : { roles: [input.pingRoleId] }
      : { parse: [] };

    let messageId: string;
    try {
      if (!channel.isSendable()) throw new Error('Cannot send messages in the giveaway channel.');
      const msg = await channel.send({
        content,
        embeds: [buildGiveawayEmbed(hydrated)],
        components: buildGiveawayComponents(hydrated),
        allowedMentions,
      });
      messageId = msg.id;
    } catch (error) {
      await prisma.giveaway.delete({ where: { id: created.id } }).catch((cleanupError) => {
        log.warn({ giveawayId: created.id, err: cleanupError }, 'Failed to clean up unpublished giveaway');
      });
      throw error;
    }

    const updated = await prisma.giveaway.update({
      where: { id: created.id },
      data: { messageId },
    });

    log.info(
      { giveawayId: updated.id, guildId: updated.guildId, prize: updated.prize, endsAt },
      'Created and posted new giveaway'
    );

    return { ...updated, entriesCount: 0, totalTickets: 0 };
  }

  public async toggleEntry(
    giveawayId: string,
    userId: string,
    memberRoleIds: ReadonlySet<string> | null,
    userCreatedAt: Date
  ): Promise<{
    ok: boolean;
    action?: 'entered' | 'left';
    weight?: number;
    entriesCount?: number;
    error?: string;
  }> {
    const result = await prisma.$transaction((tx) =>
      this.changeEntry(tx, giveawayId, userId, memberRoleIds, userCreatedAt)
    );
    if (!result.ok) return result;

    const giveaway = await this.getGiveawayWithStats(giveawayId);
    if (giveaway) await this.syncMessage(giveaway);
    return { ...result, entriesCount: giveaway?.entriesCount };
  }

  private async changeEntry(
    tx: Prisma.TransactionClient,
    giveawayId: string,
    userId: string,
    memberRoleIds: ReadonlySet<string> | null,
    userCreatedAt: Date
  ): Promise<{ ok: true; action: 'entered' | 'left'; weight?: number } | { ok: false; error: string }> {
    const giveaway = await this.lockGiveaway(tx, giveawayId);
    if (!giveaway) {
      return { ok: false, error: 'This giveaway no longer exists.' };
    }
    if (giveaway.status !== 'ACTIVE' || giveaway.endsAt.getTime() <= Date.now()) {
      return { ok: false, error: 'This giveaway has already ended.' };
    }

    const existing = await tx.giveawayEntry.findUnique({
      where: { giveawayId_userId: { giveawayId, userId } },
    });

    if (existing) {
      await tx.giveawayEntry.delete({ where: { id: existing.id } });
      return { ok: true, action: 'left' };
    }

    // Validate entry requirements
    const excludedRoles = getExcludedRoleIds(giveaway);
    if (excludedRoles.length > 0 && !memberRoleIds) {
      return { ok: false, error: 'Could not verify your server roles. Please try again.' };
    }
    const matchedExcluded = excludedRoles.find((id) => memberRoleIds?.has(id));
    if (matchedExcluded) {
      return {
        ok: false,
        error: `Users with the <@&${matchedExcluded}> role are excluded from entering this giveaway.`,
      };
    }

    const requiredRoles = getRequiredRoleIds(giveaway);
    if (requiredRoles.length > 0) {
      const missingRole = requiredRoles.find((id) => !memberRoleIds?.has(id));
      if (missingRole) {
        return {
          ok: false,
          error: `You need the <@&${missingRole}> role to enter this giveaway.`,
        };
      }
    }

    if (giveaway.minAccountAgeDays && giveaway.minAccountAgeDays > 0) {
      const ageDays = (Date.now() - userCreatedAt.getTime()) / 86_400_000;
      if (ageDays < giveaway.minAccountAgeDays) {
        return {
          ok: false,
          error: `Your Discord account must be at least **${giveaway.minAccountAgeDays} days** old to enter.`,
        };
      }
    }

    let weight = 1;
    const bonusRules = getBonusRoleRules(giveaway);
    for (const rule of bonusRules) {
      if (memberRoleIds?.has(rule.roleId)) {
        weight += rule.entries;
      }
    }

    await tx.giveawayEntry.create({
      data: { giveawayId, userId, weight },
    });

    return { ok: true, action: 'entered', weight };
  }

  public async editGiveaway(
    giveawayId: string,
    updates: UpdateGiveawayInput,
    activeOnly = false
  ): Promise<GiveawayWithStats | null> {
    const data: Prisma.GiveawayUpdateInput = {};
    if (updates.prize !== undefined) data.prize = updates.prize;
    if (updates.description !== undefined) data.description = updates.description;
    if (updates.title !== undefined) data.title = updates.title;
    if (updates.embedColor !== undefined) data.embedColor = updates.embedColor;
    if (updates.imageUrl !== undefined) data.imageUrl = updates.imageUrl;
    if (updates.thumbnailUrl !== undefined) data.thumbnailUrl = updates.thumbnailUrl;
    if (updates.footerText !== undefined) data.footerText = updates.footerText;
    if (updates.buttonLabel !== undefined) data.buttonLabel = updates.buttonLabel;
    if (updates.buttonEmoji !== undefined) data.buttonEmoji = updates.buttonEmoji;
    if (updates.winnerCount !== undefined) {
      data.winnerCount = Math.max(1, Math.min(25, updates.winnerCount));
    }
    const updated = await prisma.$transaction(async (tx) => {
      const existing = await this.lockGiveaway(tx, giveawayId);
      if (!existing || (activeOnly && existing.status !== 'ACTIVE')) return null;
      if (updates.addDurationMs !== undefined && existing.status === 'ACTIVE') {
        const baseTime = Math.max(Date.now(), existing.endsAt.getTime());
        data.endsAt = new Date(baseTime + updates.addDurationMs);
      }
      return tx.giveaway.update({ where: { id: giveawayId }, data });
    });

    if (!updated) return null;
    const hydrated = await this.hydrateStats(updated);
    await this.syncMessage(hydrated);
    return hydrated;
  }

  public async updateRequiredRoles(
    giveawayId: string,
    action: 'add' | 'remove' | 'clear',
    roleId?: string
  ): Promise<GiveawayWithStats | null> {
    const existing = await prisma.giveaway.findUnique({ where: { id: giveawayId } });
    if (!existing) return null;

    let current = getRequiredRoleIds(existing);
    if (action === 'clear') {
      current = [];
    } else if (action === 'add' && roleId) {
      if (!current.includes(roleId)) current.push(roleId);
    } else if (action === 'remove' && roleId) {
      current = current.filter((id) => id !== roleId);
    }

    const updated = await prisma.giveaway.update({
      where: { id: giveawayId },
      data: {
        requiredRoleId: current[0] ?? null,
        requiredRoleIds: current.length > 0 ? JSON.stringify(current) : null,
      },
    });

    const hydrated = await this.hydrateStats(updated);
    await this.syncMessage(hydrated);
    return hydrated;
  }

  public async updateExcludedRoles(
    giveawayId: string,
    action: 'add' | 'remove' | 'clear',
    roleId?: string
  ): Promise<GiveawayWithStats | null> {
    const existing = await prisma.giveaway.findUnique({ where: { id: giveawayId } });
    if (!existing) return null;

    let current = getExcludedRoleIds(existing);
    if (action === 'clear') {
      current = [];
    } else if (action === 'add' && roleId) {
      if (!current.includes(roleId)) current.push(roleId);
    } else if (action === 'remove' && roleId) {
      current = current.filter((id) => id !== roleId);
    }

    const updated = await prisma.giveaway.update({
      where: { id: giveawayId },
      data: {
        excludedRoleIds: current.length > 0 ? JSON.stringify(current) : null,
      },
    });

    const hydrated = await this.hydrateStats(updated);
    await this.syncMessage(hydrated);
    return hydrated;
  }

  public async updateBonusRoles(
    giveawayId: string,
    action: 'add' | 'remove' | 'clear',
    roleId?: string,
    entries = 1
  ): Promise<GiveawayWithStats | null> {
    const existing = await prisma.giveaway.findUnique({ where: { id: giveawayId } });
    if (!existing) return null;

    let rules = getBonusRoleRules(existing);
    if (action === 'clear') {
      rules = [];
    } else if (action === 'add' && roleId) {
      const clamped = Math.max(1, Math.min(20, entries));
      const idx = rules.findIndex((r) => r.roleId === roleId);
      if (idx >= 0) {
        rules[idx] = { roleId, entries: clamped };
      } else {
        rules.push({ roleId, entries: clamped });
      }
    } else if (action === 'remove' && roleId) {
      rules = rules.filter((r) => r.roleId !== roleId);
    }

    const updated = await prisma.giveaway.update({
      where: { id: giveawayId },
      data: {
        bonusRoleId: rules[0]?.roleId ?? null,
        bonusEntries: rules[0]?.entries ?? 1,
        bonusRolesJson: rules.length > 0 ? JSON.stringify(rules) : null,
      },
    });

    const hydrated = await this.hydrateStats(updated);
    await this.syncMessage(hydrated);
    return hydrated;
  }

  public async setForcedWinners(
    giveawayId: string,
    action: 'add' | 'remove' | 'clear',
    userId?: string
  ): Promise<{ ok: boolean; forcedWinners: string[]; error?: string }> {
    return prisma.$transaction(async (tx) => {
      const existing = await this.lockGiveaway(tx, giveawayId);
      if (!existing) {
        return { ok: false, forcedWinners: [], error: 'Giveaway not found.' };
      }
      if (existing.status !== 'ACTIVE') {
        return { ok: false, forcedWinners: [], error: 'Can only set winners on an active giveaway.' };
      }

      let current = getForcedWinnerIds(existing);
      if (action === 'clear') {
        current = [];
      } else if (action === 'add' && userId && !current.includes(userId)) {
        if (current.length >= existing.winnerCount) {
          current.shift();
        }
        current.push(userId);
      } else if (action === 'remove' && userId) {
        current = current.filter((id) => id !== userId);
      }

      await tx.giveaway.update({
        where: { id: giveawayId },
        data: { forcedWinnerIds: current.length > 0 ? JSON.stringify(current) : null },
      });
      return { ok: true, forcedWinners: current };
    });
  }

  public async endGiveaway(giveawayId: string, onlyIfExpired = false): Promise<{
    ok: boolean;
    winners: string[];
    error?: string;
  }> {
    const result = await prisma.$transaction(async (tx) => {
      const existing = await this.lockGiveaway(tx, giveawayId);
      if (!existing) return { error: 'Giveaway not found.' };
      if (existing.status !== 'ACTIVE') return { error: 'You can only end an active giveaway.' };
      if (onlyIfExpired && existing.endsAt > new Date()) return { error: 'This giveaway has not expired.' };

      const entries = await tx.giveawayEntry.findMany({ where: { giveawayId } });
      const forced = getForcedWinnerIds(existing).slice(0, existing.winnerCount);
      const randomWinners = selectWeightedWinners(entries, existing.winnerCount - forced.length, new Set(forced));
      const winners = [...forced, ...randomWinners];
      const winnerIds = JSON.stringify(winners);
      const giveaway = await tx.giveaway.update({
        where: { id: giveawayId },
        data: {
          status: 'ENDED',
          endedAt: new Date(),
          winnerIds,
          winnerHistoryIds: winnerIds,
        },
      });
      return { giveaway, winners };
    });

    if (!result.giveaway) return { ok: false, winners: [], error: result.error };
    const { giveaway, winners } = result;
    const hydrated = await this.hydrateStats(giveaway);
    await this.syncMessage(hydrated);
    await this.announceWinners(hydrated, winners, false);

    log.info({ giveawayId, winnersCount: winners.length }, 'Giveaway ended');
    return { ok: true, winners };
  }

  public async rerollGiveaway(
    giveawayId: string,
    count?: number
  ): Promise<{
    ok: boolean;
    winners: string[];
    giveaway?: GiveawayWithStats;
    error?: string;
  }> {
    const result = await prisma.$transaction(async (tx) => {
      const existing = await this.lockGiveaway(tx, giveawayId);
      if (!existing) return { error: 'Giveaway not found.' };
      if (existing.status !== 'ENDED') return { error: 'You can only reroll an ended giveaway.' };

      const entries = await tx.giveawayEntry.findMany({ where: { giveawayId } });
      if (entries.length === 0) return { error: 'No entries exist for this giveaway.' };

      const previousWinners = new Set([
        ...safeParseWinnerIds(existing.winnerHistoryIds),
        ...safeParseWinnerIds(existing.winnerIds),
      ]);
      const targetCount = Math.max(1, Math.min(25, count ?? existing.winnerCount));
      const winners = selectWeightedWinners(entries, targetCount, previousWinners);
      if (winners.length === 0) return { error: 'No eligible entrants remain who have not already won this giveaway.' };

      const giveaway = await tx.giveaway.update({
        where: { id: giveawayId },
        data: {
          winnerIds: JSON.stringify(winners),
          winnerHistoryIds: JSON.stringify([...previousWinners, ...winners]),
        },
      });
      return { giveaway, winners };
    });

    if (!result.giveaway) return { ok: false, winners: [], error: result.error };
    const { giveaway, winners } = result;
    const hydrated = await this.hydrateStats(giveaway);
    await this.syncMessage(hydrated);
    await this.announceWinners(hydrated, winners, true);

    return { ok: true, winners, giveaway: hydrated };
  }

  public async cancelGiveaway(giveawayId: string): Promise<GiveawayWithStats | null> {
    const updated = await prisma.giveaway.updateMany({
      where: { id: giveawayId, status: 'ACTIVE' },
      data: {
        status: 'CANCELLED',
        endedAt: new Date(),
      },
    });

    if (!updated.count) return null;
    const hydrated = await this.getGiveawayWithStats(giveawayId);
    if (hydrated) await this.syncMessage(hydrated);
    return hydrated;
  }

  public async autocompleteGiveaways(
    guildId: string,
    query: string,
    hostId?: string
  ): Promise<Array<{ name: string; value: string }>> {
    const trimmed = query.trim();
    const giveaways = await prisma.giveaway.findMany({
      where: {
        guildId,
        hostId,
        ...(trimmed
          ? {
              OR: [
                { prize: { contains: trimmed } },
                { id: { contains: trimmed } },
              ],
            }
          : {}),
      },
      orderBy: [
        { status: 'asc' }, // ACTIVE comes before CANCELLED/ENDED alphabetically
        { createdAt: 'desc' },
      ],
      take: 20,
    });

    return giveaways.map((g) => {
      const tag = g.status === 'ACTIVE' ? '🟢 ACTIVE' : g.status === 'ENDED' ? '🏁 ENDED' : '🚫 CANCELLED';
      const label = `${g.prize} (${tag}) — ${g.id}`.slice(0, 100);
      return { name: label, value: g.id };
    });
  }

  public async processExpiredGiveaways(): Promise<number> {
    const due = await prisma.giveaway.findMany({
      where: {
        status: 'ACTIVE',
        endsAt: { lte: new Date() },
      },
    });

    let endedCount = 0;
    for (const g of due) {
      try {
        const result = await this.endGiveaway(g.id, true);
        if (result.ok) endedCount++;
      } catch (err: any) {
        log.error({ giveawayId: g.id, err: err?.message }, 'Failed to auto-end expired giveaway');
      }
    }

    return endedCount;
  }

  public async syncMessage(giveaway: GiveawayWithStats): Promise<void> {
    if (!giveaway.messageId) return;

    try {
      const channel = await client.channels.fetch(giveaway.channelId);
      if (!channel || !channel.isTextBased() || !('messages' in channel)) return;

      const msg = await (channel as any).messages.fetch(giveaway.messageId);
      if (!msg) return;

      const current = await this.getGiveawayWithStats(giveaway.id);
      if (!current) return;
      await msg.edit({
        embeds: [buildGiveawayEmbed(current)],
        components: buildGiveawayComponents(current),
      });
    } catch (err: any) {
      log.debug({ giveawayId: giveaway.id, err: err?.message }, 'Could not sync giveaway message');
    }
  }

  private async announceWinners(
    giveaway: GiveawayWithStats,
    winners: string[],
    isReroll: boolean
  ): Promise<void> {
    try {
      const channel = await client.channels.fetch(giveaway.channelId);
      if (!channel || !channel.isTextBased() || !('send' in channel)) return;

      const prefix = isReroll ? '🎲 **Giveaway Rerolled!**' : '🎉 **Congratulations!**';
      const msgLink = giveaway.messageId
        ? `https://discord.com/channels/${giveaway.guildId}/${giveaway.channelId}/${giveaway.messageId}`
        : null;

      if (winners.length === 0) {
        const embed = new EmbedBuilder()
          .setColor(COLORS.CHAT)
          .setTitle('🎊 Giveaway Ended')
          .setDescription(
            `No valid entries were submitted for **${truncateField(giveaway.prize, 200)}**.` +
              (msgLink ? `\n[Jump to Giveaway](${msgLink})` : '')
          )
          .setTimestamp();

        await (channel as any).send({ embeds: [embed] });
        return;
      }

      const mentions = winners.map((id) => `<@${id}>`).join(', ');
      const embed = new EmbedBuilder()
        .setColor(giveaway.embedColor ?? COLORS.SUCCESS)
        .setTitle(isReroll ? '🎲 Giveaway Rerolled!' : '🏆 Giveaway Winners!')
        .setDescription(
          `${prefix}\n` +
            `**Prize**: ${truncateField(giveaway.prize, 200)}\n` +
            `**${winners.length === 1 ? 'Winner' : 'Winners'}**: ${mentions}\n` +
            `**Hosted By**: <@${giveaway.hostId}>` +
            (msgLink ? `\n\n[Jump to Giveaway](${msgLink})` : '')
        )
        .setFooter({ text: `Giveaway ID: ${giveaway.id}` })
        .setTimestamp();

      const rerollRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`giveaway_reroll:${giveaway.id}`)
          .setLabel('Reroll Winner')
          .setEmoji('🎲')
          .setStyle(ButtonStyle.Secondary)
      );

      await (channel as any).send({
        content: mentions,
        embeds: [embed],
        components: [rerollRow],
        allowedMentions: { users: winners },
      });
    } catch (err: any) {
      log.warn({ giveawayId: giveaway.id, err: err?.message }, 'Failed to send giveaway winner announcement');
    }
  }
}

export const giveawayService = new GiveawayService();
