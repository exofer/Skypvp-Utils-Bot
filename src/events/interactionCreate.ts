import {
  type Interaction,
  type ChatInputCommandInteraction,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import { commands, buttonHandlers, modalHandlers, selectMenuHandlers } from '../bot.js';
import { checkPermission } from '../permissions/guard.js';
import { PermissionLevel } from '../permissions/levels.js';
import { createLogger } from '../utils/logger.js';
import { errorEmbed, unauthorizedEmbed, publicCommandsDisabledEmbed } from '../utils/embeds.js';
import { prisma } from '../db/prisma.js';
import { discordLogger, type LogCategoryType } from '../services/logging.js';
import { commandTargets, PRIVATE_COMMANDS, serializeLogDetails } from '../utils/commandLogs.js';

const log = createLogger('interactionCreate');

export async function handleInteraction(interaction: Interaction): Promise<void> {
  try {
    if (interaction.isChatInputCommand()) {
      await handleCommand(interaction);
    } else if (interaction.isAutocomplete()) {
      await handleAutocomplete(interaction);
    } else if (interaction.isButton()) {
      await handleButton(interaction);
    } else if (interaction.isModalSubmit()) {
      await handleModal(interaction);
    } else if (interaction.isStringSelectMenu()) {
      await handleSelectMenu(interaction);
    }
  } catch (err: any) {
    log.error({ err: err?.message ?? err }, 'Unhandled error during interaction processing');
  }
}

async function handleAutocomplete(interaction: AutocompleteInteraction): Promise<void> {
  const command = commands.get(interaction.commandName);
  if (!command?.autocomplete) return;
  try {
    await command.autocomplete(interaction);
  } catch (err: any) {
    log.debug({ command: interaction.commandName, err: err?.message }, 'Autocomplete error');
  }
}

function logCommand(
  interaction: ChatInputCommandInteraction,
  permission: PermissionLevel,
  startedAt: number,
  outcome: 'Handled' | 'Denied' | 'Failed',
  reason?: string
): void {
  if (!interaction.guildId || PRIVATE_COMMANDS.includes(interaction.commandName)) return;
  const trade = ['trade', 'trades', 'tradeadmin', 'tradeclose'].includes(interaction.commandName);
  // Trading emits specific listing and thread events. Browsing and cancelled drafts stay quiet.
  if (trade && outcome === 'Handled' && interaction.commandName !== 'tradeadmin') return;
  if (trade && outcome === 'Handled' && interaction.options.getSubcommand(false) === 'remove') return;
  const category: LogCategoryType = trade ? 'TRADE'
    : permission === PermissionLevel.OWNER ? 'OWNER'
    : permission === PermissionLevel.PUBLIC ? 'COMMAND' : 'ADMIN';
  const path = [
    interaction.commandName,
    interaction.options.getSubcommandGroup?.(false),
    interaction.options.getSubcommand(false),
  ].filter(Boolean).join(' ');
  const targets = commandTargets(interaction.options.data ?? []);
  const details = {
    User: `<@${interaction.user.id}> (${interaction.user.tag})`,
    Channel: interaction.channelId ? `<#${interaction.channelId}>` : undefined,
    Duration: `${Date.now() - startedAt} ms`,
    Targets: targets.join(', ') || undefined,
    Reason: reason,
    Interaction: outcome === 'Failed' ? interaction.id : undefined,
  };
  const level = outcome === 'Failed' ? 'ERROR' : outcome === 'Denied' ? 'WARN' : 'INFO';
  void discordLogger.logEvent(
    interaction.guildId,
    outcome === 'Failed' && !trade ? 'SYSTEM' : category,
    `${outcome} /${path}`,
    details,
    level
  );
}

async function handleCommand(interaction: ChatInputCommandInteraction): Promise<void> {
  const startedAt = Date.now();
  const command = commands.get(interaction.commandName);
  if (!command) {
    log.warn({ commandName: interaction.commandName }, 'Unknown command invoked');
    await interaction.reply({
      embeds: [errorEmbed('Command Not Found', 'This command is not registered.')],
      ephemeral: true,
    });
    return;
  }

  // Permission check
  const permCheck = await checkPermission(interaction, command.permission);
  if (!permCheck.allowed) {
    if (command.permission !== PermissionLevel.PUBLIC) {
      logCommand(interaction, command.permission, startedAt, 'Denied', permCheck.reason);
    }
    if (command.permission === PermissionLevel.PUBLIC) {
      await interaction.reply({
        embeds: [publicCommandsDisabledEmbed(permCheck.reason)],
        ephemeral: true,
      });
    } else {
      await interaction.reply({
        embeds: [unauthorizedEmbed(permCheck.reason ?? 'You do not have permission to execute this command.')],
        ephemeral: true,
      });
    }
    return;
  }

  // Audit privileged commands, including delegated giveaway management.
  if (command.permission !== PermissionLevel.PUBLIC) {
    try {
      await prisma.adminAuditLog.create({
        data: {
          guildId: interaction.guildId,
          userId: interaction.user.id,
          action: `CMD:${interaction.commandName}`,
          details: serializeLogDetails({
            options: interaction.options.data,
            channelId: interaction.channelId,
            interactionId: interaction.id,
            subcommand: interaction.options.getSubcommand(false),
          }),
        },
      });
    } catch (e: any) {
      log.error({ err: e.message }, 'Failed to record admin audit log');
    }
  }

  try {
    await command.execute(interaction);
  } catch (err: any) {
    log.error({ command: interaction.commandName, interactionId: interaction.id, err: err?.message, stack: err?.stack }, 'Command execution error');
    // The interaction ID correlates failures with the internal stack trace.
    const code = typeof err?.code === 'number' ? ` (code ${err.code})` : '';
    logCommand(interaction, command.permission, startedAt, 'Failed', `${err?.name || 'Error'}${code}`);

    const replyPayload = {
      embeds: [
        errorEmbed(
          'Command Failed',
          'An unexpected error occurred while executing this command. The issue has been logged.',
        ),
      ],
      ephemeral: true,
    };

    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(replyPayload).catch(() => {});
    } else {
      await interaction.reply(replyPayload).catch(() => {});
    }
    return;
  }

  logCommand(interaction, command.permission, startedAt, 'Handled');
}

