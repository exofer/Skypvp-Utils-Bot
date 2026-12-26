import {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ChannelType, PermissionFlagsBits,
  ThreadAutoArchiveDuration, escapeMarkdown,
  type Guild, type GuildMember, type TextChannel, type TextThreadChannel,
} from 'discord.js';
import { discordLogger } from './logging.js';
import { getOwnerIds } from '../permissions/guard.js';
import { Prisma, type TradeListing } from '@prisma/client';
import { prisma } from '../db/prisma.js';
import { APP, COLORS } from '../config/constants.js';
import { errorEmbed, infoEmbed, successEmbed, warningEmbed } from '../utils/embeds.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('trades');
export const OFFER_CONTROL_PREFIX = 'trade_control:';
export interface TradePicture {
  url: string;
  name: string;
}

export const OFFER_PREFIX = 'trade_offer:';
export const NO_TRADE_CHANNEL = 'Trading is paused or unconfigured. Ask an admin to set the trade channel with `/tradeadmin set`.';

const requiredPermissions = {
  ViewChannel: PermissionFlagsBits.ViewChannel,
  SendMessages: PermissionFlagsBits.SendMessages,
  EmbedLinks: PermissionFlagsBits.EmbedLinks,
  ReadMessageHistory: PermissionFlagsBits.ReadMessageHistory,
  CreatePrivateThreads: PermissionFlagsBits.CreatePrivateThreads,
  SendMessagesInThreads: PermissionFlagsBits.SendMessagesInThreads,
  ManageThreads: PermissionFlagsBits.ManageThreads,
};

export function missingTradePermissions(channel: TextChannel): string[] {
  const bot = channel.guild.members.me;
  const permissions = bot && channel.permissionsFor(bot);
  return Object.entries(requiredPermissions)
    .filter(([, flag]) => !permissions?.has(flag))
    .map(([name]) => name.replace(/([a-z])([A-Z])/g, '$1 $2'));
}

export function canChat(channel: TextChannel, member: GuildMember): boolean {
  return channel.permissionsFor(member).has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessagesInThreads]);
}

export async function configuredChannel(guild: Guild) {
  const config = await prisma.guildConfig.findUnique({
    where: { guildId: guild.id }, select: { tradeChannelId: true },
  });
  if (!config?.tradeChannelId) return null;
  const channel = await guild.channels.fetch(config.tradeChannelId).catch((error) => {
    if (error?.code === 10003) return null;
    throw error;
  });
  return channel?.type === ChannelType.GuildText ? channel : null;
}

export type TradeTerms = Pick<TradeListing, 'item' | 'askingPrice' | 'currency' | 'sellerId'>;

export function priceLabel(listing: TradeTerms) {
  return `${listing.askingPrice} ${listing.currency === 'gold' ? 'Gold' : 'IGM'}`;
}

export function tradeUrl(listing: TradeListing) {
  return `https://discord.com/channels/${listing.guildId}/${listing.channelId}/${listing.messageId}`;
}

export function logTrade(listing: TradeListing, event: string, details: Record<string, unknown> = {}) {
  void discordLogger.logEvent(listing.guildId, 'TRADE', event, {
    Listing: `[View listing](${tradeUrl(listing)}) • \`${listing.id}\``,
    Item: escapeMarkdown(listing.item),
    AskingPrice: priceLabel(listing),
    Seller: `<@${listing.sellerId}>`,
    ...details,
  });
}

function tradeCard(terms: TradeTerms, title: string, description: string) {
  const gold = terms.currency === 'gold';
  return infoEmbed(title, description)
    .setColor(gold ? 0xffaa00 : COLORS.AUCTION)
    .addFields(
      { name: '📦 Item', value: escapeMarkdown(terms.item), inline: terms.item.length <= 24 },
      { name: gold ? '🪙 Asking Price' : '💵 Asking Price', value: `**${priceLabel(terms)}**`, inline: true },
      { name: '👤 Seller', value: `<@${terms.sellerId}>`, inline: true },
    );
}

