import { ChannelType, type Client, type PrivateThreadChannel } from 'discord.js';
import type { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma.js';
import { logTrade, tradeUrl } from '../services/trades.js';
import { infoEmbed, warningEmbed } from '../utils/embeds.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('trade-monitor');
const HOUR = 60 * 60 * 1000;
const MAX_IDLE = 24 * HOUR;
const WARN_AFTER = MAX_IDLE - HOUR;
type Offer = Prisma.TradeOfferGetPayload<{ include: { listing: true } }>;

// Read only timestamps and author metadata when a warning or closure is due.
// This works across restarts, ignores bot reminders and requires no message-content intent.
async function lastReply(thread: PrivateThreadChannel, since: Date) {
  let before: string | undefined;
  for (;;) {
    const messages = await thread.messages.fetch({ limit: 50, before, cache: false });
    const latest = messages.find((message) => !message.author.bot && !message.system && !message.webhookId);
    if (latest && latest.createdTimestamp > since.getTime()) return new Date(latest.createdTimestamp);
    const oldest = messages.last();
    if (!oldest || messages.size < 50 || oldest.createdTimestamp <= since.getTime()) return since;
    before = oldest.id;
  }
}

async function checkOffer(client: Client, offer: Offer, now: Date) {
  const { listing, threadId } = offer;
  if (!threadId) return;
  const where = { id: offer.id, threadId, closedAt: null, listing: { status: 'OPEN' } };
  const thread = await client.channels.fetch(threadId, { force: true });
  if (!thread || thread.type !== ChannelType.PrivateThread ||
      thread.guildId !== listing.guildId || thread.parentId !== listing.channelId) return;
  if (thread.locked) {
    await prisma.tradeOffer.updateMany({ where, data: { closedAt: now } });
    return;
  }

  const previous = offer.lastActivityAt ?? offer.createdAt;
  const lastActivityAt = await lastReply(thread, previous);
  const idle = now.getTime() - lastActivityAt.getTime();
  const newReply = lastActivityAt.getTime() > previous.getTime();
  if (idle < WARN_AFTER) {
    await prisma.tradeOffer.updateMany({ where, data: { lastActivityAt, warnedAt: null } });
    return;
  }

  const participants = { Buyer: `<@${offer.buyerId}>`, Thread: `<#${threadId}>` };
  const expired = idle >= MAX_IDLE;
  const expiry = Math.floor((lastActivityAt.getTime() + MAX_IDLE) / 1000);
  if (!expired && offer.warnedAt && !newReply) return;
  const embed = expired
    ? infoEmbed('🔒 Offer Closed for Inactivity', 'No one replied for 24 hours. This conversation is now locked and archived. The listing stays open.')
    : warningEmbed('⏳ Offer Closing Soon', `This thread closes <t:${expiry}:R> (<t:${expiry}:t>). Reply here to reset the 24-hour timer.`);
  embed.addFields({ name: '🏷️ Listing', value: `[View original listing](${tradeUrl(listing)})` });

  // A second worker may have handled the same scheduled check while Discord was responding.
  // Use a short lease for a final notice, so a process restart cannot leave an open thread marked closed.
  if (expired && offer.warnedAt && now.getTime() - offer.warnedAt.getTime() < 60_000) return;
  const claim = await prisma.tradeOffer.updateMany({
    where: { ...where, warnedAt: offer.warnedAt, lastActivityAt: offer.lastActivityAt },
    data: { warnedAt: now, lastActivityAt },
  });
  if (!claim.count) return;
  let notice;
  try {
    notice = await thread.send({
      content: expired ? undefined : `<@${listing.sellerId}> <@${offer.buyerId}>`,
      embeds: [embed],
      allowedMentions: { parse: [], users: expired ? [] : [listing.sellerId, offer.buyerId] },
    });
    if (expired) {
      await thread.edit({ locked: true, archived: true, reason: 'No participant replies for 24 hours' });
    }
  } catch (error) {
    // Remove an inaccurate notice if Discord refused the archive.
    await notice?.delete().catch((err) => log.warn({ err, threadId }, 'Could not remove failed close notice'));
    await prisma.tradeOffer.updateMany({
      where: { id: offer.id, threadId, warnedAt: now, closedAt: null },
      data: { warnedAt: offer.warnedAt, lastActivityAt: offer.lastActivityAt },
    });
    throw error;
  }
  if (expired) {
    await prisma.tradeOffer.updateMany({ where: { id: offer.id, threadId, closedAt: null }, data: { closedAt: now } });
  }
  logTrade(listing, expired ? '🔒 Offer automatically closed' : '⏳ Inactivity warning sent', participants);
}

export async function processTradeMonitor(client: Client, now = new Date()): Promise<void> {
  if (!client.isReady()) return;
  const due = await prisma.tradeOffer.findMany({
    where: {
      threadId: { not: null }, closedAt: null, listing: { status: 'OPEN' },
      OR: [
        { lastActivityAt: null }, // Offers created before activity tracking was installed.
        { lastActivityAt: { lte: new Date(now.getTime() - WARN_AFTER) }, warnedAt: null },
        { lastActivityAt: { lte: new Date(now.getTime() - MAX_IDLE) } },
      ],
    },
    include: { listing: true },
  });
  for (const offer of due) {
    try {
      await checkOffer(client, offer, now);
    } catch (error: any) {
      if (error?.code === 10003) {
        await prisma.tradeOffer.deleteMany({ where: { id: offer.id, threadId: offer.threadId } });
      } else {
        log.warn({ threadId: offer.threadId, code: error?.code, err: error?.message }, 'Trade inactivity check failed');
      }
    }
  }
}
