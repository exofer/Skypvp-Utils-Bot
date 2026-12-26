import {
  ChannelType, SlashCommandBuilder, escapeMarkdown,
  type Guild, type AutocompleteInteraction, type ChatInputCommandInteraction,
} from 'discord.js';
import { prisma } from '../../db/prisma.js';
import { checkPermission } from '../../permissions/guard.js';
import { PermissionLevel } from '../../permissions/levels.js';
import {
  OFFER_PREFIX, NO_TRADE_CHANNEL, canChat, closeTrade, configuredChannel, missingTradePermissions,
  openOffer, priceLabel, publishTrade, tradePreview, tradeUrl,
} from '../../services/trades.js';
import type { ButtonHandler, CommandModule } from '../../types/index.js';
import { confirmAction } from '../../utils/confirmation.js';
import { APP, COLORS } from '../../config/constants.js';
import { errorEmbed, infoEmbed, successEmbed, warningEmbed, truncateField } from '../../utils/embeds.js';
import { createLogger } from '../../utils/logger.js';

const log = createLogger('trade-command');

async function start(interaction: ChatInputCommandInteraction) {
  if (!interaction.guild) {
    await interaction.reply({ embeds: [errorEmbed('Server Only', 'Use this command in a server.')], ephemeral: true });
    return null;
  }
  await interaction.deferReply({ ephemeral: true });
  return interaction.guild;
}

async function tradeAutocomplete(interaction: AutocompleteInteraction, admin: boolean) {
  const permission = admin ? PermissionLevel.ADMIN : PermissionLevel.PUBLIC;
  if (!interaction.guildId || !(await checkPermission(interaction, permission)).allowed) {
    await interaction.respond([]);
    return;
  }
  const search = interaction.options.getFocused().trim();
  const listings = await prisma.tradeListing.findMany({
    where: {
      guildId: interaction.guildId,
      sellerId: admin ? undefined : interaction.user.id,
      status: 'OPEN', messageId: { not: null },
      OR: [{ item: { contains: search } }, { id: { contains: search } }],
    },
    orderBy: { createdAt: 'desc' },
    take: 25,
  });
  await interaction.respond(listings.map((listing) => ({
    name: truncateField(`${listing.item} • ${priceLabel(listing)} • ${listing.id}`, 100), value: listing.id,
  })));
}

async function listingChannel(guild: Guild, sellerId: string, expectedId?: string) {
  const channel = await configuredChannel(guild);
  if (!channel) return { error: warningEmbed('Trading Unavailable', NO_TRADE_CHANNEL) };
  if (expectedId && channel.id !== expectedId) {
    return { error: warningEmbed('Trade Channel Changed', 'Nothing was posted. Run `/trade` again to preview the new channel.') };
  }
  const missing = missingTradePermissions(channel);
  if (missing.length) {
    return { error: errorEmbed('Missing Bot Permissions', `I need these permissions in <#${channel.id}>: ${missing.join(', ')}.`) };
  }
  const seller = await guild.members.fetch({ user: sellerId, force: !!expectedId });
  if (!canChat(channel, seller)) {
    return { error: errorEmbed('Trade Channel Access', 'You need **View Channel** and **Send Messages in Threads** to sell here.') };
  }
  return { channel };
}

