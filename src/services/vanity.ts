import {
  ActivityType,
  EmbedBuilder,
  type Guild,
  type GuildMember,
  type PartialUser,
  type Presence,
  type User,
} from 'discord.js';
import type { VanityConfig } from '@prisma/client';
import { prisma } from '../db/prisma.js';
import { client } from '../bot.js';
import { COLORS } from '../config/constants.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('vanity-service');

/**
 * Extract the member's Custom Status text from a Discord Presence.
 */
export function extractCustomStatus(presence?: Presence | null): string {
  if (!presence || !Array.isArray(presence.activities)) return '';

  const parts: string[] = [];
  for (const act of presence.activities) {
    if (act.type === ActivityType.Custom && act.state) {
      parts.push(act.state);
    }
  }
  return parts.join(' ').trim();
}

/**
 * Expand a vanity pattern into normalized lowercase variants.
 * e.g. "discord.gg/skypvp" -> ["discord.gg/skypvp", ".gg/skypvp", "/skypvp"]
 * Supports comma-separated patterns like ".gg/skypvp, skypvp.net".
 */
export function expandVanityPatterns(vanityText: string): string[] {
  if (!vanityText || typeof vanityText !== 'string') return [];

  const variants = new Set<string>();
  const rawParts = vanityText
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);

  for (const part of rawParts) {
    variants.add(part);

    const inviteMatch = part.match(/(?:https?:\/\/)?(?:discord\.gg|discord\.com\/invite|\.gg)\/([a-z0-9-_]+)/i);
    if (inviteMatch && inviteMatch[1]) {
      const code = inviteMatch[1].toLowerCase();
      variants.add(`discord.gg/${code}`);
      variants.add(`.gg/${code}`);
      variants.add(`/${code}`);
    }
  }

  return Array.from(variants);
}

/**
 * Check if a status string contains any of the configured vanity patterns (case-insensitive).
 */
export function matchesVanity(statusText: string, vanityText: string): boolean {
  if (!statusText || !vanityText) return false;
  const normalizedStatus = statusText.toLowerCase();
  const patterns = expandVanityPatterns(vanityText);
  return patterns.some((pattern) => normalizedStatus.includes(pattern));
}

/**
 * Check if a Discord user is wearing the server's Guild Tag / Primary Guild badge.
 */
export function hasServerTag(
  user: Pick<User, 'primaryGuild'> | null | undefined,
  guildId: string,
  serverTagText?: string | null
): boolean {
  const pg = user?.primaryGuild;
  if (!pg || pg.identityEnabled === false) return false;

  if (serverTagText && serverTagText.trim().length > 0) {
    const targetTag = serverTagText.trim().toLowerCase();
    return Boolean(pg.tag && pg.tag.toLowerCase() === targetTag);
  }

  return pg.identityGuildId === guildId;
}

export class VanityService {
  private configCache = new Map<string, { config: VanityConfig | null; fetchedAt: number }>();
  private static readonly CACHE_TTL_MS = 60_000; // 60s

  public invalidateCache(guildId: string): void {
    this.configCache.delete(guildId);
  }

  public async getConfig(guildId: string): Promise<VanityConfig | null> {
    const cached = this.configCache.get(guildId);
    if (cached && Date.now() - cached.fetchedAt < VanityService.CACHE_TTL_MS) {
      return cached.config;
    }

    const config = await prisma.vanityConfig.findUnique({
      where: { guildId },
    });

    this.configCache.set(guildId, { config, fetchedAt: Date.now() });
    return config;
  }

  public async upsertConfig(
    guildId: string,
    data: {
      vanityText?: string | null;
      roleId: string;
      logChannelId?: string | null;
      checkServerTag?: boolean;
      serverTagText?: string | null;
      removeOnMissing?: boolean;
      enabled?: boolean;
    }
  ): Promise<VanityConfig> {
    const cleanVanity = data.vanityText?.trim() || null;
    const cleanTag = data.serverTagText?.trim() || null;

    const config = await prisma.vanityConfig.upsert({
      where: { guildId },
      update: {
        vanityText: cleanVanity,
        roleId: data.roleId,
        logChannelId: data.logChannelId !== undefined ? data.logChannelId : undefined,
        checkServerTag: data.checkServerTag ?? true,
        serverTagText: cleanTag,
        removeOnMissing: data.removeOnMissing ?? true,
        enabled: data.enabled ?? true,
      },
      create: {
        guildId,
        vanityText: cleanVanity,
        roleId: data.roleId,
        logChannelId: data.logChannelId ?? null,
        checkServerTag: data.checkServerTag ?? true,
        serverTagText: cleanTag,
        removeOnMissing: data.removeOnMissing ?? true,
        enabled: data.enabled ?? true,
      },
    });

    this.invalidateCache(guildId);
    return config;
  }

