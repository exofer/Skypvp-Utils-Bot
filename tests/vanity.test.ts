import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ActivityType } from 'discord.js';
import {
  extractCustomStatus,
  expandVanityPatterns,
  matchesVanity,
  hasServerTag,
  VanityService,
} from '../src/services/vanity.js';
import { vanityCommand } from '../src/commands/admin/vanity.js';
import { logsOwnerCommand } from '../src/commands/owner/logsOwner.js';
import { PermissionLevel } from '../src/permissions/levels.js';

describe('Vanity Pattern Matching & Status Extraction', () => {
  it('expands invite vanity URLs into discord.gg, .gg, and /code variants', () => {
    const patterns = expandVanityPatterns('discord.gg/SkyPvP');
    expect(patterns).toContain('discord.gg/skypvp');
    expect(patterns).toContain('.gg/skypvp');
    expect(patterns).toContain('/skypvp');
  });

  it('supports multiple comma-separated vanity patterns', () => {
    const patterns = expandVanityPatterns('.gg/skypvp, play.pika-network.net');
    expect(patterns).toContain('.gg/skypvp');
    expect(patterns).toContain('discord.gg/skypvp');
    expect(patterns).toContain('play.pika-network.net');
  });

  it('matches vanity case-insensitively inside custom status text', () => {
    expect(matchesVanity('Playing SkyPvP • .gg/SkyPvP', 'discord.gg/skypvp')).toBe(true);
    expect(matchesVanity('discord.gg/skypvp', 'discord.gg/skypvp')).toBe(true);
    expect(matchesVanity('just chilling', 'discord.gg/skypvp')).toBe(false);
    expect(matchesVanity('', 'discord.gg/skypvp')).toBe(false);
  });

  it('extracts only ActivityType.Custom state from presence', () => {
    const presence = {
      activities: [
        { type: ActivityType.Playing, name: 'Minecraft', state: 'In Lobby' },
        { type: ActivityType.Custom, name: 'Custom Status', state: '.gg/skypvp' },
      ],
    } as any;

    expect(extractCustomStatus(presence)).toBe('.gg/skypvp');
    expect(extractCustomStatus(null)).toBe('');
  });
});

describe('VanityService Presence Handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('grants role when vanity is present and removes it when removed while online, but ignores offline status', async () => {
    const service = new VanityService();
    vi.spyOn(service, 'getConfig').mockResolvedValue({
      id: 'v1',
      guildId: 'g1',
      vanityText: 'discord.gg/skypvp',
      roleId: 'role_vanity',
      logChannelId: null,
      checkServerTag: true,
      serverTagText: null,
      enabled: true,
      removeOnMissing: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const addSpy = vi.fn().mockResolvedValue(undefined);
    const removeSpy = vi.fn().mockResolvedValue(undefined);
    let hasRole = false;

    const makePresence = (status: string, customState: string | null) =>
      ({
        status,
        guild: { id: 'g1' },
        user: { bot: false },
        member: {
          id: 'u1',
          guild: { id: 'g1' },
          user: { bot: false, tag: 'user#0001', displayAvatarURL: () => '' },
          roles: {
            cache: { has: () => hasRole },
            add: addSpy,
            remove: removeSpy,
          },
        },
        activities: customState ? [{ type: ActivityType.Custom, state: customState }] : [],
      }) as any;

    // 1. User puts vanity in status -> should grant role
    await service.handlePresenceUpdate(null, makePresence('online', 'repping .gg/skypvp'));
    expect(addSpy).toHaveBeenCalledWith('role_vanity', expect.any(String));

    // 2. User goes offline (Discord clears activities) -> must NOT remove role
    hasRole = true;
    await service.handlePresenceUpdate(null, makePresence('offline', null));
    expect(removeSpy).not.toHaveBeenCalled();

    // 3. User is online without vanity -> should remove role
    await service.handlePresenceUpdate(null, makePresence('online', 'different status'));
    expect(removeSpy).toHaveBeenCalledWith('role_vanity', expect.any(String));
  });

  it('detects Discord Server Tag (primaryGuild) matching guildId or custom tag text', () => {
    const userWithThisServerTag = {
      primaryGuild: { identityGuildId: 'g1', identityEnabled: true, tag: 'SKY', badge: 'abc' },
    } as any;
    const userWithDisabledTag = {
      primaryGuild: { identityGuildId: 'g1', identityEnabled: false, tag: 'SKY', badge: 'abc' },
    } as any;
    const userWithOtherServerTag = {
      primaryGuild: { identityGuildId: 'g999', identityEnabled: true, tag: 'OTHR', badge: 'xyz' },
    } as any;

    expect(hasServerTag(userWithThisServerTag, 'g1')).toBe(true);
    expect(hasServerTag(userWithDisabledTag, 'g1')).toBe(false);
    expect(hasServerTag(userWithOtherServerTag, 'g1')).toBe(false);
    expect(hasServerTag(userWithThisServerTag, 'g1', 'sky')).toBe(true);
    expect(hasServerTag(userWithThisServerTag, 'g1', 'pika')).toBe(false);
  });

  it('defines /vanity command with setup, toggle, view, sync, and check subcommands', () => {
    const json = vanityCommand.data.toJSON();
    expect(json.name).toBe('vanity');
    expect(vanityCommand.permission).toBe(PermissionLevel.ADMIN);
    const subs = json.options?.map((o: any) => o.name) || [];
    expect(subs).toEqual(expect.arrayContaining(['setup', 'toggle', 'view', 'sync', 'check']));
  });

  it('defines /ownerlogs autosetup subcommand with OWNER permission', () => {
    const json = logsOwnerCommand.data.toJSON();
    expect(json.name).toBe('ownerlogs');
    expect(logsOwnerCommand.permission).toBe(PermissionLevel.OWNER);
    const subs = json.options?.map((o: any) => o.name) || [];
    expect(subs).toContain('autosetup');
  });
});