const tradeCommand: CommandModule = {
  data: new SlashCommandBuilder()
    .setName('trade')
    .setDescription('List an item for sale in this server’s trade channel')
    .setDMPermission(false)
    .addStringOption((option) => option.setName('item').setDescription('Item for sale').setRequired(true).setMinLength(1).setMaxLength(100))
    .addStringOption((option) => option.setName('asking_price').setDescription('Positive price, e.g. 500, 1,000 or 2.5m').setRequired(true).setMaxLength(24))
    .addStringOption((option) => option.setName('currency').setDescription('Currency for the asking price').setRequired(true)
      .addChoices({ name: 'Gold', value: 'gold' }, { name: 'IGM', value: 'igm' })),
  permission: PermissionLevel.PUBLIC,
  execute: async (interaction) => {
    const guild = await start(interaction);
    if (!guild) return;
    const item = interaction.options.getString('item', true).trim().replace(/\s+/g, ' ');
    const price = interaction.options.getString('asking_price', true).trim();
    const currency = interaction.options.getString('currency', true);
    if (!item || item.length > 100) {
      await interaction.editReply({ embeds: [errorEmbed('Invalid Item', 'Enter an item name with 1–100 characters.')] });
      return;
    }
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?[kmbt]?$/i.test(price) || !/[1-9]/.test(price)) {
      await interaction.editReply({ embeds: [errorEmbed('Invalid Price', 'Enter a positive asking price such as `500`, `1,000` or `2.5m`.')] });
      return;
    }
    if (currency !== 'gold' && currency !== 'igm') {
      await interaction.editReply({ embeds: [errorEmbed('Invalid Price', 'Choose Gold or IGM as the currency.')] });
      return;
    }

    const terms = { item, askingPrice: price, currency, sellerId: interaction.user.id };
    const initial = await listingChannel(guild, terms.sellerId);
    if (!initial.channel) {
      await interaction.editReply({ embeds: [initial.error] });
      return;
    }
    const confirmed = await confirmAction(interaction, {
      prefix: 'trade',
      preview: tradePreview(terms, initial.channel.id),
      confirmLabel: 'Post Listing',
      cancelled: 'Your listing was not posted.',
    });
    if (!confirmed) return;

    const finish = (embed: ReturnType<typeof infoEmbed>) => interaction.editReply({ embeds: [embed], components: [] });
    const access = await checkPermission(interaction, PermissionLevel.PUBLIC);
    if (!access.allowed) {
      await finish(errorEmbed('Posting Unavailable', access.reason));
      return;
    }
    let listing;
    try {
      // Never publish a preview to a different destination or after trading has been paused.
      const current = await listingChannel(guild, terms.sellerId, initial.channel.id);
      if (!current.channel) {
        await finish(current.error);
        return;
      }
      listing = await publishTrade(current.channel, terms);
    } catch (error) {
      log.error({ guildId: guild.id, error }, 'Could not publish trade');
      await finish(errorEmbed('Couldn’t Post Listing', 'Check the trade channel and bot permissions, then try again.'));
      return;
    }
    await finish(successEmbed('✅ Listing Posted',
      `[**${escapeMarkdown(item)}**](${tradeUrl(listing)}) is listed for **${priceLabel(listing)}** in <#${listing.channelId}>.\nUse \`/tradeclose\` to mark it sold or withdraw it.`));
  },
};

export const tradeOfferButton: ButtonHandler = {
  customId: OFFER_PREFIX,
  permission: PermissionLevel.PUBLIC,
  execute: async (interaction) => {
    await interaction.deferReply({ ephemeral: true });
    const { guild, channel } = interaction;
    if (!guild || channel?.type !== ChannelType.GuildText) {
      await interaction.editReply({ embeds: [errorEmbed('Trade Channel Unavailable', 'Open the original listing in the server’s trade channel.')] });
      return;
    }
    const id = interaction.customId.slice(OFFER_PREFIX.length);
    const listing = await prisma.tradeListing.findUnique({
      where: { id, guildId: guild.id, channelId: channel.id, messageId: interaction.message.id, status: 'OPEN' },
    });
    if (!listing) {
      await interaction.editReply({ embeds: [errorEmbed('Trade Unavailable', 'This listing is closed or unavailable.')] });
      return;
    }
    const current = await configuredChannel(guild);
    if (!current) {
      await interaction.editReply({ embeds: [warningEmbed('Trading Unavailable', NO_TRADE_CHANNEL)] });
      return;
    }
    if (current.id !== listing.channelId) {
      await interaction.editReply({ embeds: [errorEmbed('Trade Channel Unavailable', `This listing is from a previous trade channel. Check <#${current.id}> for current listings.`)] });
      return;
    }
    if (missingTradePermissions(channel).length) {
      await interaction.editReply({ embeds: [errorEmbed('Missing Permissions', 'Ask an admin to check the bot’s thread permissions with `/tradeadmin view`.')] });
      return;
    }
    try {
      const result = await openOffer(channel, listing, interaction.user.id);
      await interaction.editReply({ embeds: [result] });
    } catch (error: any) {
      log.warn({ guildId: guild.id, listingId: listing.id, error }, 'Failed to open trade thread');
      const reason = error?.code === 10007
        ? 'A participant is no longer in this server.'
        : 'Check that the listing is open and the bot has permission to invite both members.';
      await interaction.editReply({ embeds: [errorEmbed('Couldn’t Open Offer Thread', reason)] });
    }
  },
};

