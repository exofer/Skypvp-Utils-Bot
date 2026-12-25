import { ApplicationCommandOptionType, type CommandInteractionOption } from 'discord.js';

// The private audit table retains these commands. Discord channels and files omit them.
export const PRIVATE_COMMANDS = ['gwinner'];

const SENSITIVE_KEYS = /password|passwd|token|secret|authorization|api[_-]?key|credential|proxy|^url$|^command$/i;

export function redactLogText(text: string): string {
  return text
    .replace(/(https?:\/\/[^/\s]+\/api(?:\/v\d+)?\/webhooks\/\d+\/)[^\s/]+/gi, '$1[redacted]')
    .replace(/(\b[a-z][a-z\d+.-]{0,16}:\/\/)[^/\s@]+@/gi, '$1[redacted]@')
    .replace(/\b(Bearer|Bot)\s+[\w.-]{20,}/gi, '$1 [redacted]')
    .replace(/\b(password|token|secret|api[_-]?key)\s*[:=]\s*[^\s&,]+/gi, '$1=[redacted]');
}

export function serializeLogDetails(value: unknown): string {
  return JSON.stringify(value, (key, item) => {
    if (SENSITIVE_KEYS.test(key)) return '[redacted]';
    if (item && typeof item === 'object' && typeof item.name === 'string' && SENSITIVE_KEYS.test(item.name)) {
      return { name: item.name, value: '[redacted]' };
    }
    if (typeof item === 'bigint') return item.toString();
    return typeof item === 'string' ? redactLogText(item) : item;
  });
}

export function exportAuditDetails(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(serializeLogDetails(JSON.parse(raw)));
  } catch {
    return 'Unreadable audit details';
  }
}

// Include references useful for moderation without copying free-form input into a channel.
export function commandTargets(options: readonly CommandInteractionOption[]): string[] {
  const targets: string[] = [];
  for (const option of options) {
    if (option.options) targets.push(...commandTargets(option.options));
    if (typeof option.value !== 'string') continue;
    const id = option.value;
    if (option.type === ApplicationCommandOptionType.User) targets.push(`<@${id}>`);
    else if (option.type === ApplicationCommandOptionType.Role) targets.push(`<@&${id}>`);
    else if (option.type === ApplicationCommandOptionType.Channel) targets.push(`<#${id}>`);
    else if (option.name === 'giveaway_id' && /^[a-z0-9_-]{1,64}$/i.test(id)) targets.push(`Giveaway \`${id}\``);
  }
  return targets;
}