async function handleButton(interaction: ButtonInteraction): Promise<void> {
  for (const handler of buttonHandlers) {
    if (interaction.customId.startsWith(handler.customId)) {
      const access = await checkPermission(interaction, handler.permission);
      if (!access.allowed) {
        await interaction.reply({
          embeds: [unauthorizedEmbed(access.reason || 'You do not have permission to interact with this button.')],
          ephemeral: true,
        });
        return;
      }
      await handler.execute(interaction);
      return;
    }
  }
}

async function handleModal(interaction: ModalSubmitInteraction): Promise<void> {
  for (const handler of modalHandlers) {
    if (interaction.customId.startsWith(handler.customId)) {
      const access = await checkPermission(interaction, handler.permission);
      if (!access.allowed) {
        await interaction.reply({
          embeds: [unauthorizedEmbed(access.reason || 'You do not have permission to submit this modal.')],
          ephemeral: true,
        });
        return;
      }
      await handler.execute(interaction);
      return;
    }
  }
}

async function handleSelectMenu(interaction: StringSelectMenuInteraction): Promise<void> {
  for (const handler of selectMenuHandlers) {
    if (interaction.customId.startsWith(handler.customId)) {
      const access = await checkPermission(interaction, handler.permission);
      if (!access.allowed) {
        await interaction.reply({
          embeds: [unauthorizedEmbed(access.reason || 'You do not have permission to use this menu.')],
          ephemeral: true,
        });
        return;
      }
      await handler.execute(interaction);
      return;
    }
  }
}
