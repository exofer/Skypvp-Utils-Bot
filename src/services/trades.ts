import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, PermissionFlagsBits,
  ThreadAutoArchiveDuration, escapeMarkdown,
  type Guild, type GuildMember, type TextChannel, type TextThreadChannel,
} from 'discord.js';
import { Prisma, type TradeListing } from '@prisma/client';
import { prisma } from '../db/prisma.js';
import { infoEmbed } from '../utils/embeds.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('trades');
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

export function priceLabel(listing: TradeListing) {
  return `${listing.askingPrice} ${listing.currency === 'gold' ? 'Gold' : 'IGM'}`;
}

export function tradeUrl(listing: TradeListing) {
  return `https://discord.com/channels/${listing.guildId}/${listing.channelId}/${listing.messageId}`;
}

function listingPayload(listing: TradeListing) {
  const open = listing.status === 'OPEN';
  const removed = listing.status === 'REMOVED';
  const title = removed ? 'Trade removed by a moderator' : escapeMarkdown(listing.item);
  const embed = infoEmbed(title)
    .setAuthor({ name: `Trade • ${open ? 'Open' : listing.status === 'SOLD' ? 'Sold' : removed ? 'Removed' : 'Closed'}` })
    .setFooter({ text: `Listing ID: ${listing.id}` });
  if (!removed) {
    embed.addFields(
      { name: 'Asking price', value: priceLabel(listing), inline: true },
      { name: 'Seller', value: `<@${listing.sellerId}>`, inline: true },
    );
  }
  if (open) embed.setDescription('Press **Offer** to start a private conversation with the seller.');
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(OFFER_PREFIX + listing.id).setLabel('Offer')
      .setStyle(ButtonStyle.Primary).setDisabled(!open)
  );
  return { embeds: [embed], components: removed ? [] : [row], allowedMentions: { parse: [] } };
}

export async function publishTrade(
  channel: TextChannel, sellerId: string, item: string, askingPrice: string, currency: string
) {
  const listing = await prisma.tradeListing.create({
    data: { guildId: channel.guild.id, channelId: channel.id, sellerId, item, askingPrice, currency },
  });
  let post;
  try {
    post = await channel.send(listingPayload(listing));
    return await prisma.tradeListing.update({ where: { id: listing.id }, data: { messageId: post.id } });
  } catch (error) {
    await post?.delete().catch((err) => log.warn({ err, listingId: listing.id }, 'Failed to remove incomplete trade post'));
    await prisma.tradeListing.delete({ where: { id: listing.id } });
    throw error;
  }
}

async function existingThread(channel: TextChannel, threadId: string) {
  try {
    const thread = await channel.guild.channels.fetch(threadId, { force: true });
    if (thread?.type !== ChannelType.PrivateThread || thread.parentId !== channel.id) return null;
    if (thread.locked) return 'A moderator locked this offer thread.';
    if (thread.archived) await thread.setArchived(false);
    return `Continue your offer in <#${thread.id}>.`;
  } catch (error: any) {
    if (error?.code === 10003) return null; // Deleted thread
    throw error;
  }
}

export async function openOffer(channel: TextChannel, listing: TradeListing, buyerId: string): Promise<string> {
  const { guild } = channel;
  if (listing.sellerId === buyerId) return 'You cannot make an offer on your own listing. Use `/tradeclose` to close it.';
  const [seller, buyer] = await Promise.all([
    guild.members.fetch(listing.sellerId),
    guild.members.fetch(buyerId),
  ]);
  if (!canChat(channel, seller) || !canChat(channel, buyer)) {
    return 'Both members need View Channel and Send Messages in Threads in the trade channel.';
  }

  const pair = { listingId: listing.id, buyerId };
  const previous = await prisma.tradeOffer.findUnique({ where: { listingId_buyerId: pair } });
  if (previous?.threadId) {
    const existing = await existingThread(channel, previous.threadId);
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
  if (!offer) return 'Your offer thread is being created. Press Offer again shortly to open it.';

  let thread: TextThreadChannel | undefined;
  try {
    const linked = await prisma.minecraftLink.findUnique({
      where: { guildId_userId: { guildId: guild.id, userId: buyerId } }, select: { ign: true },
    });
    // Starting from the public message would create a public thread.
    thread = await channel.threads.create({
      type: ChannelType.PrivateThread,
      name: `Trade • ${listing.id.slice(-8)}`,
      invitable: false,
      autoArchiveDuration: ThreadAutoArchiveDuration.OneDay,
      reason: `Offer on trade ${listing.id}`,
    });
    await thread.members.add(listing.sellerId);
    await thread.members.add(buyerId);
    const question = linked
      ? `Is \`${linked.ign}\` still your IGN? Confirm it here and share your offer.`
      : 'What is your in-game name (IGN)? Send it here along with your offer.';
    await thread.send({
      content: `<@${buyerId}> ${question}\n<@${listing.sellerId}> is selling **${escapeMarkdown(listing.item)}** for **${priceLabel(listing)}**. [View listing](${tradeUrl(listing)})`,
      allowedMentions: { users: [buyerId, listing.sellerId], parse: [] },
    });
    const { count } = await prisma.tradeOffer.updateMany({
      where: { id: offer.id, listing: { status: 'OPEN' } },
      data: { threadId: thread.id },
    });
    if (!count) throw new Error('The trade closed during thread creation.');
    return `Discuss your offer in <#${thread.id}>.`;
  } catch (error) {
    await thread?.delete().catch((err) => log.warn({ err, listingId: listing.id }, 'Failed to clean up incomplete offer thread'));
    await prisma.tradeOffer.deleteMany({ where: { id: offer.id } });
    throw error;
  }
}

export async function closeTrade(guild: Guild, id: string, sellerId: string | undefined, status: 'CLOSED' | 'SOLD' | 'REMOVED') {
  const where = { id, guildId: guild.id, sellerId, status: 'OPEN' };
  const { count } = await prisma.tradeListing.updateMany({ where, data: { status } });
  if (!count) return 'No matching open listing was found. Check the listing ID.';
  const listing = await prisma.tradeListing.findUniqueOrThrow({
    where: { id },
    include: { offers: { where: { threadId: { not: null } } } },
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
      if (thread?.type === ChannelType.PrivateThread && thread.parentId === listing.channelId) {
        await thread.edit({ locked: true, archived: true, reason: `Trade ${id} closed` });
      }
    } catch (error: any) {
      if (error?.code !== 10003) {
        log.warn({ id, threadId, error }, 'Could not archive offer thread');
        failed++;
      }
    }
  }
  const result = status === 'SOLD' ? 'marked as sold' : status === 'REMOVED' ? 'removed by staff' : 'closed';
  const warning = failed ? ` Discord couldn’t update ${failed} message(s) or thread(s). Ask an admin to check the bot’s permissions.` : '';
  return `Trade \`${id}\` was ${result}.${warning}`;
}
