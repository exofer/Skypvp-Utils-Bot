import { prisma } from '../db/prisma.js';
import { client } from '../bot.js';
import { infoEmbed, truncateField } from '../utils/embeds.js';
import { redactLogText, serializeLogDetails } from '../utils/commandLogs.js';
import { COLORS, EMBED_LIMITS } from '../config/constants.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('discord-logger');

export type LogLevelType = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';

export type LogCategoryType =
  | 'COMMAND'
  | 'ADMIN'
  | 'OWNER'
  | 'TRADE'
  | 'AUCTION'
  | 'EVENT'
  | 'KOTH'
  | 'STRONGHOLD'
  | 'OUTPOST'
  | 'CHAT_BRIDGE'
  | 'MINEFLAYER'
  | 'SYSTEM'
  | 'API'
  | 'UPDATE_PUBLICATION';

const LEVEL_WEIGHT: Record<LogLevelType, number> = {
  DEBUG: 10,
  INFO: 20,
  WARN: 30,
  ERROR: 40,
};

const LEVEL_COLOR: Record<LogLevelType, number> = {
  DEBUG: COLORS.CHAT,
  INFO: COLORS.INFO,
  WARN: COLORS.WARNING,
  ERROR: COLORS.ERROR,
};

export function shouldDeliverLog(configuredLevel: string | null | undefined, eventLevel: LogLevelType): boolean {
  const minKey = ((configuredLevel || 'INFO').toUpperCase() as LogLevelType);
  const minWeight = LEVEL_WEIGHT[minKey] ?? LEVEL_WEIGHT.INFO;
  const eventWeight = LEVEL_WEIGHT[eventLevel] ?? LEVEL_WEIGHT.INFO;
  return eventWeight >= minWeight;
}

export type LogDeliveryResult = 'sent' | 'unconfigured' | 'disabled' | 'filtered' | 'unavailable' | 'failed';

function buildLogEmbed(
  category: LogCategoryType,
  level: LogLevelType,
  title: string,
  details: Record<string, unknown>
) {
  const embed = infoEmbed(redactLogText(title).trim() || 'Bot event')
    .setAuthor({ name: `${category.replaceAll('_', ' ')} • ${level}` })
    .setColor(LEVEL_COLOR[level]);
  const safeDetails = JSON.parse(serializeLogDetails(details));
  const fields = Object.entries(safeDetails).filter(([, value]) => value != null && value !== '');
  let remaining = EMBED_LIMITS.TOTAL_CHARACTERS - embed.length;
  for (const [key, value] of fields) {
    if (embed.data.fields?.length === EMBED_LIMITS.FIELDS_COUNT || remaining < 8) break;
    const label = key.replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ').trim() || 'Details';
    const name = truncateField(redactLogText(label), Math.min(EMBED_LIMITS.FIELD_NAME, remaining - 4));
    const text = typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
    const content = truncateField(text.trim() || '—', Math.min(EMBED_LIMITS.FIELD_VALUE, remaining - name.length));
    embed.addFields({ name, value: content, inline: content.length <= 80 && !content.includes('\n') });
    remaining -= name.length + content.length;
  }
  return embed;
}

export class DiscordLoggingService {
  /**
   * Log an event to the configured Discord channel for a specific guild & category
   */
  public async logEvent(
    guildId: string,
    category: LogCategoryType,
    title: string,
    details: Record<string, unknown> = {},
    level: LogLevelType = 'INFO'
  ): Promise<LogDeliveryResult> {
    try {
      const config = await prisma.logConfiguration.findUnique({
        where: {
          guildId_category: {
            guildId,
            category,
          },
        },
      });

      if (!config?.channelId) return 'unconfigured';
      if (!config.enabled) return 'disabled';
      if (!shouldDeliverLog(config.level, level)) return 'filtered';

      return await this.dispatchToChannel(guildId, config.channelId, category, title, details, level);
    } catch (err: any) {
      log.warn({ category, guildId, err: err?.message }, 'Failed to deliver Discord log record');
      return 'failed';
    }
  }

  /**
   * Broadcast a global event (e.g. Mineflayer, System, API, World Events) to all guilds
   * that have this log category enabled.
   */
  public async logGlobalEvent(
    category: LogCategoryType,
    title: string,
    details: Record<string, unknown> = {},
    level: LogLevelType = 'INFO'
  ): Promise<void> {
    try {
      const configs = await prisma.logConfiguration.findMany({
        where: {
          category,
          enabled: true,
          channelId: { not: null },
        },
      });

      for (const config of configs) {
        if (!config.channelId) continue;
        if (!shouldDeliverLog(config.level, level)) continue;

        await this.dispatchToChannel(config.guildId, config.channelId, category, title, details, level);
      }
    } catch (err: any) {
      log.warn({ category, err: err?.message }, 'Failed to deliver global Discord log record');
    }
  }

  private async dispatchToChannel(
    guildId: string,
    channelId: string,
    category: LogCategoryType,
    title: string,
    details: Record<string, unknown>,
    level: LogLevelType
  ): Promise<LogDeliveryResult> {
    try {
      const channel = await client.channels.fetch(channelId);
      if (!channel?.isSendable() || !('guildId' in channel) || channel.guildId !== guildId) {
        return 'unavailable';
      }

      await channel.send({
        embeds: [buildLogEmbed(category, level, title, details)],
        allowedMentions: { parse: [] },
      });
      return 'sent';
    } catch (err: any) {
      log.warn({ guildId, channelId, category, code: err?.code }, 'Could not send Discord log embed');
      return 'failed';
    }
  }
}

export const discordLogger = new DiscordLoggingService();