export function tradePreview(terms: TradeTerms, channelId: string) {
  return tradeCard(terms, '🏷️ Review Your Listing',
    `Post this listing in <#${channelId}>? Buyers can open a private offer thread with you. Staff and bot owners can also access it.`)
    .setFooter({ text: 'SkyPvP Trading • Confirm within 60 seconds' });
}

function listingPayload(listing: TradeListing) {
  const open = listing.status === 'OPEN';
  const removed = listing.status === 'REMOVED';
  const sold = listing.status === 'SOLD';
  const footer = { text: `${APP.FOOTER} • Listing ID: ${listing.id}` };
  if (removed) {
    const embed = warningEmbed('🛡️ Listing Removed', 'A moderator removed this listing and stopped new offers.');
    return { embeds: [embed.setFooter(footer)], components: [], attachments: [], allowedMentions: { parse: [] } };
  }

  const title = open ? '🏷️ SkyPvP Trade' : sold ? '✅ Trade Sold' : '🔒 Trade Closed';
  const description = open
    ? 'Press **Offer** to negotiate privately with the seller. Staff and bot owners can also access the thread.'
    : sold ? 'The seller marked this item as sold.' : 'The seller withdrew this listing.';
  const embed = tradeCard(listing, title, description)
    .setFooter(footer)
    .setTimestamp(listing.createdAt);
  if (listing.pictureName) embed.setImage(`attachment://${listing.pictureName}`);
  if (!open) embed.setColor(sold ? COLORS.SUCCESS : COLORS.CHAT);
  const button = new ButtonBuilder()
    .setCustomId(OFFER_PREFIX + listing.id)
    .setLabel(open ? 'Offer' : sold ? 'Sold' : 'Closed')
    .setEmoji(open ? '💬' : sold ? '✅' : '🔒')
    .setStyle(open ? ButtonStyle.Primary : ButtonStyle.Secondary)
    .setDisabled(!open);
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(button);
  return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
}

export async function publishTrade(channel: TextChannel, terms: TradeTerms, picture?: TradePicture) {
  const listing = await prisma.tradeListing.create({
    data: { guildId: channel.guild.id, channelId: channel.id, ...terms, pictureName: picture?.name },
  });
  let post;
  try {
    // Copy the slash attachment onto the public post, which outlives the private preview.
    post = await channel.send({
      ...listingPayload(listing),
      files: picture ? [new AttachmentBuilder(picture.url, { name: picture.name })] : [],
    });
    const published = await prisma.tradeListing.update({ where: { id: listing.id }, data: { messageId: post.id } });
    logTrade(published, '🏷️ Listing posted', { Picture: picture ? 'Attached' : undefined });
    return published;
  } catch (error) {
    await post?.delete().catch((err) => log.warn({ err, listingId: listing.id }, 'Failed to remove incomplete trade post'));
    await prisma.tradeListing.delete({ where: { id: listing.id } });
    throw error;
  }
}

async function existingThread(channel: TextChannel, threadId: string, closed: boolean) {
  try {
    const thread = await channel.guild.channels.fetch(threadId, { force: true });
    if (thread?.type !== ChannelType.PrivateThread || thread.parentId !== channel.id) return null;
    if (thread.locked) return warningEmbed('🔒 Offer Closed', 'This conversation has been locked. Contact a moderator if it needs to be reopened.');
    if (thread.archived) await thread.setArchived(false);
    if (closed) {
      await prisma.tradeOffer.updateMany({
        where: { threadId, closedAt: { not: null }, listing: { status: 'OPEN' } },
        data: { closedAt: null, lastActivityAt: new Date(), warnedAt: null },
      });
    }
    return infoEmbed('💬 Existing Offer', `Continue your offer in <#${thread.id}>.`);
  } catch (error: any) {
    if (error?.code === 10003) return null; // Deleted thread
    throw error;
  }
}

async function inviteTradeOwners(thread: TextThreadChannel, sellerId: string, buyerId: string) {
  // Discord grants administrators and members with Manage Threads access automatically.
  // Bot owners may be ordinary guild members, so explicitly invite them.
  const owners = new Set(getOwnerIds());
  owners.delete(sellerId);
  owners.delete(buyerId);
  for (const userId of owners) {
    try {
      await thread.members.add(userId);
    } catch (error: any) {
      // An owner may not belong to this guild or have access to the parent channel.
      if (error?.code !== 10007 && error?.code !== 10013) {
        log.warn({ threadId: thread.id, userId, code: error?.code }, 'Could not invite a bot owner to the private offer');
      }
    }
  }
}

