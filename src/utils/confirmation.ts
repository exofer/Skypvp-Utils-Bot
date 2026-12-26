import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType,
  type ButtonInteraction, type ChatInputCommandInteraction, type EmbedBuilder,
} from 'discord.js';
import { infoEmbed, warningEmbed } from './embeds.js';

interface Confirmation {
  prefix: string;
  preview: EmbedBuilder;
  confirmLabel: string;
  destructive?: boolean;
  cancelled: string;
}

/** Present a single-use confirmation on an already deferred private reply. */
export async function confirmAction(
  interaction: ChatInputCommandInteraction | ButtonInteraction,
  options: Confirmation
): Promise<boolean> {
  const confirmId = `${options.prefix}_confirm:${interaction.id}`;
  const cancelId = `${options.prefix}_cancel:${interaction.id}`;
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(confirmId)
      .setLabel(options.confirmLabel)
      .setStyle(options.destructive ? ButtonStyle.Danger : ButtonStyle.Success),
    new ButtonBuilder().setCustomId(cancelId).setLabel('Cancel').setStyle(ButtonStyle.Secondary)
  );

  const message = await interaction.editReply({ embeds: [options.preview], components: [row] });
  const button = await message.awaitMessageComponent({
    componentType: ComponentType.Button,
    filter: (click) => click.user.id === interaction.user.id && click.guildId === interaction.guildId &&
      (click.customId === confirmId || click.customId === cancelId),
    time: 60_000,
  }).catch(() => null);

  if (!button) {
    await interaction.editReply({
      embeds: [warningEmbed('⌛ Confirmation expired', `${options.cancelled} Run the command again to retry.`)],
      components: [],
    });
    return false;
  }
  if (button.customId === cancelId) {
    await button.update({ embeds: [infoEmbed('Cancelled', options.cancelled)], components: [] });
    return false;
  }
  // Remove the controls as soon as the seller or account holder confirms.
  await button.update({ components: [] });
  return true;
}
