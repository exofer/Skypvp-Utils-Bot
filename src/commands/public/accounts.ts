import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
  type SlashCommandStringOption,
} from 'discord.js';
import { Prisma, type MinecraftLink } from '@prisma/client';
import { prisma } from '../../db/prisma.js';
import { PermissionLevel } from '../../permissions/levels.js';
import { checkPermission } from '../../permissions/guard.js';
import type { CommandModule } from '../../types/index.js';
import { errorEmbed, infoEmbed, successEmbed, warningEmbed } from '../../utils/embeds.js';
import { confirmAction } from '../../utils/confirmation.js';
import { createLogger } from '../../utils/logger.js';

const log = createLogger('minecraft-links');
const activeChanges = new Set<string>();
type Action = 'linkacc' | 'rename' | 'unlink';

function findLink(guildId: string, userId: string) {
  return prisma.minecraftLink.findUnique({ where: { guildId_userId: { guildId, userId } } });
}

function ignOption(option: SlashCommandStringOption) {
  return option.setName('ign')
    .setDescription('Minecraft username, 3–16 letters, numbers or underscores')
    .setMinLength(3)
    .setMaxLength(16);
}

function avatarUrl(ign: string) {
  return `https://mc-heads.net/avatar/${encodeURIComponent(ign)}/100`;
}

function accountCard(title: string, description: string, ign: string) {
  return infoEmbed(title, description).setThumbnail(avatarUrl(ign));
}

function prompt(action: Action, current: MinecraftLink | null, ign: string) {
  const previous = current?.ign;
  const footer = { text: 'SkyPvP Accounts • Confirm within 60 seconds' };
  if (action === 'unlink') {
    return warningEmbed('🔓 Unlink Minecraft Account?', `Remove \`${ign}\` from your profile in this server?`)
      .addFields({ name: '👤 Server Nickname', value: 'Your previous nickname will be restored if your current one still matches your IGN.' })
      .setFooter(footer);
  }
  if (previous === ign) {
    return accountCard('🎮 Restore Server Nickname?', `Set your nickname in this server back to \`${ign}\`?`, ign)
      .setFooter(footer);
  }
  const title = previous ? '🎮 Change Linked IGN?' : '🎮 Link Minecraft Account?';
  const change = previous ? `Replace \`${previous}\` with \`${ign}\`` : `Link \`${ign}\``;
  return accountCard(title, `${change} and set your nickname to \`${ign}\` in this server?`, ign)
    .addFields({ name: '👥 Who Can See It?', value: 'Members can use `/showign` to look up your self-reported IGN.' })
    .setFooter(footer);
}

async function applyChange(member: GuildMember, current: MinecraftLink | null, ign: string, action: Action) {
  const nickname = member.nickname;
  const guildId = member.guild.id;
  const userId = member.id;
  const unlink = action === 'unlink';
  const target = unlink ? current?.previousNickname ?? null : ign;
  const changeNickname = nickname !== target && (!unlink || nickname === ign);

  // Reserve the name before changing Discord. A stale confirmation cannot replace a different link.
  if (current) {
    const where = { id: current.id, ign: current.ign };
    if (unlink) {
      await prisma.minecraftLink.delete({ where });
    } else {
      await prisma.minecraftLink.update({
        where,
        data: {
          ign,
          ignKey: ign.toLowerCase(),
          previousNickname: nickname === current.ign ? current.previousNickname : nickname,
        },
      });
    }
  } else {
    await prisma.minecraftLink.create({
      data: { guildId, userId, ign, ignKey: ign.toLowerCase(), previousNickname: nickname },
    });
  }

  const summary = unlink
    ? `Removed your link to \`${ign}\`.`
    : `Your linked IGN in this server is \`${ign}\`.`;
  if (changeNickname) {
    try {
      await member.setNickname(target, `Minecraft account /${action} requested by ${userId}`);
    } catch (error) {
      log.warn({ guildId, userId, error }, 'Discord nickname change failed');
      const next = unlink
        ? 'You can reset your nickname manually or ask a server admin.'
        : 'Ask an admin to check **Manage Nicknames** and put the bot’s role above yours, then use `/rename` to retry.';
      return warningEmbed('Nickname update failed', `${summary} Discord could not update your nickname. ${next}`);
    }
  }

  if (unlink) {
    const result = changeNickname ? 'Your previous nickname was restored.' : 'Your current nickname was kept.';
    return successEmbed('🔓 Account Unlinked', `${summary} ${result}`);
  }
  return successEmbed(action === 'linkacc' ? '✅ Account Linked' : '✅ Nickname Updated', summary)
    .setThumbnail(avatarUrl(ign));
}