const tradesCommand: CommandModule = {
  data: new SlashCommandBuilder()
    .setName('trades')
    .setDescription('Browse open trades in this server')
    .setDMPermission(false)
    .addUserOption((option) => option.setName('user').setDescription('Only show listings from this seller'))
    .addIntegerOption((option) => option.setName('page').setDescription('Page number').setMinValue(1)),
  permission: PermissionLevel.PUBLIC,
  execute: async (interaction) => {
    const guild = await start(interaction);
    if (!guild) return;
    const user = interaction.options.getUser('user');
    const page = interaction.options.getInteger('page') ?? 1;
    const channel = await configuredChannel(guild);
    if (!channel) {
      await interaction.editReply({ embeds: [warningEmbed('Trading Unavailable', NO_TRADE_CHANNEL)] });
      return;
    }
    const member = await guild.members.fetch(interaction.user.id);
    if (!canChat(channel, member)) {
      await interaction.editReply({ embeds: [errorEmbed('Trade Channel Unavailable', 'You need access to the trade channel to browse offers.')] });
      return;
    }
    const where = {
      guildId: guild.id, channelId: channel.id, sellerId: user?.id, status: 'OPEN', messageId: { not: null },
    };
    const size = 10;
    const total = await prisma.tradeListing.count({ where });
    const pages = Math.max(1, Math.ceil(total / size));
    const current = Math.min(page, pages);
    const rows = await prisma.tradeListing.findMany({
      where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: size, skip: (current - 1) * size,
    });
    const scope = user ? ` from <@${user.id}>` : '';
    const description = rows.length
      ? `**${total}** open ${total === 1 ? 'listing' : 'listings'}${scope} in <#${channel.id}>. Open a listing to make an offer.`
      : `There are no open listings${scope} in <#${channel.id}>.`;
    const embed = infoEmbed('🏷️ SkyPvP Trades', description).setColor(COLORS.AUCTION);
    for (const listing of rows) {
      embed.addFields({
        name: `📦 ${escapeMarkdown(listing.item)}`,
        value: `${listing.currency === 'gold' ? '🪙' : '💵'} **${priceLabel(listing)}** • <@${listing.sellerId}> • [View listing](${tradeUrl(listing)})`,
      });
    }
    embed.setFooter({ text: `${APP.FOOTER} • Page ${current}/${pages}` });
    await interaction.editReply({ embeds: [embed] });
  },
};

const tradeCloseCommand: CommandModule = {
  data: new SlashCommandBuilder()
    .setName('tradeclose')
    .setDescription('Withdraw one of your listings or mark it sold and archive its offer threads')
    .setDMPermission(false)
    .addStringOption((option) => option.setName('listing').setDescription('Your listing ID or item').setRequired(true).setAutocomplete(true))
    .addBooleanOption((option) => option.setName('sold').setDescription('Mark it sold instead of withdrawing it')),
  permission: PermissionLevel.PUBLIC,
  autocomplete: (interaction) => tradeAutocomplete(interaction, false),
  execute: async (interaction) => {
    const guild = await start(interaction);
    if (!guild) return;
    const id = interaction.options.getString('listing', true).trim();
    const status = interaction.options.getBoolean('sold') ? 'SOLD' : 'CLOSED';
    const result = await closeTrade(guild, id, interaction.user.id, status);
    await interaction.editReply({ embeds: [result] });
  },
};