function offerControls(listing: TradeListing, offerId: string) {
  const link = new ButtonBuilder().setLabel('View Listing').setStyle(ButtonStyle.Link).setURL(tradeUrl(listing));
  const sold = new ButtonBuilder().setLabel('Mark Sold').setEmoji('✅').setStyle(ButtonStyle.Success)
    .setCustomId(`${OFFER_CONTROL_PREFIX}sold:${offerId}`);
  const close = new ButtonBuilder().setLabel('Close Offer').setEmoji('🔒').setStyle(ButtonStyle.Danger)
    .setCustomId(`${OFFER_CONTROL_PREFIX}close:${offerId}`);
  return new ActionRowBuilder<ButtonBuilder>().addComponents(link, sold, close);
}

export async function openOffer(channel: TextChannel, listing: TradeListing, buyerId: string) {
  const { guild } = channel;
  if (listing.sellerId === buyerId) return infoEmbed('🏷️ Your Listing', 'Use `/tradeclose` to withdraw your own listing or mark it sold.');
  const [seller, buyer] = await Promise.all([
    guild.members.fetch(listing.sellerId),
    guild.members.fetch(buyerId),
  ]);
  if (!canChat(channel, seller) || !canChat(channel, buyer)) {
    return errorEmbed('Missing Thread Access', 'Both members need **View Channel** and **Send Messages in Threads** in the trade channel.');
  }

  const pair = { listingId: listing.id, buyerId };
  const previous = await prisma.tradeOffer.findUnique({ where: { listingId_buyerId: pair } });
  if (previous?.threadId) {
    const existing = await existingThread(channel, previous.threadId, !!previous.closedAt);
    if (existing) return existing;
    await prisma.tradeOffer.deleteMany({ where: { id: previous.id, threadId: previous.threadId } });
  } else if (previous) {
    // Recover reservations left by a bot restart during Discord channel creation.
    await prisma.tradeOffer.deleteMany({
      where: { id: previous.id, threadId: null, createdAt: { lt: new Date(Date.now() - 120_000) } },
    });
  }

  // The database constraint permits one in-progress or existing thread per buyer and listing.
  const offer = await prisma.tradeOffer.create({ data: pair }).catch((error) => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return null;
    throw error;
  });
  if (!offer) return infoEmbed('Creating Offer Thread', 'Press **Offer** again in a moment to open your conversation.');

  let thread: TextThreadChannel | undefined;
  try {
    const links = await prisma.minecraftLink.findMany({
      where: { guildId: guild.id, userId: { in: [buyerId, listing.sellerId] } },
      select: { userId: true, ign: true },
    });
    const buyerIgn = links.find((link) => link.userId === buyerId)?.ign;
    const sellerIgn = links.find((link) => link.userId === listing.sellerId)?.ign;
    // Starting from the public message would create a public thread.
    thread = await channel.threads.create({
      type: ChannelType.PrivateThread,
      name: `trade-${listing.id}-${buyer.user.username}`,
      invitable: false,
      autoArchiveDuration: ThreadAutoArchiveDuration.OneDay,
      reason: `Offer on trade ${listing.id}`,
    });
    await thread.members.add(listing.sellerId);
    await thread.members.add(buyerId);
    await inviteTradeOwners(thread, listing.sellerId, buyerId);
    const question = buyerIgn
      ? 'Confirm your linked IGN below and share your offer.'
      : 'Send your Minecraft username (IGN) and your offer here.';
    const embed = tradeCard(listing, '🤝 Private Trade Offer', `<@${buyerId}> ${question}`)
      .addFields(
        { name: '💬 Buyer', value: `<@${buyerId}>`, inline: true },
        { name: '🎮 Buyer IGN', value: buyerIgn ? `\`${buyerIgn}\`` : 'Not linked', inline: true },
        { name: '🎮 Seller IGN', value: sellerIgn ? `\`${sellerIgn}\`` : 'Not linked', inline: true },
        {
          name: '🔒 Closing the Trade',
          value: '**Close Offer** archives only this conversation. The seller can use **Mark Sold** to close the listing and all offers.',
        }
      )
      .addFields({
        name: '⏱️ Inactivity Timer',
        value: 'This thread closes after **24 hours** without a reply. I’ll remind you **1 hour** before closing.',
      })
      .setFooter({ text: 'SkyPvP Trading • Self-reported IGNs • Staff and bot owners can access this thread' });
    await thread.send({
      content: `<@${buyerId}> • <@${listing.sellerId}>`,
      embeds: [embed],
      components: [offerControls(listing, offer.id)],
      allowedMentions: { users: [buyerId, listing.sellerId], parse: [] },
    });
    const { count } = await prisma.tradeOffer.updateMany({
      where: { id: offer.id, listing: { status: 'OPEN' } },
      data: { threadId: thread.id, lastActivityAt: new Date() },
    });
    if (!count) throw new Error('The trade closed during thread creation.');
    logTrade(listing, '💬 Offer opened', { Buyer: `<@${buyerId}>`, Thread: `<#${thread.id}>` });
    return successEmbed('💬 Offer Thread Ready', `Share your IGN and offer in <#${thread.id}>.`);
  } catch (error) {
    await thread?.delete().catch((err) => log.warn({ err, listingId: listing.id }, 'Failed to clean up incomplete offer thread'));
    await prisma.tradeOffer.deleteMany({ where: { id: offer.id } });
    throw error;
  }
}

