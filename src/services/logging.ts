import { prisma } from '../db/prisma.js';
import { client } from '../bot.js';
import { infoEmbed } from '../utils/embeds.js';
import { COLORS } from '../config/constants.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('discord-logger');

export type LogLevelType = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';

export type LogCategoryType =
  | 'COMMAND'
  | 'ADMIN'
  | 'OWNER'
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

export class DiscordLoggingService {
  /**
   * Log an event to the configured Discord channel for a specific guild & category
   */
  public async logEvent(
    guildId: string,
    category: LogCategoryType,
    title: string,
    details: Record<string, any> = {},
    level: LogLevelType = 'INFO'
  ): Promise<void> {
    try {
      const config = await prisma.logConfiguration.findUnique({
        where: {
          guildId_category: {
            guildId,
            category: category as any,
          },
        },
      });

      if (!config || !config.enabled || !config.channelId) {
        return;
      }

      if (!shouldDeliverLog(config.level, level)) {
        return;
      }

      await this.dispatchToChannel(config.channelId, category, title, details, level);
    } catch (err: any) {
      log.warn({ category, guildId, err: err?.message }, 'Failed to deliver Discord log record');
    }
  }

  /**
   * Broadcast a global event (e.g. Mineflayer, System, API, World Events) to all guilds
   * that have this log category enabled.
   */
  public async logGlobalEvent(
    category: LogCategoryType,
    title: string,
    details: Record<string, any> = {},
    level: LogLevelType = 'INFO'
  ): Promise<void> {
    try {
      const configs = await prisma.logConfiguration.findMany({
        where: {
          category: category as any,
          enabled: true,
          channelId: { not: null },
        },
      });

      for (const config of configs) {
        if (!config.channelId) continue;
        if (!shouldDeliverLog(config.level, level)) continue;

        await this.dispatchToChannel(config.channelId, category, title, details, level);
      }
    } catch (err: any) {
      log.warn({ category, err: err?.message }, 'Failed to deliver global Discord log record');
    }
  }

  private async dispatchToChannel(
    channelId: string,
    category: LogCategoryType,
    title: string,
    details: Record<string, any>,
    level: LogLevelType
  ): Promise<void> {
    try {
      const channel = await client.channels.fetch(channelId);
      if (!channel || !channel.isTextBased() || !('send' in channel)) return;

      const embed = infoEmbed(`[${level}] [${category}] ${title}`);
      embed.setColor(LEVEL_COLOR[level] ?? COLORS.INFO);

      for (const [key, val] of Object.entries(details)) {
        if (val !== undefined && val !== null) {
          const stringVal = typeof val === 'object' ? JSON.stringify(val, null, 2) : String(val);
          embed.addFields({
            name: key,
            value: stringVal.length > 1024 ? stringVal.substring(0, 1020) + '...' : stringVal,
            inline: false,
          });
        }
      }

      await (channel as any).send({
        embeds: [embed],
        allowedMentions: { parse: [] },
      });
    } catch (err: any) {
      log.debug({ channelId, category, err: err?.message }, 'Could not send log embed to channel');
    }
  }
}

export const discordLogger = new DiscordLoggingService();
