import {
  SlashCommandBuilder,
  ChatInputCommandInteraction,
  ChannelType,
  PermissionFlagsBits,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type BaseInteraction,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ModalSubmitInteraction,
  type TextBasedChannel,
} from 'discord.js';
import { checkPermission, hasAdminAccess } from '../../permissions/guard.js';
import { PermissionLevel } from '../../permissions/levels.js';
import type {
  CommandModule,
  ButtonHandler,
  ModalHandler,
} from '../../types/index.js';
import {
  giveawayService,
  parseGiveawayDuration,
  parseEmbedColor,
  isValidHttpUrl,
  parseRoleIdsInput,
  parseBonusRolesInput,
  getRequiredRoleIds,
  getExcludedRoleIds,
  getBonusRoleRules,
  calculateWinChancePercent,
  formatWinChance,
} from '../../services/giveaway.js';
import { prisma } from '../../db/prisma.js';
import { EMBED_LIMITS } from '../../config/constants.js';
import { infoEmbed, successEmbed, errorEmbed, truncateField } from '../../utils/embeds.js';

const PRIZE_MAX_LENGTH = 200;
const TITLE_MAX_LENGTH = 100;
const DESCRIPTION_MAX_LENGTH = 1500;
const FOOTER_MAX_LENGTH = 150;

function giveawayScope(interaction: BaseInteraction) {
  return hasAdminAccess(interaction) ? {} : { hostId: interaction.user.id };
}

async function getManagedGiveaway(
  interaction: BaseInteraction,
  giveawayId: string
) {
  if (!interaction.guildId) return null;
  return giveawayService.getGiveawayWithStats(giveawayId, {
    guildId: interaction.guildId,
    ...giveawayScope(interaction),
  });
}