  public async toggleEnabled(guildId: string, enabled: boolean): Promise<VanityConfig | null> {
    const existing = await prisma.vanityConfig.findUnique({ where: { guildId } });
    if (!existing) return null;

    const updated = await prisma.vanityConfig.update({
      where: { guildId },
      data: { enabled },
    });
    this.invalidateCache(guildId);
    return updated;
  }

  /**
   * Real-time handler for Discord PresenceUpdate events.
   */
  public async handlePresenceUpdate(
    _oldPresence: Presence | null,
    newPresence: Presence
  ): Promise<void> {
    const guild = newPresence.guild;
    const member = newPresence.member;
    if (!guild || !member || member.user.bot) return;

    const config = await this.getConfig(guild.id);
    if (!config || !config.enabled || !config.roleId || (!config.vanityText && !config.checkServerTag)) {
      return;
    }

    // Never strip vanity roles when a user goes offline (Discord clears activities on offline)
    if (newPresence.status === 'offline') {
      // Still grant if they have the server tag!
      if (config.checkServerTag && hasServerTag(member.user, guild.id, config.serverTagText)) {
        await this.evaluateMember(member, newPresence, config, true);
      }
      return;
    }

    await this.evaluateMember(member, newPresence, config, false);
  }

  /**
   * Real-time handler for Discord UserUpdate events (detects Server Tag / Primary Guild changes).
   */
  public async handleUserUpdate(
    oldUser: User | PartialUser,
    newUser: User
  ): Promise<void> {
    if (newUser.bot) return;

    const oldPg = oldUser.primaryGuild;
    const newPg = newUser.primaryGuild;
    const tagChanged =
      oldPg?.identityGuildId !== newPg?.identityGuildId ||
      oldPg?.identityEnabled !== newPg?.identityEnabled ||
      oldPg?.tag !== newPg?.tag;

    if (!tagChanged) return;

    const configs = await prisma.vanityConfig.findMany({
      where: { enabled: true, checkServerTag: true, roleId: { not: null } },
    });

    for (const config of configs) {
      try {
        const guild = client.guilds.cache.get(config.guildId);
        if (!guild) continue;
        const member = await guild.members.fetch(newUser.id).catch(() => null);
        if (!member) continue;

        const isOffline = !member.presence || member.presence.status === 'offline';
        await this.evaluateMember(member, member.presence, config, isOffline);
      } catch (err: any) {
        log.debug({ guildId: config.guildId, userId: newUser.id, err: err?.message }, 'Error syncing server tag on UserUpdate');
      }
    }
  }

  private async evaluateMember(
    member: GuildMember,
    presence: Presence | null | undefined,
    config: VanityConfig,
    isOffline: boolean
  ): Promise<'added' | 'removed' | 'unchanged' | 'error'> {
    if (!config.roleId) return 'unchanged';

    const statusText = extractCustomStatus(presence);
    const hasStatusVanity = config.vanityText ? matchesVanity(statusText, config.vanityText) : false;
    const hasTag = config.checkServerTag
      ? hasServerTag(member.user, member.guild.id, config.serverTagText)
      : false;
    const qualifies = hasStatusVanity || hasTag;
    const hasRole = member.roles.cache.has(config.roleId);

    const matchSource = hasStatusVanity && hasTag
      ? 'Custom Status + Server Tag'
      : hasTag
      ? `Server Tag (${member.user.primaryGuild?.tag || 'Guild Tag'})`
      : 'Custom Status';

    if (qualifies && !hasRole) {
      try {
        await member.roles.add(config.roleId, `Vanity/Server Tag detected (${matchSource})`);
        log.info(
          { guildId: member.guild.id, userId: member.id, roleId: config.roleId, matchSource },
          'Granted vanity role to member'
        );
        await this.sendLog(member, config, 'ADDED', statusText, matchSource);
        return 'added';
      } catch (err: any) {
        log.warn(
          { guildId: member.guild.id, userId: member.id, err: err?.message },
          'Failed to add vanity role to member'
        );
        return 'error';
      }
    }

    // Only remove role when online (or if vanityText is not used and server tag was removed)
    const canRemove = !isOffline || !config.vanityText;
    if (!qualifies && hasRole && config.removeOnMissing && canRemove) {
      try {
        await member.roles.remove(config.roleId, 'Vanity / Server Tag no longer active');
        log.info(
          { guildId: member.guild.id, userId: member.id, roleId: config.roleId },
          'Removed vanity role from member'
        );
        await this.sendLog(member, config, 'REMOVED', statusText);
        return 'removed';
      } catch (err: any) {
        log.warn(
          { guildId: member.guild.id, userId: member.id, err: err?.message },
          'Failed to remove vanity role from member'
        );
        return 'error';
      }
    }

    return 'unchanged';
  }

