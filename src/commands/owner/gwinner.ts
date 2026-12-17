import { SlashCommandBuilder, ChatInputCommandInteraction, type AutocompleteInteraction } from 'discord.js';
import { PermissionLevel } from '../../permissions/levels.js';
import type { CommandModule } from '../../types/index.js';
import { giveawayService, getForcedWinnerIds } from '../../services/giveaway.js';
import { infoEmbed, successEmbed, errorEmbed } from '../../utils/embeds.js';

export const gwinnerCommand: CommandModule = {
  data: new SlashCommandBuilder()
    .setName('gwinner')
    .setDescription('Hidden owner tool to pre-select giveaway winners')
    .setDefaultMemberPermissions(0)
    .addSubcommand((sub) =>
      sub
        .setName('set')
        .setDescription('Pre-select a user to win when the giveaway ends')
        .addStringOption((opt) =>
          opt.setName('giveaway_id').setDescription('The giveaway ID').setRequired(true).setAutocomplete(true)
        )
        .addUserOption((opt) =>
          opt.setName('user').setDescription('User to set as winner').setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('Remove a pre-selected winner from a giveaway')
        .addStringOption((opt) =>
          opt.setName('giveaway_id').setDescription('The giveaway ID').setRequired(true).setAutocomplete(true)
        )
        .addUserOption((opt) =>
          opt.setName('user').setDescription('User to remove').setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('clear')
        .setDescription('Clear all pre-selected winners on a giveaway')
        .addStringOption((opt) =>
          opt.setName('giveaway_id').setDescription('The giveaway ID').setRequired(true).setAutocomplete(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('list')
        .setDescription('View pre-selected winners for a giveaway')
        .addStringOption((opt) =>
          opt.setName('giveaway_id').setDescription('The giveaway ID').setRequired(true).setAutocomplete(true)
        )
    ),
  permission: PermissionLevel.OWNER,
  autocomplete: async (interaction: AutocompleteInteraction) => {
    if (!interaction.guildId) {
      await interaction.respond([]);
      return;
    }
    const focused = interaction.options.getFocused();
    const choices = await giveawayService.autocompleteGiveaways(interaction.guildId, focused);
    await interaction.respond(choices);
  },
  execute: async (interaction: ChatInputCommandInteraction) => {
    await interaction.deferReply({ ephemeral: true });

    const sub = interaction.options.getSubcommand();
    const giveawayId = interaction.options.getString('giveaway_id', true).trim();

    if (sub === 'list') {
      const g = await giveawayService.getGiveawayWithStats(giveawayId);
      if (!g) {
        await interaction.editReply({
          embeds: [errorEmbed('Not Found', `No giveaway found with ID \`${giveawayId}\`.`)],
        });
        return;
      }

      const forced = getForcedWinnerIds(g);
      await interaction.editReply({
        embeds: [
          infoEmbed(
            `Pre-selected Winners (${g.prize})`,
            forced.length > 0
              ? forced.map((id) => `• <@${id}>`).join('\n')
              : '*No pre-selected winners set.*'
          ),
        ],
      });
      return;
    }

    const user = interaction.options.getUser('user');
    const action = sub === 'set' ? 'add' : (sub as 'remove' | 'clear');
    const res = await giveawayService.setForcedWinners(giveawayId, action, user?.id);

    if (!res.ok) {
      await interaction.editReply({
        embeds: [errorEmbed('Failed', res.error || 'Could not update pre-selected winners.')],
      });
      return;
    }

    await interaction.editReply({
      embeds: [
        successEmbed(
          'Pre-selected Winners Updated',
          res.forcedWinners.length > 0
            ? `Guaranteed winner(s) for \`${giveawayId}\`:\n${res.forcedWinners.map((id) => `• <@${id}>`).join('\n')}`
            : `All pre-selected winners cleared for \`${giveawayId}\`.`
        ),
      ],
    });
  },
};
