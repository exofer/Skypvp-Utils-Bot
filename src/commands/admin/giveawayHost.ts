import { SlashCommandBuilder } from 'discord.js';
import { prisma } from '../../db/prisma.js';
import { PermissionLevel } from '../../permissions/levels.js';
import type { CommandModule } from '../../types/index.js';
import { errorEmbed, infoEmbed, successEmbed } from '../../utils/embeds.js';

const PAGE_SIZE = 25;

export const giveawayHostCommand: CommandModule = {
  data: new SlashCommandBuilder()
    .setName('giveaway-host')
    .setDescription('Manage who can host giveaways in this server')
    .setDMPermission(false)
    .addSubcommand((sub) =>
      sub
        .setName('grant')
        .setDescription('Allow a member to create and manage their own giveaways')
        .addUserOption((opt) => opt.setName('user').setDescription('Server member').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('revoke')
        .setDescription('Remove a member’s giveaway hosting access')
        .addUserOption((opt) => opt.setName('user').setDescription('User to remove').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('list')
        .setDescription('List members granted giveaway hosting access')
        .addIntegerOption((opt) => opt.setName('page').setDescription('Page number').setMinValue(1))
    ),
  permission: PermissionLevel.ADMIN,
  execute: async (interaction) => {
    const guildId = interaction.guildId;
    if (!guildId) {
      await interaction.reply({ content: 'Manage giveaway hosts in a server.', ephemeral: true });
      return;
    }

    await interaction.deferReply({ ephemeral: true });
    const sub = interaction.options.getSubcommand();
    if (sub === 'list') {
      const total = await prisma.giveawayHost.count({ where: { guildId } });
      const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      const page = Math.min(pages, interaction.options.getInteger('page') ?? 1);
      const hosts = await prisma.giveawayHost.findMany({
        where: { guildId },
        orderBy: { userId: 'asc' },
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
      });
      const embed = infoEmbed(
        `Giveaway Hosts (${total})`,
        hosts.map(({ userId }) => `<@${userId}>`).join('\n') || 'No members have been granted hosting access.'
      );
      embed.setFooter({ text: `Page ${page} of ${pages} • Administrators and bot owners have access automatically.` });
      await interaction.editReply({ embeds: [embed] });
      return;
    }

    const user = interaction.options.getUser('user', true);
    const grant = { guildId, userId: user.id };
    if (sub === 'grant') {
      if (user.bot || !interaction.options.getMember('user')) {
        await interaction.editReply({ embeds: [errorEmbed('Invalid Host', 'Choose a member of this server who is a human user.')] });
        return;
      }
      await prisma.giveawayHost.upsert({
        where: { guildId_userId: grant },
        create: grant,
        update: {},
      });
      await interaction.editReply({
        embeds: [successEmbed('Hosting Access Granted', `<@${user.id}> can use \`/giveaway create\` and manage their own giveaways in this server.`)],
      });
    } else if (sub === 'revoke') {
      const { count } = await prisma.giveawayHost.deleteMany({ where: grant });
      await interaction.editReply({
        embeds: [count
          ? successEmbed('Hosting Access Revoked', `Removed the giveaway hosting grant for <@${user.id}>. Existing giveaways continue as scheduled.`)
          : infoEmbed('No Hosting Grant', `<@${user.id}> has no hosting grant in this server.`)],
      });
    }
  },
};
