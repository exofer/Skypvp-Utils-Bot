import {
  ActivityType,
  EmbedBuilder,
  type Guild,
  type GuildMember,
  type Presence,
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
      vanityText: string;
      roleId: string;
      logChannelId?: string | null;
      removeOnMissing?: boolean;
      enabled?: boolean;
    }
  ): Promise<VanityConfig> {
    const config = await prisma.vanityConfig.upsert({
      where: { guildId },
      update: {
        vanityText: data.vanityText.trim(),
        roleId: data.roleId,
        logChannelId: data.logChannelId !== undefined ? data.logChannelId : undefined,
        removeOnMissing: data.removeOnMissing ?? true,
        enabled: data.enabled ?? true,
      },
      create: {
        guildId,
        vanityText: data.vanityText.trim(),
        roleId: data.roleId,
        logChannelId: data.logChannelId ?? null,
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

    // Never strip vanity roles when a user goes offline (Discord clears activities on offline)
    if (newPresence.status === 'offline') return;

    const config = await this.getConfig(guild.id);
    if (!config || !config.enabled || !config.roleId || !config.vanityText) {
      return;
    }

    await this.evaluateMemberPresence(member, newPresence, config);
  }

  private async evaluateMemberPresence(
    member: GuildMember,
    presence: Presence,
    config: VanityConfig
  ): Promise<'added' | 'removed' | 'unchanged' | 'error'> {
    if (!config.roleId || !config.vanityText) return 'unchanged';

    const statusText = extractCustomStatus(presence);
    const hasVanity = matchesVanity(statusText, config.vanityText);
    const hasRole = member.roles.cache.has(config.roleId);

    if (hasVanity && !hasRole) {
      try {
        await member.roles.add(config.roleId, `Vanity "${config.vanityText}" detected in custom status`);
        log.info(
          { guildId: member.guild.id, userId: member.id, roleId: config.roleId },
          'Granted vanity role to member'
        );
        await this.sendLog(member, config, 'ADDED', statusText);
        return 'added';
      } catch (err: any) {
        log.warn(
          { guildId: member.guild.id, userId: member.id, err: err?.message },
          'Failed to add vanity role to member'
        );
        return 'error';
      }
    }

    if (!hasVanity && hasRole && config.removeOnMissing) {
      try {
        await member.roles.remove(config.roleId, `Vanity "${config.vanityText}" removed from custom status`);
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
   * Scan all online/idle/dnd members in a guild and sync the vanity role.
   */
  public async syncGuildVanity(guild: Guild): Promise<{
    checked: number;
    added: number;
    removed: number;
    errors: number;
  }> {
    const config = await this.getConfig(guild.id);
    if (!config || !config.enabled || !config.roleId || !config.vanityText) {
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
        if (!presence || presence.status === 'offline') continue;

        checked++;
        const result = await this.evaluateMemberPresence(member, presence, config);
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
      where: { enabled: true, roleId: { not: null }, vanityText: { not: null } },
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
    statusText: string
  ): Promise<void> {
    if (!config.logChannelId) return;

    try {
      const channel = await client.channels.fetch(config.logChannelId);
      if (!channel || !channel.isTextBased() || !('send' in channel)) return;

      const isAdded = action === 'ADDED';
      const embed = new EmbedBuilder()
        .setColor(isAdded ? COLORS.SUCCESS : COLORS.WARNING)
        .setTitle(isAdded ? '✨ Vanity Role Granted' : '💨 Vanity Role Removed')
        .setDescription(
          `**Member:** <@${member.id}> (\`${member.user.tag}\`)\n` +
            `**Role:** <@&${config.roleId}>\n` +
            `**Custom Status:** \`${statusText || '(empty)'}\``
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
