import {
  SlashCommandBuilder,
  ChatInputCommandInteraction,
  ChannelType,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  type ButtonInteraction,
  type ModalSubmitInteraction,
  type GuildMember,
  type TextBasedChannel,
} from 'discord.js';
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
} from '../../services/giveaway.js';
import { prisma } from '../../db/prisma.js';
import { infoEmbed, successEmbed, errorEmbed } from '../../utils/embeds.js';

export const giveawayCommand: CommandModule = {
  data: new SlashCommandBuilder()
    .setName('giveaway')
    .setDescription('Create, customize, and manage server giveaways')
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('Start a new giveaway with customizable embed & entry rules')
        .addStringOption((opt) =>
          opt.setName('prize').setDescription('What is being given away (e.g. 5,000 Gold or VIP Rank)').setRequired(true)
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
          opt.setName('description').setDescription('Custom embed description / details')
        )
        .addStringOption((opt) =>
          opt.setName('title').setDescription('Custom embed title (default: 🎉 GIVEAWAY)')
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
          opt.setName('footer').setDescription('Custom embed footer text')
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
        .addRoleOption((opt) =>
          opt.setName('bonus_role').setDescription('Role that grants extra giveaway entries')
        )
        .addIntegerOption((opt) =>
          opt.setName('bonus_entries').setDescription('Extra entries for bonus_role (1-20, default 1)').setMinValue(1).setMaxValue(20)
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
          opt.setName('giveaway_id').setDescription('The giveaway ID (shown in footer)').setRequired(true)
        )
        .addStringOption((opt) =>
          opt.setName('prize').setDescription('New prize text')
        )
        .addStringOption((opt) =>
          opt.setName('description').setDescription('New embed description (use "none" to clear)')
        )
        .addStringOption((opt) =>
          opt.setName('title').setDescription('New embed title (use "none" to reset)')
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
          opt.setName('footer').setDescription('New footer text (use "none" to reset)')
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
          opt.setName('giveaway_id').setDescription('The giveaway ID (shown in footer)').setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('end')
        .setDescription('End a giveaway immediately and pick winners')
        .addStringOption((opt) =>
          opt.setName('giveaway_id').setDescription('The giveaway ID').setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('reroll')
        .setDescription('Reroll winner(s) for an ended giveaway')
        .addStringOption((opt) =>
          opt.setName('giveaway_id').setDescription('The giveaway ID').setRequired(true)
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
          opt.setName('giveaway_id').setDescription('The giveaway ID').setRequired(true)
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
          opt.setName('giveaway_id').setDescription('The giveaway ID').setRequired(true)
        )
    ),
  permission: PermissionLevel.ADMIN,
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
      const giveaway = await giveawayService.getGiveawayWithStats(giveawayId);
      if (!giveaway || giveaway.guildId !== interaction.guildId) {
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
        .setMaxLength(100)
        .setValue(giveaway.title || '');

      const prizeInput = new TextInputBuilder()
        .setCustomId('prize')
        .setLabel('Prize')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(200)
        .setValue(giveaway.prize);

      const descInput = new TextInputBuilder()
        .setCustomId('description')
        .setLabel('Description')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(false)
        .setMaxLength(1500)
        .setValue(giveaway.description || '');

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
        .setMaxLength(150)
        .setValue(giveaway.footerText || '');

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
          requiredRoleId: interaction.options.getRole('required_role')?.id ?? null,
          bonusRoleId: interaction.options.getRole('bonus_role')?.id ?? null,
          bonusEntries: interaction.options.getInteger('bonus_entries') ?? 1,
          minAccountAgeDays: interaction.options.getInteger('min_account_age'),
          pingRoleId: interaction.options.getRole('ping_role')?.id ?? null,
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
      const existing = await giveawayService.getGiveawayWithStats(giveawayId);
      if (!existing || existing.guildId !== interaction.guildId) {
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

      await giveawayService.editGiveaway(giveawayId, {
        prize: interaction.options.getString('prize') ?? undefined,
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
      });

      await interaction.editReply({
        embeds: [
          successEmbed('Giveaway Updated', `Successfully updated giveaway \`${giveawayId}\` and refreshed its embed.`),
        ],
      });
    } else if (sub === 'end') {
      const giveawayId = interaction.options.getString('giveaway_id', true).trim();
      const existing = await giveawayService.getGiveawayWithStats(giveawayId);
      if (!existing || existing.guildId !== interaction.guildId) {
        await interaction.editReply({
          embeds: [errorEmbed('Not Found', `No giveaway found with ID \`${giveawayId}\` in this server.`)],
        });
        return;
      }

      const { winners } = await giveawayService.endGiveaway(giveawayId);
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
      const existing = await giveawayService.getGiveawayWithStats(giveawayId);
      if (!existing || existing.guildId !== interaction.guildId) {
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
      const existing = await giveawayService.getGiveawayWithStats(giveawayId);
      if (!existing || existing.guildId !== interaction.guildId) {
        await interaction.editReply({
          embeds: [errorEmbed('Not Found', `No giveaway found with ID \`${giveawayId}\` in this server.`)],
        });
        return;
      }

      await giveawayService.cancelGiveaway(giveawayId);
      await interaction.editReply({
        embeds: [successEmbed('Giveaway Cancelled', `Giveaway \`${giveawayId}\` has been cancelled.`)],
      });
    } else if (sub === 'list') {
      const giveaways = await prisma.giveaway.findMany({
        where: { guildId: interaction.guildId },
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
          name: `${g.prize} (${badge})`,
          value: `**ID**: \`${g.id}\` • **Entries**: ${g._count.entries} • **Channel**: <#${g.channelId}> • <t:${ts}:R>`,
          inline: false,
        });
      }

      await interaction.editReply({ embeds: [embed] });
    } else if (sub === 'info') {
      const giveawayId = interaction.options.getString('giveaway_id', true).trim();
      const g = await giveawayService.getGiveawayWithStats(giveawayId);
      if (!g || g.guildId !== interaction.guildId) {
        await interaction.editReply({
          embeds: [errorEmbed('Not Found', `No giveaway found with ID \`${giveawayId}\` in this server.`)],
        });
        return;
      }

      const hexStr = g.embedColor !== null ? `#${g.embedColor.toString(16).padStart(6, '0')}` : 'Default';
      const ts = Math.floor((g.endedAt ?? g.endsAt).getTime() / 1000);
      const embed = infoEmbed(
        `Giveaway Info: ${g.prize}`,
        `**ID**: \`${g.id}\`\n` +
          `**Status**: \`${g.status}\`\n` +
          `**Host**: <@${g.hostId}>\n` +
          `**Channel**: <#${g.channelId}>\n` +
          `**Winners**: ${g.winnerCount}\n` +
          `**Entries**: ${g.entriesCount} (${g.totalTickets} total tickets)\n` +
          `**Ends / Ended**: <t:${ts}:R> (<t:${ts}:f>)\n\n` +
          `**Customization**\n` +
          `• Title: \`${g.title || '🎉 GIVEAWAY'}\`\n` +
          `• Color: \`${hexStr}\`\n` +
          `• Button: ${g.buttonEmoji} \`${g.buttonLabel}\`\n` +
          `• Required Role: ${g.requiredRoleId ? `<@&${g.requiredRoleId}>` : 'None'}\n` +
          `• Bonus Role: ${g.bonusRoleId ? `<@&${g.bonusRoleId}> (+${g.bonusEntries})` : 'None'}\n` +
          `• Min Account Age: ${g.minAccountAgeDays ? `${g.minAccountAgeDays} days` : 'None'}`
      );

      await interaction.editReply({ embeds: [embed] });
    }
  },
};

export const giveawayEnterButton: ButtonHandler = {
  customId: 'giveaway_enter:',
  permission: PermissionLevel.PUBLIC,
  execute: async (interaction: ButtonInteraction) => {
    const giveawayId = interaction.customId.slice('giveaway_enter:'.length);
    await interaction.deferReply({ ephemeral: true });

    const res = await giveawayService.toggleEntry(
      giveawayId,
      interaction.user.id,
      interaction.member as GuildMember | null,
      interaction.user.createdAt
    );

    if (!res.ok) {
      await interaction.editReply({
        embeds: [errorEmbed('Cannot Enter Giveaway', res.error || 'Unable to enter this giveaway.')],
      });
      return;
    }

    if (res.action === 'entered') {
      const ticketNote =
        res.weight && res.weight > 1
          ? ` with **${res.weight} tickets** (bonus role applied!)`
          : '';
      await interaction.editReply({
        embeds: [
          successEmbed(
            'Entry Confirmed!',
            `You have entered the giveaway${ticketNote}.\nTotal participants: **${res.entriesCount}**.\n\n*Click the button again if you want to leave.*`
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

export const giveawayParticipantsButton: ButtonHandler = {
  customId: 'giveaway_participants:',
  permission: PermissionLevel.PUBLIC,
  execute: async (interaction: ButtonInteraction) => {
    const giveawayId = interaction.customId.slice('giveaway_participants:'.length);
    await interaction.deferReply({ ephemeral: true });

    const g = await giveawayService.getGiveawayWithStats(giveawayId);
    if (!g) {
      await interaction.editReply({
        embeds: [errorEmbed('Not Found', 'This giveaway no longer exists.')],
      });
      return;
    }

    const myEntry = await prisma.giveawayEntry.findUnique({
      where: { giveawayId_userId: { giveawayId, userId: interaction.user.id } },
    });

    const recentEntries = await prisma.giveawayEntry.findMany({
      where: { giveawayId },
      orderBy: { createdAt: 'desc' },
      take: 15,
    });

    const recentList =
      recentEntries.length > 0
        ? recentEntries
            .map((e) => `• <@${e.userId}>${e.weight > 1 ? ` (${e.weight} tickets)` : ''}`)
            .join('\n')
        : '*No participants yet. Be the first to enter!*';

    const embed = infoEmbed(
      `Participants: ${g.prize}`,
      `**Total Entrants**: ${g.entriesCount}\n` +
        `**Total Tickets**: ${g.totalTickets}\n` +
        `**Your Status**: ${myEntry ? `✅ Entered (${myEntry.weight} ${myEntry.weight === 1 ? 'ticket' : 'tickets'})` : '❌ Not entered'}\n\n` +
        `**Recent Entrants**:\n${recentList}`
    );

    await interaction.editReply({ embeds: [embed] });
  },
};

export const giveawayCustomizeModal: ModalHandler = {
  customId: 'giveaway_customize_modal:',
  permission: PermissionLevel.ADMIN,
  execute: async (interaction: ModalSubmitInteraction) => {
    const giveawayId = interaction.customId.slice('giveaway_customize_modal:'.length);
    await interaction.deferReply({ ephemeral: true });

    const titleRaw = interaction.fields.getTextInputValue('title').trim();
    const prize = interaction.fields.getTextInputValue('prize').trim();
    const descRaw = interaction.fields.getTextInputValue('description').trim();
    const colorRaw = interaction.fields.getTextInputValue('color').trim();
    const footerRaw = interaction.fields.getTextInputValue('footer').trim();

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