const tradeAdminCommand: CommandModule = {
  data: new SlashCommandBuilder()
    .setName('tradeadmin')
    .setDescription('Configure the server trade channel and moderate listings')
    .setDMPermission(false)
    .addSubcommand((sub) => sub.setName('set').setDescription('Choose the text channel for new listings and offers')
      .addChannelOption((option) => option.setName('channel').setDescription('Trade channel')
        .addChannelTypes(ChannelType.GuildText).setRequired(true)))
    .addSubcommand((sub) => sub.setName('view').setDescription('Show the trade channel and check bot permissions'))
    .addSubcommand((sub) => sub.setName('disable').setDescription('Pause new trade posts and offers'))
    .addSubcommand((sub) => sub.setName('remove').setDescription('Remove a listing and lock its offer threads')
      .addStringOption((option) => option.setName('listing').setDescription('Listing ID or item').setRequired(true).setAutocomplete(true))),
  permission: PermissionLevel.ADMIN,
  autocomplete: (interaction) => tradeAutocomplete(interaction, true),
  execute: async (interaction) => {
    const guild = await start(interaction);
    if (!guild) return;
    const sub = interaction.options.getSubcommand();
    if (sub === 'remove') {
      const id = interaction.options.getString('listing', true).trim();
      const removed = await closeTrade(guild, id, undefined, 'REMOVED');
      await interaction.editReply({ embeds: [removed] });
      return;
    }
    if (sub === 'view') {
      const open = { guildId: guild.id, status: 'OPEN', messageId: { not: null } };
      const [channel, listings, offers] = await Promise.all([
        configuredChannel(guild),
        prisma.tradeListing.count({ where: open }),
        prisma.tradeOffer.count({ where: { listing: open, threadId: { not: null } } }),
      ]);
      const summary = channel ? `New listings go to <#${channel.id}>.` : NO_TRADE_CHANNEL;
      const embed = infoEmbed('⚙️ Trade Settings', summary).addFields(
        { name: '📦 Open Listings', value: String(listings), inline: true },
        { name: '💬 Offer Threads', value: String(offers), inline: true }
      );
      if (channel) {
        const missing = missingTradePermissions(channel);
        embed.addFields({
          name: '🔑 Bot Permissions',
          value: missing.length ? `Missing: ${missing.join(', ')}` : 'All required permissions granted.',
        });
      }
      await interaction.editReply({ embeds: [embed] });
      return;
    }

    const selected = sub === 'set' ? interaction.options.getChannel('channel', true) : null;
    if (selected) {
      const channel = await guild.channels.fetch(selected.id);
      if (channel?.type !== ChannelType.GuildText) {
        await interaction.editReply({ embeds: [errorEmbed('Trade Channel Unavailable', 'Select a standard server text channel that supports private threads.')] });
        return;
      }
      const missing = missingTradePermissions(channel);
      if (missing.length) {
        await interaction.editReply({ embeds: [errorEmbed('Missing Permissions', `I need these permissions in <#${channel.id}>: ${missing.join(', ')}.`)] });
        return;
      }
    }
    const tradeChannelId = selected?.id ?? null;
    await prisma.guildConfig.upsert({
      where: { guildId: guild.id },
      create: { guildId: guild.id, tradeChannelId },
      update: { tradeChannelId },
    });
    const result = tradeChannelId
      ? successEmbed('✅ Trading Enabled', `New listings will appear in <#${tradeChannelId}>. Use \`/trade\` to list an item.`)
      : warningEmbed('⏸️ Trading Paused', 'Existing conversations can continue. Use `/tradeadmin set` to resume listings and offers.');
    await interaction.editReply({ embeds: [result] });
  },
};

export const tradeCommands = [tradeCommand, tradesCommand, tradeCloseCommand, tradeAdminCommand];