  /**
   * Scan members in a guild and sync the vanity/server-tag role.
   */
  public async syncGuildVanity(guild: Guild): Promise<{
    checked: number;
    added: number;
    removed: number;
    errors: number;
  }> {
    const config = await this.getConfig(guild.id);
    if (!config || !config.enabled || !config.roleId || (!config.vanityText && !config.checkServerTag)) {
      return { checked: 0, added: 0, removed: 0, errors: 0 };
    }

    let checked = 0;
    let added = 0;
    let removed = 0;
    let errors = 0;

    try {
      const members = await guild.members.fetch({ withPresences: true });
      for (const member of members.values()) {
        if (member.user.bot) continue;
        const presence = member.presence;
        const isOffline = !presence || presence.status === 'offline';

        // Skip offline members unless checking server tag or they already hold the role with tag-only mode
        if (isOffline && !config.checkServerTag) continue;

        checked++;
        const result = await this.evaluateMember(member, presence, config, isOffline);
        if (result === 'added') added++;
        else if (result === 'removed') removed++;
        else if (result === 'error') errors++;
      }
    } catch (err: any) {
      log.warn({ guildId: guild.id, err: err?.message }, 'Failed to fetch members with presences for vanity sync');
      errors++;
    }

    return { checked, added, removed, errors };
  }

  public async syncAllGuilds(): Promise<void> {
    const configs = await prisma.vanityConfig.findMany({
      where: {
        enabled: true,
        roleId: { not: null },
        OR: [{ vanityText: { not: null } }, { checkServerTag: true }],
      },
    });

    for (const cfg of configs) {
      try {
        const guild = client.guilds.cache.get(cfg.guildId);
        if (!guild) continue;
        await this.syncGuildVanity(guild);
      } catch (err: any) {
        log.warn({ guildId: cfg.guildId, err: err?.message }, 'Error during periodic vanity sync');
      }
    }
  }

  private async sendLog(
    member: GuildMember,
    config: VanityConfig,
    action: 'ADDED' | 'REMOVED',
    statusText: string,
    matchSource?: string
  ): Promise<void> {
    if (!config.logChannelId) return;

    try {
      const channel = await client.channels.fetch(config.logChannelId);
      if (!channel || !channel.isTextBased() || !('send' in channel)) return;

      const isAdded = action === 'ADDED';
      const tagStr = member.user.primaryGuild?.tag
        ? `${member.user.primaryGuild.tag} (${member.user.primaryGuild.identityEnabled !== false ? 'Enabled' : 'Disabled'})`
        : 'None';

      const embed = new EmbedBuilder()
        .setColor(isAdded ? COLORS.SUCCESS : COLORS.WARNING)
        .setTitle(isAdded ? '✨ Vanity Role Granted' : '💨 Vanity Role Removed')
        .setDescription(
          `**Member:** <@${member.id}> (\`${member.user.tag}\`)\n` +
            `**Role:** <@&${config.roleId}>\n` +
            (matchSource ? `**Matched Via:** \`${matchSource}\`\n` : '') +
            `**Custom Status:** \`${statusText || '(empty)'}\`\n` +
            `**Server Tag:** \`${tagStr}\``
        )
        .setThumbnail(member.user.displayAvatarURL())
        .setTimestamp();

      await (channel as any).send({
        embeds: [embed],
        allowedMentions: { parse: [] },
      });
    } catch (err: any) {
      log.debug({ guildId: member.guild.id, err: err?.message }, 'Failed to send vanity log message');
    }
  }
}

export const vanityService = new VanityService();
