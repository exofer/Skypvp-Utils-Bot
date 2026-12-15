import {
  SlashCommandBuilder,
  ChatInputCommandInteraction,
  ChannelType,
  AttachmentBuilder,
  PermissionFlagsBits,
} from 'discord.js';
import { PermissionLevel } from '../../permissions/levels.js';
import type { CommandModule } from '../../types/index.js';
import { prisma } from '../../db/prisma.js';
import { infoEmbed, successEmbed, errorEmbed } from '../../utils/embeds.js';
import { discordLogger, type LogCategoryType } from '../../services/logging.js';

const ALL_CATEGORIES: LogCategoryType[] = [
  'COMMAND',
  'ADMIN',
  'OWNER',
  'AUCTION',
  'EVENT',
  'KOTH',
  'STRONGHOLD',
  'OUTPOST',
  'CHAT_BRIDGE',
  'MINEFLAYER',
  'SYSTEM',
  'API',
  'UPDATE_PUBLICATION',
];

export const logsOwnerCommand: CommandModule = {
  data: new SlashCommandBuilder()
    .setName('ownerlogs')
    .setDescription('Configure 13-category Discord logging system and audit logs')
    .addSubcommand((sub) =>
      sub.setName('view').setDescription('View current logging channel configurations and status')
    )
    .addSubcommand((sub) =>
      sub
        .setName('level')
        .setDescription('Configure the minimum logging level')
        .addStringOption((opt) =>
          opt
            .setName('severity')
            .setDescription('Minimum severity level to log')
            .setRequired(true)
            .addChoices(
              { name: 'DEBUG (Detailed traces & diagnostics)', value: 'DEBUG' },
              { name: 'INFO (Normal operational messages)', value: 'INFO' },
              { name: 'WARN (Warnings and degraded operations)', value: 'WARN' },
              { name: 'ERROR (Failures and critical issues)', value: 'ERROR' }
            )
        )
        .addStringOption((opt) =>
          opt
            .setName('category')
            .setDescription('Specific category to set level for (leave empty for all)')
            .setRequired(false)
            .addChoices(...ALL_CATEGORIES.map((c) => ({ name: c, value: c })))
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('export')
        .setDescription('Export recent administrative audit logs as a downloadable file')
        .addIntegerOption((opt) =>
          opt
            .setName('limit')
            .setDescription('Number of records to export (default: 100, max: 1000)')
            .setMinValue(10)
            .setMaxValue(1000)
            .setRequired(false)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('channel')
        .setDescription('Set a channel for a specific log category')
        .addStringOption((opt) =>
          opt
            .setName('category')
            .setDescription('Log category')
            .setRequired(true)
            .addChoices(...ALL_CATEGORIES.map((c) => ({ name: c, value: c })))
        )
        .addChannelOption((opt) =>
          opt.setName('target').setDescription('Destination channel').addChannelTypes(ChannelType.GuildText).setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('Remove logging channel for a category')
        .addStringOption((opt) =>
          opt
            .setName('category')
            .setDescription('Log category')
            .setRequired(true)
            .addChoices(...ALL_CATEGORIES.map((c) => ({ name: c, value: c })))
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('toggle')
        .setDescription('Enable or disable a logging category')
        .addStringOption((opt) =>
          opt
            .setName('category')
            .setDescription('Log category')
            .setRequired(true)
            .addChoices(...ALL_CATEGORIES.map((c) => ({ name: c, value: c })))
        )
        .addBooleanOption((opt) => opt.setName('enabled').setDescription('Enable/Disable').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('test')
        .setDescription('Send a test message to a log category channel')
        .addStringOption((opt) =>
          opt
            .setName('category')
            .setDescription('Log category')
            .setRequired(true)
            .addChoices(...ALL_CATEGORIES.map((c) => ({ name: c, value: c })))
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('autosetup')
        .setDescription('Automatically configure all 13 log categories at once')
        .addStringOption((opt) =>
          opt
            .setName('mode')
            .setDescription('How to organize log channels (default: create_category)')
            .addChoices(
              { name: 'Auto-create private "Bot Logs" category & grouped channels', value: 'create_category' },
              { name: 'Route all 13 categories to a single channel', value: 'single_channel' }
            )
        )
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Target channel when using single_channel mode (defaults to current channel)')
            .addChannelTypes(ChannelType.GuildText)
        )
        .addStringOption((opt) =>
          opt
            .setName('level')
            .setDescription('Minimum log level (default: INFO)')
            .addChoices(
              { name: 'DEBUG', value: 'DEBUG' },
              { name: 'INFO', value: 'INFO' },
              { name: 'WARN', value: 'WARN' },
              { name: 'ERROR', value: 'ERROR' }
            )
        )
    ),
  permission: PermissionLevel.OWNER,
  execute: async (interaction: ChatInputCommandInteraction) => {
    const guildId = interaction.guildId;
    if (!guildId) return;

    const sub = interaction.options.getSubcommand();
    await interaction.deferReply({ ephemeral: true });

    if (sub === 'view') {
      const configs = await prisma.logConfiguration.findMany({
        where: { guildId },
      });

      const embed = infoEmbed('Discord Logging Configuration', 'Status of all 13 log categories:');
      const lines = ALL_CATEGORIES.map((cat) => {
        const found = configs.find((c) => c.category === cat);
        const channelStr = found?.channelId ? `<#${found.channelId}>` : '`Not Set`';
        const levelStr = found?.level ? `[${found.level}]` : '[INFO]';
        const status = found?.enabled ? '🟢' : '⚪';
        return `${status} **${cat}** ${levelStr}: ${channelStr}`;
      });

      embed.addFields({ name: 'Categories', value: lines.join('\n') });
      await interaction.editReply({ embeds: [embed] });
    } else if (sub === 'level') {
      const severity = interaction.options.getString('severity', true);
      const category = interaction.options.getString('category');

      if (category) {
        await prisma.logConfiguration.upsert({
          where: {
            guildId_category: { guildId, category: category as any },
          },
          update: { level: severity },
          create: { guildId, category: category as any, level: severity },
        });

        await interaction.editReply({
          embeds: [successEmbed('Log Level Set', `Log level for **${category}** set to **${severity}**.`)],
        });
      } else {
        for (const cat of ALL_CATEGORIES) {
          await prisma.logConfiguration.upsert({
            where: {
              guildId_category: { guildId, category: cat as any },
            },
            update: { level: severity },
            create: { guildId, category: cat as any, level: severity },
          });
        }

        await interaction.editReply({
          embeds: [successEmbed('Global Log Level Set', `Minimum log level for **all 13 categories** set to **${severity}**.`)],
        });
      }
    } else if (sub === 'export') {
      const limit = interaction.options.getInteger('limit') || 100;

      const logs = await prisma.adminAuditLog.findMany({
        where: { guildId },
        orderBy: { createdAt: 'desc' },
        take: limit,
      });

      if (logs.length === 0) {
        await interaction.editReply({
          embeds: [infoEmbed('No Audit Logs', 'There are no administrative audit logs recorded for this server yet.')],
        });
        return;
      }

      const formatted = logs.map((l) => ({
        id: l.id,
        timestamp: l.createdAt.toISOString(),
        userId: l.userId,
        action: l.action,
        details: l.details ? JSON.parse(l.details) : null,
      }));

      const jsonBuffer = Buffer.from(JSON.stringify(formatted, null, 2), 'utf-8');
      const attachment = new AttachmentBuilder(jsonBuffer, {
        name: `audit_logs_${guildId}_${Date.now()}.json`,
      });

      await interaction.editReply({
        content: `📁 Exported **${logs.length}** audit records for this server:`,
        files: [attachment],
      });
    } else if (sub === 'channel') {
      const category = interaction.options.getString('category', true) as LogCategoryType;
      const channel = interaction.options.getChannel('target', true);

      // Ensure GuildConfig exists first due to foreign key
      await prisma.guildConfig.upsert({
        where: { guildId },
        update: {},
        create: { guildId },
      });

      await prisma.logConfiguration.upsert({
        where: {
          guildId_category: { guildId, category: category as any },
        },
        update: { channelId: channel.id, enabled: true },
        create: { guildId, category: category as any, channelId: channel.id, enabled: true },
      });

      await interaction.editReply({
        embeds: [successEmbed('Channel Set', `Logs for **${category}** will be sent to <#${channel.id}>.`)],
      });
    } else if (sub === 'remove') {
      const category = interaction.options.getString('category', true) as LogCategoryType;
      await prisma.logConfiguration.deleteMany({
        where: { guildId, category: category as any },
      });
      await interaction.editReply({
        embeds: [successEmbed('Logging Removed', `Logging for **${category}** has been cleared.`)],
      });
    } else if (sub === 'toggle') {
      const category = interaction.options.getString('category', true) as LogCategoryType;
      const enabled = interaction.options.getBoolean('enabled', true);

      await prisma.logConfiguration.updateMany({
        where: { guildId, category: category as any },
        data: { enabled },
      });

      await interaction.editReply({
        embeds: [successEmbed('Toggled', `Category **${category}** is now **${enabled ? 'ENABLED' : 'DISABLED'}**.`)],
      });
    } else if (sub === 'test') {
      const category = interaction.options.getString('category', true) as LogCategoryType;
      await discordLogger.logEvent(guildId, category, 'Test Log Notification', {
        ExecutedBy: interaction.user.tag,
        Timestamp: new Date().toISOString(),
        Status: 'Verification Check OK',
      });

      await interaction.editReply({
        embeds: [successEmbed('Test Dispatched', `Test log record sent for **${category}**.`)],
      });
    } else if (sub === 'autosetup') {
      if (!interaction.guild) {
        await interaction.editReply({
          embeds: [errorEmbed('Guild Only', 'Auto logs setup can only be run inside a Discord server.')],
        });
        return;
      }

      const mode = interaction.options.getString('mode') || 'create_category';
      const level = interaction.options.getString('level') || 'INFO';

      await prisma.guildConfig.upsert({
        where: { guildId },
        update: {},
        create: { guildId },
      });

      if (mode === 'single_channel') {
        const targetChannel = interaction.options.getChannel('channel') || interaction.channel;
        if (!targetChannel) {
          await interaction.editReply({
            embeds: [errorEmbed('No Channel', 'Could not resolve a target channel.')],
          });
          return;
        }

        for (const cat of ALL_CATEGORIES) {
          await prisma.logConfiguration.upsert({
            where: { guildId_category: { guildId, category: cat as any } },
            update: { channelId: targetChannel.id, level, enabled: true },
            create: { guildId, category: cat as any, channelId: targetChannel.id, level, enabled: true },
          });
        }

        await interaction.editReply({
          embeds: [
            successEmbed(
              'Auto Logs Setup Complete',
              `All **${ALL_CATEGORIES.length}** log categories have been enabled and routed to <#${targetChannel.id}> at level \`${level}\`.`
            ),
          ],
        });
        return;
      }

      // create_category mode: create (or reuse) a private Bot Logs category with 5 grouped channels
      try {
        const botMember =
          interaction.guild.members.me ||
          (interaction.client.user
            ? await interaction.guild.members.fetch(interaction.client.user.id).catch(() => null)
            : null);

        if (botMember && !botMember.permissions.has(PermissionFlagsBits.ManageChannels)) {
          await interaction.editReply({
            embeds: [
              errorEmbed(
                'Missing Manage Channels Permission',
                'I need the **Manage Channels** permission to auto-create the `📋 Bot Logs` category and channels.\n\n' +
                  'Alternatively, run:\n`/ownerlogs autosetup mode:single_channel channel:#your-channel`'
              ),
            ],
          });
          return;
        }

        const canSetOverwrites =
          botMember?.permissions.has(PermissionFlagsBits.ManageRoles) ||
          botMember?.permissions.has(PermissionFlagsBits.Administrator) ||
          false;

        const botId = interaction.client.user?.id;
        const permissionOverwrites: any[] = [
          {
            id: interaction.guild.id, // @everyone role ID always equals guild ID
            deny: [PermissionFlagsBits.ViewChannel],
          },
        ];
        if (botId) {
          permissionOverwrites.push({
            id: botId,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.EmbedLinks,
            ],
          });
        }

        const existingChannels = await interaction.guild.channels.fetch().catch(() => null);
        let categoryChannel = existingChannels?.find(
          (c) => c && c.type === ChannelType.GuildCategory && c.name === '📋 Bot Logs'
        ) as any;

        if (!categoryChannel) {
          categoryChannel = await interaction.guild.channels.create({
            name: '📋 Bot Logs',
            type: ChannelType.GuildCategory,
            ...(canSetOverwrites ? { permissionOverwrites } : {}),
            reason: 'Auto logs setup via /ownerlogs autosetup',
          });
        }

        const groups: Array<{ name: string; categories: LogCategoryType[] }> = [
          { name: 'cmd-audit-logs', categories: ['COMMAND', 'ADMIN', 'OWNER'] },
          { name: 'skypvp-events-logs', categories: ['AUCTION', 'EVENT', 'KOTH', 'STRONGHOLD', 'OUTPOST'] },
          { name: 'chat-bridge-logs', categories: ['CHAT_BRIDGE'] },
          { name: 'mineflayer-logs', categories: ['MINEFLAYER'] },
          { name: 'system-api-logs', categories: ['SYSTEM', 'API', 'UPDATE_PUBLICATION'] },
        ];

        const summaryLines: string[] = [];
        for (const group of groups) {
          let ch = existingChannels?.find(
            (c) =>
              c &&
              c.type === ChannelType.GuildText &&
              c.parentId === categoryChannel.id &&
              c.name === group.name
          ) as any;

          if (!ch) {
            ch = await interaction.guild.channels.create({
              name: group.name,
              type: ChannelType.GuildText,
              parent: categoryChannel.id,
              reason: 'Auto logs setup via /ownerlogs autosetup',
            });
          }

          for (const cat of group.categories) {
            await prisma.logConfiguration.upsert({
              where: { guildId_category: { guildId, category: cat as any } },
              update: { channelId: ch.id, level, enabled: true },
              create: { guildId, category: cat as any, channelId: ch.id, level, enabled: true },
            });
          }

          summaryLines.push(`• <#${ch.id}> — ${group.categories.map((c) => `\`${c}\``).join(', ')}`);
        }

        const permNote = canSetOverwrites
          ? ''
          : '\n\n*Note: Bot lacked **Manage Roles** permission, so channel privacy overwrites were skipped. Adjust category permissions manually if needed.*';

        await interaction.editReply({
          embeds: [
            successEmbed(
              'Auto Logs Setup Complete',
              `Configured **${categoryChannel.name}** with all **13** log categories at level \`${level}\`:\n\n${summaryLines.join('\n')}${permNote}`
            ),
          ],
        });
      } catch (err: any) {
        await interaction.editReply({
          embeds: [
            errorEmbed(
              'Auto Logs Setup Failed',
              `Failed to create log channels: \`${err?.message || 'Unknown error'}\`\n\n` +
                'Make sure the bot has **Manage Channels** (and **Manage Roles** for private channels), or use:\n' +
                '`/ownerlogs autosetup mode:single_channel channel:#your-channel`'
            ),
          ],
        });
      }
    }
  },
};