async function manageAccount(interaction: ChatInputCommandInteraction, action: Action) {
  if (!interaction.guild) {
    await interaction.reply({ ephemeral: true, embeds: [errorEmbed('Server Only', 'Use this command in a server.')] });
    return;
  }
  const guild = interaction.guild;
  const userId = interaction.user.id;
  const requested = action === 'unlink'
    ? undefined
    : interaction.options.getString('ign', action === 'linkacc')?.trim();
  if (requested != null && !/^[a-zA-Z0-9_]{3,16}$/.test(requested)) {
    await interaction.reply({
      ephemeral: true,
      embeds: [errorEmbed('Invalid IGN', 'Use 3–16 letters, numbers or underscores.')],
    });
    return;
  }

  await interaction.deferReply({ ephemeral: true });
  const current = await findLink(guild.id, userId);
  if (action === 'linkacc' && current) {
    await interaction.editReply({
      embeds: [infoEmbed('Already linked', `You linked \`${current.ign}\`. Use \`/rename\` to change it or \`/unlink\` to remove it.`)],
    });
    return;
  }
  const ign = requested ?? current?.ign;
  if (!ign || (action !== 'linkacc' && !current)) {
    await interaction.editReply({ embeds: [infoEmbed('No linked IGN', 'Use `/linkacc` to link your Minecraft username first.')] });
    return;
  }

  const confirmed = await confirmAction(interaction, {
    prefix: 'ign',
    preview: prompt(action, current, ign),
    confirmLabel: action === 'unlink' ? 'Unlink' : action === 'rename' ? 'Update Nickname' : 'Link Account',
    destructive: action === 'unlink',
    cancelled: 'Your account and nickname are unchanged.',
  });
  if (!confirmed) return;

  const finish = async (embed: ReturnType<typeof infoEmbed>) => {
    await interaction.editReply({ embeds: [embed], components: [] });
  };
  const permission = await checkPermission(interaction, PermissionLevel.PUBLIC);
  if (!permission.allowed) {
    await finish(errorEmbed('Command unavailable', permission.reason));
    return;
  }

  const key = `${guild.id}:${userId}`;
  if (activeChanges.has(key)) {
    await finish(errorEmbed('Update in progress', 'Wait for your previous update to finish, then try again.'));
    return;
  }
  activeChanges.add(key);
  let result;
  try {
    const member = await guild.members.fetch({ user: userId, force: true });
    result = await applyChange(member, current, ign, action);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      result = errorEmbed('Already linked', 'You or another member already linked this IGN in this server. Check `/showign` or ask an admin for help.');
    } else if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
      result = errorEmbed('Link changed', 'Your link changed after this prompt opened. Run the command again.');
    } else {
      log.error({ guildId: guild.id, userId, error }, 'Could not update Minecraft link');
      result = errorEmbed('Update failed', 'Unable to update your Minecraft link. Please try again.');
    }
  } finally {
    activeChanges.delete(key);
  }
  await finish(result);
}

export const accountCommands: CommandModule[] = [
  {
    data: new SlashCommandBuilder()
      .setName('linkacc')
      .setDescription('Link your Minecraft IGN and set your server nickname')
      .setDMPermission(false)
      .addStringOption((option) => ignOption(option).setRequired(true)),
    permission: PermissionLevel.PUBLIC,
    execute: (interaction) => manageAccount(interaction, 'linkacc'),
  },
  {
    data: new SlashCommandBuilder()
      .setName('showign')
      .setDescription('Look up a member’s linked Minecraft username in this server')
      .setDMPermission(false)
      .addUserOption((option) => option.setName('user').setDescription('Member to look up (defaults to you)')),
    permission: PermissionLevel.PUBLIC,
    execute: async (interaction) => {
      if (!interaction.guildId) {
        await interaction.reply({ ephemeral: true, embeds: [errorEmbed('Server Only', 'Use this command in a server.')] });
        return;
      }
      const target = interaction.options.getUser('user') ?? interaction.user;
      const link = await findLink(interaction.guildId, target.id);
      if (!link) {
        const message = target.id === interaction.user.id
          ? 'Use `/linkacc` to link your Minecraft username.'
          : 'This member has no linked IGN in this server.';
        await interaction.reply({ ephemeral: true, embeds: [infoEmbed('No linked IGN', message)] });
        return;
      }
      await interaction.reply({
        embeds: [accountCard('🎮 Minecraft Profile', `<@${target.id}> linked \`${link.ign}\` in this server.`, link.ign)
          .setFooter({ text: 'SkyPvP Accounts • Self-reported by the member' })],
        allowedMentions: { parse: [] },
      });
    },
  },
  {
    data: new SlashCommandBuilder()
      .setName('unlink')
      .setDescription('Remove your Minecraft link and restore your previous server nickname')
      .setDMPermission(false),
    permission: PermissionLevel.PUBLIC,
    execute: (interaction) => manageAccount(interaction, 'unlink'),
  },
  {
    data: new SlashCommandBuilder()
      .setName('rename')
      .setDescription('Change your linked IGN or reapply it as your server nickname')
      .setDMPermission(false)
      .addStringOption((option) => ignOption(option).setDescription('New IGN (leave blank to reapply your linked IGN)')),
    permission: PermissionLevel.PUBLIC,
    execute: (interaction) => manageAccount(interaction, 'rename'),
  },
];