export const giveawayCommand: CommandModule = {
  data: new SlashCommandBuilder()
    .setName('giveaway')
    .setDescription('Create, customize, and manage server giveaways')
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('Start a new giveaway with customizable embed & entry rules')
        .addStringOption((opt) =>
          opt.setName('prize').setDescription('What is being given away (e.g. 5,000 Gold or VIP Rank)').setRequired(true).setMaxLength(PRIZE_MAX_LENGTH)
        )
        .addStringOption((opt) =>
          opt.setName('duration').setDescription('Duration (e.g. 30m, 2h, 1d, 1d 12h)').setRequired(true)
        )
        .addIntegerOption((opt) =>
          opt.setName('winners').setDescription('Number of winners (1-25, default 1)').setMinValue(1).setMaxValue(25)
        )
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Channel to post the giveaway in (defaults to current channel)')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        )
        .addStringOption((opt) =>
          opt.setName('description').setDescription('Custom embed description / details').setMaxLength(DESCRIPTION_MAX_LENGTH)
        )
        .addStringOption((opt) =>
          opt.setName('title').setDescription('Custom embed title (default: 🎉 GIVEAWAY)').setMaxLength(TITLE_MAX_LENGTH)
        )
        .addStringOption((opt) =>
          opt.setName('color').setDescription('Embed color: hex (#FF5733) or preset (gold, purple, green, red, cyan)')
        )
        .addStringOption((opt) =>
          opt.setName('image').setDescription('Banner image URL (https://...)')
        )
        .addStringOption((opt) =>
          opt.setName('thumbnail').setDescription('Thumbnail image URL (https://...)')
        )
        .addStringOption((opt) =>
          opt.setName('footer').setDescription('Custom embed footer text').setMaxLength(FOOTER_MAX_LENGTH)
        )
        .addStringOption((opt) =>
          opt.setName('button_label').setDescription('Custom enter button label (default: Enter Giveaway)')
        )
        .addStringOption((opt) =>
          opt.setName('button_emoji').setDescription('Custom enter button emoji (default: 🎉)')
        )
        .addRoleOption((opt) =>
          opt.setName('required_role').setDescription('Role required to enter the giveaway')
        )
        .addStringOption((opt) =>
          opt.setName('required_roles').setDescription('Multiple required roles (@Role1 @Role2 or IDs)')
        )
        .addRoleOption((opt) =>
          opt.setName('excluded_role').setDescription('Role excluded from entering the giveaway')
        )
        .addStringOption((opt) =>
          opt.setName('excluded_roles').setDescription('Multiple excluded roles (@Role1 @Role2 or IDs)')
        )
        .addRoleOption((opt) =>
          opt.setName('bonus_role').setDescription('Role that grants extra giveaway entries')
        )
        .addIntegerOption((opt) =>
          opt.setName('bonus_entries').setDescription('Extra entries for bonus_role (1-20, default 1)').setMinValue(1).setMaxValue(20)
        )
        .addStringOption((opt) =>
          opt.setName('bonus_roles').setDescription('Multiple bonus roles (e.g. @VIP:2 @MVP:5 or @VIP @MVP)')
        )
        .addIntegerOption((opt) =>
          opt.setName('min_account_age').setDescription('Minimum Discord account age in days').setMinValue(1).setMaxValue(3650)
        )
        .addRoleOption((opt) =>
          opt.setName('ping_role').setDescription('Role to ping when the giveaway starts')
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('edit')
        .setDescription('Edit an active giveaway and live-update its embed')
        .addStringOption((opt) =>
          opt.setName('giveaway_id').setDescription('The giveaway ID (shown in footer)').setRequired(true).setAutocomplete(true)
        )
        .addStringOption((opt) =>
          opt.setName('prize').setDescription('New prize text').setMaxLength(PRIZE_MAX_LENGTH)
        )
        .addStringOption((opt) =>
          opt.setName('description').setDescription('New embed description (use "none" to clear)').setMaxLength(DESCRIPTION_MAX_LENGTH)
        )
        .addStringOption((opt) =>
          opt.setName('title').setDescription('New embed title (use "none" to reset)').setMaxLength(TITLE_MAX_LENGTH)
        )
        .addStringOption((opt) =>
          opt.setName('color').setDescription('New color: hex (#FF5733) or preset (gold, purple, green, red, cyan)')
        )
        .addStringOption((opt) =>
          opt.setName('image').setDescription('New banner image URL (use "none" to clear)')
        )
        .addStringOption((opt) =>
          opt.setName('thumbnail').setDescription('New thumbnail URL (use "none" to clear)')
        )
        .addStringOption((opt) =>
          opt.setName('footer').setDescription('New footer text (use "none" to reset)').setMaxLength(FOOTER_MAX_LENGTH)
        )
        .addStringOption((opt) =>
          opt.setName('button_label').setDescription('New button label')
        )
        .addStringOption((opt) =>
          opt.setName('button_emoji').setDescription('New button emoji')
        )
        .addIntegerOption((opt) =>
          opt.setName('winners').setDescription('New winner count (1-25)').setMinValue(1).setMaxValue(25)
        )
        .addStringOption((opt) =>
          opt.setName('add_time').setDescription('Extend duration (e.g. 30m, 2h, 1d)')
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('customize')
        .setDescription('Open a modal to customize a giveaway embed visually')
        .addStringOption((opt) =>
          opt.setName('giveaway_id').setDescription('The giveaway ID (shown in footer)').setRequired(true).setAutocomplete(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('end')
        .setDescription('End a giveaway immediately and pick winners')
        .addStringOption((opt) =>
          opt.setName('giveaway_id').setDescription('The giveaway ID').setRequired(true).setAutocomplete(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('reroll')
        .setDescription('Reroll winner(s) for an ended giveaway')
        .addStringOption((opt) =>
          opt.setName('giveaway_id').setDescription('The giveaway ID').setRequired(true).setAutocomplete(true)
        )
        .addIntegerOption((opt) =>
          opt.setName('winners').setDescription('How many new winners to pick').setMinValue(1).setMaxValue(25)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('cancel')
        .setDescription('Cancel an active giveaway without picking winners')
        .addStringOption((opt) =>
          opt.setName('giveaway_id').setDescription('The giveaway ID').setRequired(true).setAutocomplete(true)
        )
    )
    .addSubcommand((sub) =>
      sub.setName('list').setDescription('List active and recent giveaways in this server')
    )
    .addSubcommand((sub) =>
      sub
        .setName('info')
        .setDescription('Inspect details and customization settings of a giveaway')
        .addStringOption((opt) =>
          opt.setName('giveaway_id').setDescription('The giveaway ID').setRequired(true).setAutocomplete(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('require-role')
        .setDescription('Add, remove, or clear required roles on a giveaway')
        .addStringOption((opt) =>
          opt
            .setName('action')
            .setDescription('Action to perform')
            .setRequired(true)
            .addChoices(
              { name: 'Add role', value: 'add' },
              { name: 'Remove role', value: 'remove' },
              { name: 'Clear all', value: 'clear' }
            )
        )
        .addStringOption((opt) =>
          opt.setName('giveaway_id').setDescription('The giveaway ID').setRequired(true).setAutocomplete(true)
        )
        .addRoleOption((opt) =>
          opt.setName('role').setDescription('Role to require or unrequire')
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('exclude-role')
        .setDescription('Add, remove, or clear excluded roles on a giveaway')
        .addStringOption((opt) =>
          opt
            .setName('action')
            .setDescription('Action to perform')
            .setRequired(true)
            .addChoices(
              { name: 'Add role', value: 'add' },
              { name: 'Remove role', value: 'remove' },
              { name: 'Clear all', value: 'clear' }
            )
        )
        .addStringOption((opt) =>
          opt.setName('giveaway_id').setDescription('The giveaway ID').setRequired(true).setAutocomplete(true)
        )
        .addRoleOption((opt) =>
          opt.setName('role').setDescription('Role to exclude or unexclude')
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('bonus-role')
        .setDescription('Add, remove, or clear bonus entry roles on a giveaway')
        .addStringOption((opt) =>
          opt
            .setName('action')
            .setDescription('Action to perform')
            .setRequired(true)
            .addChoices(
              { name: 'Add / update role', value: 'add' },
              { name: 'Remove role', value: 'remove' },
              { name: 'Clear all', value: 'clear' }
            )
        )
        .addStringOption((opt) =>
          opt.setName('giveaway_id').setDescription('The giveaway ID').setRequired(true).setAutocomplete(true)
        )
        .addRoleOption((opt) =>
          opt.setName('role').setDescription('Role to grant bonus entries')
        )
        .addIntegerOption((opt) =>
          opt.setName('entries').setDescription('Extra entries to grant (1-20, default 1)').setMinValue(1).setMaxValue(20)
        )
    ),
  permission: PermissionLevel.GIVEAWAY_HOST,
  autocomplete: async (interaction: AutocompleteInteraction) => {
    if (!interaction.guildId || !(await checkPermission(interaction, PermissionLevel.GIVEAWAY_HOST)).allowed) {
      await interaction.respond([]);
      return;
    }
    const focused = interaction.options.getFocused();
    const choices = await giveawayService.autocompleteGiveaways(interaction.guildId, focused, giveawayScope(interaction).hostId);
    await interaction.respond(choices);
  },
  execute: async (interaction: ChatInputCommandInteraction) => {
    if (!interaction.guildId) {
      await interaction.reply({
        embeds: [errorEmbed('Guild Only', 'Giveaways can only be managed inside a Discord server.')],
        ephemeral: true,
      });
      return;
    }

    const sub = interaction.options.getSubcommand();

    // Modal must be shown BEFORE deferReply
    if (sub === 'customize') {
      const giveawayId = interaction.options.getString('giveaway_id', true).trim();
      const giveaway = await getManagedGiveaway(interaction, giveawayId);
      if (!giveaway) {
        await interaction.reply({
          embeds: [errorEmbed('Not Found', `No giveaway found with ID \`${giveawayId}\` in this server.`)],
          ephemeral: true,
        });
        return;
      }

      const hexStr = giveaway.embedColor !== null ? `#${giveaway.embedColor.toString(16).padStart(6, '0')}` : '';

      const modal = new ModalBuilder()
        .setCustomId(`giveaway_customize_modal:${giveaway.id}`)
        .setTitle('Customize Giveaway Embed');

      const titleInput = new TextInputBuilder()
        .setCustomId('title')
        .setLabel('Embed Title')
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setMaxLength(Math.max(TITLE_MAX_LENGTH, Math.min(giveaway.title?.length ?? 0, 4000)))
        .setValue(giveaway.title?.slice(0, 4000) || '');

      const prizeInput = new TextInputBuilder()
        .setCustomId('prize')
        .setLabel('Prize')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(Math.max(PRIZE_MAX_LENGTH, Math.min(giveaway.prize.length, 4000)))
        .setValue(giveaway.prize.slice(0, 4000));

      const descInput = new TextInputBuilder()
        .setCustomId('description')
        .setLabel('Description')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(false)
        .setMaxLength(Math.max(DESCRIPTION_MAX_LENGTH, Math.min(giveaway.description?.length ?? 0, 4000)))
        .setValue(giveaway.description?.slice(0, 4000) || '');

      const colorInput = new TextInputBuilder()
        .setCustomId('color')
        .setLabel('Color (Hex #FF5733 or gold/purple/green/red)')
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setMaxLength(20)
        .setValue(hexStr);

      const footerInput = new TextInputBuilder()
        .setCustomId('footer')
        .setLabel('Footer Text')
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setMaxLength(Math.max(FOOTER_MAX_LENGTH, Math.min(giveaway.footerText?.length ?? 0, 4000)))
        .setValue(giveaway.footerText?.slice(0, 4000) || '');

      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(titleInput),
        new ActionRowBuilder<TextInputBuilder>().addComponents(prizeInput),
        new ActionRowBuilder<TextInputBuilder>().addComponents(descInput),
        new ActionRowBuilder<TextInputBuilder>().addComponents(colorInput),
        new ActionRowBuilder<TextInputBuilder>().addComponents(footerInput)
      );

      await interaction.showModal(modal);
      return;
    }

    await interaction.deferReply({ ephemeral: true });

    if (sub === 'create') {
      const prize = interaction.options.getString('prize', true).trim();
      if (!prize) {
        await interaction.editReply({ embeds: [errorEmbed('Invalid Prize', 'Enter a prize name.')] });
        return;
      }
      const durationRaw = interaction.options.getString('duration', true);
      const durationMs = parseGiveawayDuration(durationRaw);

      if (!durationMs) {
        await interaction.editReply({
          embeds: [
            errorEmbed(
              'Invalid Duration',
              `Could not parse duration \`${durationRaw}\`.\nUse formats like \`30s\`, \`10m\`, \`2h\`, \`3d\`, or \`1d 12h\` (between 10 seconds and 30 days).`
            ),
          ],
        });
        return;
      }

      const colorRaw = interaction.options.getString('color');
      const embedColor = parseEmbedColor(colorRaw);
      if (colorRaw && embedColor === null) {
        await interaction.editReply({
          embeds: [
            errorEmbed(
              'Invalid Color',
              `Could not parse color \`${colorRaw}\`. Use a 6-digit hex like \`#FF5733\` or a preset (\`gold\`, \`purple\`, \`green\`, \`red\`, \`cyan\`, \`pink\`, \`orange\`).`
            ),
          ],
        });
        return;
      }

      const imageUrl = interaction.options.getString('image');
      if (imageUrl && !isValidHttpUrl(imageUrl)) {
        await interaction.editReply({
          embeds: [errorEmbed('Invalid Image URL', 'Banner image must be a valid `http://` or `https://` URL.')],
        });
        return;
      }

      const thumbnailUrl = interaction.options.getString('thumbnail');
      if (thumbnailUrl && !isValidHttpUrl(thumbnailUrl)) {
        await interaction.editReply({
          embeds: [errorEmbed('Invalid Thumbnail URL', 'Thumbnail must be a valid `http://` or `https://` URL.')],
        });
        return;
      }

      const targetChannel = (interaction.options.getChannel('channel') || interaction.channel) as TextBasedChannel | null;
      if (!targetChannel || !('send' in targetChannel)) {
        await interaction.editReply({
          embeds: [errorEmbed('Invalid Channel', 'Unable to send messages in the selected channel.')],
        });
        return;
      }

      const pingRole = interaction.options.getRole('ping_role');
      if (!hasAdminAccess(interaction)) {
        const channel = interaction.guild?.channels.resolve(targetChannel.id);
        const permissions = channel?.permissionsFor(interaction.user.id);
        const sendPermission = channel?.isThread()
          ? PermissionFlagsBits.SendMessagesInThreads
          : PermissionFlagsBits.SendMessages;
        if (!permissions?.has([PermissionFlagsBits.ViewChannel, sendPermission])) {
          await interaction.editReply({
            embeds: [errorEmbed('Channel Unavailable', 'Choose a channel where you can view and send messages.')],
          });
          return;
        }
        if (pingRole && (!pingRole.mentionable || pingRole.id === interaction.guildId) &&
            !permissions.has(PermissionFlagsBits.MentionEveryone)) {
          await interaction.editReply({
            embeds: [errorEmbed('Role Unavailable', 'Choose a role you can mention in that channel or omit the role.')],
          });
          return;
        }
      }

      const requiredSingle = interaction.options.getRole('required_role')?.id;
      const requiredMulti = parseRoleIdsInput(interaction.options.getString('required_roles'));
      const requiredRoleIds = Array.from(
        new Set([...(requiredSingle ? [requiredSingle] : []), ...requiredMulti])
      );

      const excludedSingle = interaction.options.getRole('excluded_role')?.id;
      const excludedMulti = parseRoleIdsInput(interaction.options.getString('excluded_roles'));
      const excludedRoleIds = Array.from(
        new Set([...(excludedSingle ? [excludedSingle] : []), ...excludedMulti])
      );

      const defaultBonusEntries = interaction.options.getInteger('bonus_entries') ?? 1;
      const bonusRoles = parseBonusRolesInput(
        interaction.options.getString('bonus_roles'),
        defaultBonusEntries
      );

      const giveaway = await giveawayService.createGiveaway(
        {
          guildId: interaction.guildId,
          channelId: targetChannel.id,
          hostId: interaction.user.id,
          prize,
          durationMs,
          winnerCount: interaction.options.getInteger('winners') ?? 1,
          description: interaction.options.getString('description'),
          title: interaction.options.getString('title'),
          embedColor,
          imageUrl,
          thumbnailUrl,
          footerText: interaction.options.getString('footer'),
          buttonLabel: interaction.options.getString('button_label'),
          buttonEmoji: interaction.options.getString('button_emoji'),
          requiredRoleId: requiredRoleIds[0] ?? null,
          requiredRoleIds,
          excludedRoleIds,
          bonusRoleId: interaction.options.getRole('bonus_role')?.id ?? null,
          bonusEntries: defaultBonusEntries,
          bonusRoles,
          minAccountAgeDays: interaction.options.getInteger('min_account_age'),
          pingRoleId: pingRole?.id ?? null,
        },
        targetChannel
      );

      const endsUnix = Math.floor(giveaway.endsAt.getTime() / 1000);
      await interaction.editReply({
        embeds: [
          successEmbed(
            'Giveaway Started!',
            `**Prize**: ${giveaway.prize}\n` +
              `**Channel**: <#${giveaway.channelId}>\n` +
              `**Winners**: ${giveaway.winnerCount}\n` +
              `**Ends**: <t:${endsUnix}:R>\n` +
              `**ID**: \`${giveaway.id}\`\n\n` +
              `*Tip: Use \`/giveaway customize giveaway_id:${giveaway.id}\` or \`/giveaway edit\` anytime to tweak the embed.*`
          ),
        ],
      });
    } else if (sub === 'edit') {
      const giveawayId = interaction.options.getString('giveaway_id', true).trim();
      const existing = await getManagedGiveaway(interaction, giveawayId);
      if (!existing) {
        await interaction.editReply({
          embeds: [errorEmbed('Not Found', `No giveaway found with ID \`${giveawayId}\` in this server.`)],
        });
        return;
      }

      const colorRaw = interaction.options.getString('color');
      let embedColor: number | null | undefined = undefined;
      if (colorRaw !== null) {
        if (colorRaw.toLowerCase() === 'none' || colorRaw.toLowerCase() === 'reset') {
          embedColor = null;
        } else {
          embedColor = parseEmbedColor(colorRaw);
          if (embedColor === null) {
            await interaction.editReply({
              embeds: [errorEmbed('Invalid Color', `Could not parse color \`${colorRaw}\`.`)],
            });
            return;
          }
        }
      }

      const imageRaw = interaction.options.getString('image');
      let imageUrl: string | null | undefined = undefined;
      if (imageRaw !== null) {
        if (imageRaw.toLowerCase() === 'none') {
          imageUrl = null;
        } else if (!isValidHttpUrl(imageRaw)) {
          await interaction.editReply({
            embeds: [errorEmbed('Invalid Image URL', 'Banner image must be a valid `http://` or `https://` URL.')],
          });
          return;
        } else {
          imageUrl = imageRaw;
        }
      }

      const thumbRaw = interaction.options.getString('thumbnail');
      let thumbnailUrl: string | null | undefined = undefined;
      if (thumbRaw !== null) {
        if (thumbRaw.toLowerCase() === 'none') {
          thumbnailUrl = null;
        } else if (!isValidHttpUrl(thumbRaw)) {
          await interaction.editReply({
            embeds: [errorEmbed('Invalid Thumbnail URL', 'Thumbnail must be a valid `http://` or `https://` URL.')],
          });
          return;
        } else {
          thumbnailUrl = thumbRaw;
        }
      }

      const addTimeRaw = interaction.options.getString('add_time');
      let addDurationMs: number | undefined = undefined;
      if (addTimeRaw) {
        const parsed = parseGiveawayDuration(addTimeRaw);
        if (!parsed) {
          await interaction.editReply({
            embeds: [errorEmbed('Invalid Duration', `Could not parse \`${addTimeRaw}\`.`)],
          });
          return;
        }
        addDurationMs = parsed;
      }

      const rawDesc = interaction.options.getString('description');
      const rawTitle = interaction.options.getString('title');
      const rawFooter = interaction.options.getString('footer');
      const prize = interaction.options.getString('prize')?.trim();
      if (prize === '') {
        await interaction.editReply({ embeds: [errorEmbed('Invalid Prize', 'Enter a prize name.')] });
        return;
      }

      const updated = await giveawayService.editGiveaway(giveawayId, {
        prize,
        description: rawDesc !== null ? (rawDesc.toLowerCase() === 'none' ? null : rawDesc) : undefined,
        title: rawTitle !== null ? (rawTitle.toLowerCase() === 'none' ? null : rawTitle) : undefined,
        footerText: rawFooter !== null ? (rawFooter.toLowerCase() === 'none' ? null : rawFooter) : undefined,
        embedColor,
        imageUrl,
        thumbnailUrl,
        buttonLabel: interaction.options.getString('button_label') ?? undefined,
        buttonEmoji: interaction.options.getString('button_emoji') ?? undefined,
        winnerCount: interaction.options.getInteger('winners') ?? undefined,
        addDurationMs,
      }, true);
      if (!updated) {
        await interaction.editReply({
          embeds: [errorEmbed('Edit Failed', 'You can only edit an active giveaway.')],
        });
        return;
      }

      await interaction.editReply({
        embeds: [
          successEmbed('Giveaway Updated', `Successfully updated giveaway \`${giveawayId}\` and refreshed its embed.`),
        ],
      });
    } else if (sub === 'end') {
      const giveawayId = interaction.options.getString('giveaway_id', true).trim();
      const existing = await getManagedGiveaway(interaction, giveawayId);
      if (!existing) {
        await interaction.editReply({
          embeds: [errorEmbed('Not Found', `No giveaway found with ID \`${giveawayId}\` in this server.`)],
        });
        return;
      }

      const { ok, winners, error } = await giveawayService.endGiveaway(giveawayId);
      if (!ok) {
        await interaction.editReply({
          embeds: [errorEmbed('End Failed', error || 'Could not end giveaway.')],
        });
        return;
      }
      await interaction.editReply({
        embeds: [
          successEmbed(
            'Giveaway Ended',
            winners.length > 0
              ? `Giveaway \`${giveawayId}\` ended! Winners: ${winners.map((id) => `<@${id}>`).join(', ')}`
              : `Giveaway \`${giveawayId}\` ended with no valid entries.`
          ),
        ],
      });
    } else if (sub === 'reroll') {
      const giveawayId = interaction.options.getString('giveaway_id', true).trim();
      const existing = await getManagedGiveaway(interaction, giveawayId);
      if (!existing) {
        await interaction.editReply({
          embeds: [errorEmbed('Not Found', `No giveaway found with ID \`${giveawayId}\` in this server.`)],
        });
        return;
      }

      const count = interaction.options.getInteger('winners') ?? undefined;
      const res = await giveawayService.rerollGiveaway(giveawayId, count);

      if (!res.ok) {
        await interaction.editReply({
          embeds: [errorEmbed('Reroll Failed', res.error || 'Could not reroll giveaway.')],
        });
        return;
      }

      await interaction.editReply({
        embeds: [
          successEmbed(
            'Giveaway Rerolled',
            `New ${res.winners.length === 1 ? 'winner' : 'winners'}: ${res.winners.map((id) => `<@${id}>`).join(', ')}`
          ),
        ],
      });
    } else if (sub === 'cancel') {
      const giveawayId = interaction.options.getString('giveaway_id', true).trim();
      const existing = await getManagedGiveaway(interaction, giveawayId);
      if (!existing) {
        await interaction.editReply({
          embeds: [errorEmbed('Not Found', `No giveaway found with ID \`${giveawayId}\` in this server.`)],
        });
        return;
      }

      const cancelled = await giveawayService.cancelGiveaway(giveawayId);
      if (!cancelled) {
        await interaction.editReply({
          embeds: [errorEmbed('Cancel Failed', 'You can only cancel an active giveaway.')],
        });
        return;
      }
      await interaction.editReply({
        embeds: [successEmbed('Giveaway Cancelled', `Giveaway \`${giveawayId}\` has been cancelled.`)],
      });
    } else if (sub === 'list') {
      const giveaways = await prisma.giveaway.findMany({
        where: { guildId: interaction.guildId, ...giveawayScope(interaction) },
        orderBy: { createdAt: 'desc' },
        take: 10,
        include: { _count: { select: { entries: true } } },
      });

      if (giveaways.length === 0) {
        await interaction.editReply({
          embeds: [infoEmbed('Server Giveaways', 'No giveaways have been created in this server yet.')],
        });
        return;
      }

      const embed = infoEmbed('Server Giveaways', `Showing the ${giveaways.length} most recent giveaways:`);
      for (const g of giveaways) {
        const badge = g.status === 'ACTIVE' ? '🟢 Active' : g.status === 'ENDED' ? '🏁 Ended' : '🚫 Cancelled';
        const ts = Math.floor((g.endedAt ?? g.endsAt).getTime() / 1000);
        embed.addFields({
          name: truncateField(`${g.prize} (${badge})`, EMBED_LIMITS.FIELD_NAME),
          value: `**ID**: \`${g.id}\` • **Entries**: ${g._count.entries} • **Channel**: <#${g.channelId}> • <t:${ts}:R>`,
          inline: false,
        });
      }

      await interaction.editReply({ embeds: [embed] });
    } else if (sub === 'info') {
      const giveawayId = interaction.options.getString('giveaway_id', true).trim();
      const g = await getManagedGiveaway(interaction, giveawayId);
      if (!g) {
        await interaction.editReply({
          embeds: [errorEmbed('Not Found', `No giveaway found with ID \`${giveawayId}\` in this server.`)],
        });
        return;
      }

      const hexStr = g.embedColor !== null ? `#${g.embedColor.toString(16).padStart(6, '0')}` : 'Default';
      const ts = Math.floor((g.endedAt ?? g.endsAt).getTime() / 1000);
      const requiredRoles = getRequiredRoleIds(g);
      const excludedRoles = getExcludedRoleIds(g);
      const bonusRules = getBonusRoleRules(g);
      const embed = infoEmbed(
        `Giveaway Info: ${g.prize}`,
        `**ID**: \`${g.id}\`\n` +
          `**Status**: \`${g.status}\`\n` +
          `**Host**: <@${g.hostId}>\n` +
          `**Channel**: <#${g.channelId}>\n` +
          `**Winners**: ${g.winnerCount}\n` +
          `**Entries**: ${g.entriesCount}\n` +
          `**Ends / Ended**: <t:${ts}:R> (<t:${ts}:f>)\n\n` +
          `**Customization**\n` +
          `• Title: \`${g.title || g.prize}\`\n` +
          `• Color: \`${hexStr}\`\n` +
          `• Button: ${g.buttonEmoji} \`${g.buttonLabel}\`\n` +
          `• Required Roles: ${requiredRoles.length > 0 ? requiredRoles.map((id) => `<@&${id}>`).join(', ') : 'None'}\n` +
          `• Excluded Roles: ${excludedRoles.length > 0 ? excludedRoles.map((id) => `<@&${id}>`).join(', ') : 'None'}\n` +
          `• Bonus Roles: ${bonusRules.length > 0 ? bonusRules.map((r) => `<@&${r.roleId}> (+${r.entries})`).join(', ') : 'None'}\n` +
          `• Min Account Age: ${g.minAccountAgeDays ? `${g.minAccountAgeDays} days` : 'None'}`
      );

      await interaction.editReply({ embeds: [embed] });
    } else if (sub === 'require-role') {
      const action = interaction.options.getString('action', true) as 'add' | 'remove' | 'clear';
      const giveawayId = interaction.options.getString('giveaway_id', true).trim();
      const role = interaction.options.getRole('role');

      const existing = await getManagedGiveaway(interaction, giveawayId);
      if (!existing) {
        await interaction.editReply({
          embeds: [errorEmbed('Not Found', `No giveaway found with ID \`${giveawayId}\` in this server.`)],
        });
        return;
      }

      if (action !== 'clear' && !role) {
        await interaction.editReply({
          embeds: [errorEmbed('Role Required', 'Please specify a `role` to add or remove.')],
        });
        return;
      }

      const updated = await giveawayService.updateRequiredRoles(giveawayId, action, role?.id);
      const list = updated ? getRequiredRoleIds(updated) : [];
      await interaction.editReply({
        embeds: [
          successEmbed(
            'Required Roles Updated',
            list.length > 0
              ? `Current required roles: ${list.map((id) => `<@&${id}>`).join(', ')}`
              : 'All required roles have been cleared.'
          ),
        ],
      });
    } else if (sub === 'exclude-role') {
      const action = interaction.options.getString('action', true) as 'add' | 'remove' | 'clear';
      const giveawayId = interaction.options.getString('giveaway_id', true).trim();
      const role = interaction.options.getRole('role');

      const existing = await getManagedGiveaway(interaction, giveawayId);
      if (!existing) {
        await interaction.editReply({
          embeds: [errorEmbed('Not Found', `No giveaway found with ID \`${giveawayId}\` in this server.`)],
        });
        return;
      }

      if (action !== 'clear' && !role) {
        await interaction.editReply({
          embeds: [errorEmbed('Role Required', 'Please specify a `role` to add or remove.')],
        });
        return;
      }

      const updated = await giveawayService.updateExcludedRoles(giveawayId, action, role?.id);
      const list = updated ? getExcludedRoleIds(updated) : [];
      await interaction.editReply({
        embeds: [
          successEmbed(
            'Excluded Roles Updated',
            list.length > 0
              ? `Current excluded roles: ${list.map((id) => `<@&${id}>`).join(', ')}`
              : 'All excluded roles have been cleared.'
          ),
        ],
      });
    } else if (sub === 'bonus-role') {
      const action = interaction.options.getString('action', true) as 'add' | 'remove' | 'clear';
      const giveawayId = interaction.options.getString('giveaway_id', true).trim();
      const role = interaction.options.getRole('role');
      const entries = interaction.options.getInteger('entries') ?? 1;

      const existing = await getManagedGiveaway(interaction, giveawayId);
      if (!existing) {
        await interaction.editReply({
          embeds: [errorEmbed('Not Found', `No giveaway found with ID \`${giveawayId}\` in this server.`)],
        });
        return;
      }

      if (action !== 'clear' && !role) {
        await interaction.editReply({
          embeds: [errorEmbed('Role Required', 'Please specify a `role` to add or remove.')],
        });
        return;
      }

      const updated = await giveawayService.updateBonusRoles(giveawayId, action, role?.id, entries);
      const rules = updated ? getBonusRoleRules(updated) : [];
      await interaction.editReply({
        embeds: [
          successEmbed(
            'Bonus Roles Updated',
            rules.length > 0
              ? `Current bonus roles: ${rules.map((r) => `<@&${r.roleId}> (+${r.entries})`).join(', ')}`
              : 'All bonus roles have been cleared.'
          ),
        ],
      });
    }
  },
};

export const giveawayEnterButton: ButtonHandler = {
  customId: 'giveaway_enter:',
  permission: PermissionLevel.PUBLIC,
  execute: async (interaction: ButtonInteraction) => {
    const giveawayId = interaction.customId.slice('giveaway_enter:'.length);
    await interaction.deferReply({ ephemeral: true });

    const memberRoles = interaction.member?.roles;
    const memberRoleIds = Array.isArray(memberRoles)
      ? new Set([interaction.guildId!, ...memberRoles])
      : memberRoles ? new Set(memberRoles.cache.keys()) : null;
    const res = await giveawayService.toggleEntry(
      giveawayId,
      interaction.user.id,
      memberRoleIds,
      interaction.user.createdAt
    );

    if (!res.ok) {
      await interaction.editReply({
        embeds: [errorEmbed('Cannot Enter Giveaway', res.error || 'Unable to enter this giveaway.')],
      });
      return;
    }

    if (res.action === 'entered') {
      await interaction.editReply({
        embeds: [
          successEmbed(
            'Entry Confirmed!',
            `You have entered the giveaway.\nTotal participants: **${res.entriesCount}**.\n\n*Click the button again if you want to leave.*`
          ),
        ],
      });
    } else {
      await interaction.editReply({
        embeds: [
          infoEmbed(
            'Entry Removed',
            `You have left the giveaway.\nTotal participants: **${res.entriesCount}**.`
          ),
        ],
      });
    }
  },
};

async function buildParticipantsPayload(giveawayId: string, userId: string, requestedPage: number) {
  const g = await giveawayService.getGiveawayWithStats(giveawayId);
  if (!g) {
    return null;
  }

  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(g.entriesCount / pageSize));
  const page = Math.max(1, Math.min(totalPages, requestedPage));

  const [myEntry, pageEntries] = await Promise.all([
    prisma.giveawayEntry.findUnique({
      where: { giveawayId_userId: { giveawayId, userId } },
    }),
    prisma.giveawayEntry.findMany({
      where: { giveawayId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);

  const winChance = myEntry
    ? calculateWinChancePercent(myEntry.weight, g.totalTickets, g.winnerCount, g.entriesCount)
    : 0;
  const chanceStr = formatWinChance(winChance);

  const listText =
    pageEntries.length > 0
      ? pageEntries.map((e, i) => `**${(page - 1) * pageSize + i + 1}.** <@${e.userId}>`).join('\n')
      : '*No participants yet. Be the first to enter!*';

  const embed = infoEmbed(
    `Participants: ${g.prize}`,
    `**Giveaway ID:** \`${g.id}\`\n` +
      `**Total Entrants:** ${g.entriesCount}\n` +
      `**Your Status:** ${myEntry ? '✅ Entered' : '❌ Not entered'}\n` +
      (g.status === 'ACTIVE' && g.endsAt.getTime() > Date.now() ? `**Estimated Win Chance:** **${chanceStr}**\n` : '') +
      '\n' +
      `**Entrants (Page ${page}/${totalPages}):**\n${listText}`
  );
  embed.setFooter({ text: `Page ${page} of ${totalPages} • ID: ${g.id}` });

  const components: ActionRowBuilder<ButtonBuilder>[] = [];
  if (totalPages > 1) {
    const prevPage = Math.max(1, page - 1);
    const nextPage = Math.min(totalPages, page + 1);
    components.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`giveaway_participants_page:${g.id}:${prevPage}`)
          .setLabel('◀️ Previous')
          .setStyle(ButtonStyle.Primary)
          .setDisabled(page <= 1),
        new ButtonBuilder()
          .setCustomId(`giveaway_participants_noop:${g.id}`)
          .setLabel(`${page} / ${totalPages}`)
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(true),
        new ButtonBuilder()
          .setCustomId(`giveaway_participants_page:${g.id}:${nextPage}`)
          .setLabel('Next ▶️')
          .setStyle(ButtonStyle.Primary)
          .setDisabled(page >= totalPages)
      )
    );
  }

  return { embeds: [embed], components };
}

export const giveawayParticipantsButton: ButtonHandler = {
  customId: 'giveaway_participants:',
  permission: PermissionLevel.PUBLIC,
  execute: async (interaction: ButtonInteraction) => {
    const giveawayId = interaction.customId.slice('giveaway_participants:'.length);
    await interaction.deferReply({ ephemeral: true });

    const payload = await buildParticipantsPayload(giveawayId, interaction.user.id, 1);
    if (!payload) {
      await interaction.editReply({
        embeds: [errorEmbed('Not Found', 'This giveaway no longer exists.')],
      });
      return;
    }

    await interaction.editReply(payload);
  },
};

export const giveawayParticipantsPageButton: ButtonHandler = {
  customId: 'giveaway_participants_page:',
  permission: PermissionLevel.PUBLIC,
  execute: async (interaction: ButtonInteraction) => {
    const rest = interaction.customId.slice('giveaway_participants_page:'.length);
    const [giveawayId, pageStr] = rest.split(':');
    const page = parseInt(pageStr || '1', 10) || 1;

    if (!giveawayId) {
      await interaction.reply({
        embeds: [errorEmbed('Invalid Page', 'Could not determine giveaway ID.')],
        ephemeral: true,
      });
      return;
    }

    await interaction.deferUpdate();
    const payload = await buildParticipantsPayload(giveawayId, interaction.user.id, page);
    if (!payload) {
      await interaction.editReply({
        embeds: [errorEmbed('Not Found', 'This giveaway no longer exists.')],
        components: [],
      });
      return;
    }

    await interaction.editReply(payload);
  },
};

export const giveawayRerollButton: ButtonHandler = {
  customId: 'giveaway_reroll:',
  permission: PermissionLevel.GIVEAWAY_HOST,
  execute: async (interaction: ButtonInteraction) => {
    const giveawayId = interaction.customId.slice('giveaway_reroll:'.length);
    await interaction.deferReply({ ephemeral: true });

    const existing = await getManagedGiveaway(interaction, giveawayId);
    if (!existing) {
      await interaction.editReply({
        embeds: [errorEmbed('Not Found', `Giveaway \`${giveawayId}\` could not be found in this server.`)],
      });
      return;
    }

    const res = await giveawayService.rerollGiveaway(giveawayId);
    if (!res.ok) {
      await interaction.editReply({
        embeds: [errorEmbed('Reroll Failed', res.error || 'Could not reroll giveaway.')],
      });
      return;
    }

    await interaction.editReply({
      embeds: [
        successEmbed(
          'Giveaway Rerolled',
          `New ${res.winners.length === 1 ? 'winner' : 'winners'}: ${res.winners.map((id) => `<@${id}>`).join(', ')}`
        ),
      ],
    });
  },
};

export const giveawayCustomizeModal: ModalHandler = {
  customId: 'giveaway_customize_modal:',
  permission: PermissionLevel.GIVEAWAY_HOST,
  execute: async (interaction: ModalSubmitInteraction) => {
    const giveawayId = interaction.customId.slice('giveaway_customize_modal:'.length);
    await interaction.deferReply({ ephemeral: true });

    const existing = await getManagedGiveaway(interaction, giveawayId);
    if (!existing) {
      await interaction.editReply({
        embeds: [errorEmbed('Not Found', `Giveaway \`${giveawayId}\` could not be found in this server.`)],
      });
      return;
    }

    const titleRaw = interaction.fields.getTextInputValue('title').trim();
    const prize = interaction.fields.getTextInputValue('prize').trim();
    const descRaw = interaction.fields.getTextInputValue('description').trim();
    const colorRaw = interaction.fields.getTextInputValue('color').trim();
    const footerRaw = interaction.fields.getTextInputValue('footer').trim();
    if (!prize) {
      await interaction.editReply({ embeds: [errorEmbed('Invalid Prize', 'Enter a prize name.')] });
      return;
    }

    let embedColor: number | null = null;
    if (colorRaw) {
      embedColor = parseEmbedColor(colorRaw);
      if (embedColor === null) {
        await interaction.editReply({
          embeds: [
            errorEmbed(
              'Invalid Color',
              `Could not parse color \`${colorRaw}\`. Use hex like \`#FF5733\` or a preset (\`gold\`, \`purple\`, \`green\`, \`red\`, \`cyan\`).`
            ),
          ],
        });
        return;
      }
    }

    const updated = await giveawayService.editGiveaway(giveawayId, {
      title: titleRaw || null,
      prize,
      description: descRaw || null,
      embedColor,
      footerText: footerRaw || null,
    });

    if (!updated) {
      await interaction.editReply({
        embeds: [errorEmbed('Not Found', `Giveaway \`${giveawayId}\` could not be found.`)],
      });
      return;
    }

    await interaction.editReply({
      embeds: [
        successEmbed(
          'Giveaway Customized!',
          `Updated embed styling for **${updated.prize}** (\`${updated.id}\`).`
        ),
      ],
    });
  },
};