export async function closeTrade(guild: Guild, id: string, sellerId: string | undefined, status: 'CLOSED' | 'SOLD' | 'REMOVED', actorId = sellerId) {
  const where = { id, guildId: guild.id, sellerId, status: 'OPEN' };
  const { count } = await prisma.tradeListing.updateMany({ where, data: { status } });
  if (!count) return errorEmbed('Listing Unavailable', 'No matching open listing was found. Check the listing ID.');
  const listing = await prisma.tradeListing.findUniqueOrThrow({
    where: { id },
    include: { offers: { where: { threadId: { not: null }, closedAt: null } } },
  });

  // The closed state blocks stale buttons even if the Discord post has been deleted.
  let failed = 0;
  try {
    const channel = await guild.channels.fetch(listing.channelId);
    if (channel?.type !== ChannelType.GuildText || !listing.messageId) throw new Error('Listing channel unavailable');
    await channel.messages.edit(listing.messageId, listingPayload(listing));
  } catch (error: any) {
    if (error?.code !== 10008 && error?.code !== 10003) {
      log.warn({ id, error }, 'Could not refresh closed trade post');
      failed++;
    }
  }
  for (const { threadId } of listing.offers) {
    if (!threadId) continue;
    try {
      const thread = await guild.channels.fetch(threadId);
      if (thread?.type === ChannelType.PrivateThread && thread.parentId === listing.channelId && !(thread.archived && thread.locked)) {
        await thread.edit({ locked: true, archived: true, reason: `Trade ${id} closed` });
      }
    } catch (error: any) {
      if (error?.code !== 10003) {
        log.warn({ id, threadId, error }, 'Could not archive offer thread');
        failed++;
      }
    }
  }
  const title = status === 'SOLD' ? '✅ Trade Sold' : status === 'REMOVED' ? '🛡️ Listing Removed' : '🔒 Trade Closed';
  logTrade(listing, title, {
    ClosedBy: actorId ? `<@${actorId}>` : undefined,
    OfferThreads: listing.offers.length,
    UpdateFailures: failed || undefined,
  });
  const summary = `**${escapeMarkdown(listing.item)}** • ${priceLabel(listing)}`;
  if (failed) {
    return warningEmbed(title, `${summary}\nDiscord couldn’t update ${failed} message(s) or thread(s). Ask an admin to check the bot’s permissions.`);
  }
  const countThreads = listing.offers.length;
  const note = countThreads === 0 ? 'No offers were open.'
    : `Archived and locked **${countThreads}** offer ${countThreads === 1 ? 'thread' : 'threads'}.`;
  return successEmbed(title, `${summary}\n${note}`);
}
