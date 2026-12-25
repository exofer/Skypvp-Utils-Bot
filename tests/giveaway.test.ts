import { describe, it, expect } from 'vitest';
import {
  parseGiveawayDuration,
  parseEmbedColor,
  parseRoleIdsInput,
  parseBonusRolesInput,
  selectWeightedWinners,
  buildGiveawayEmbed,
  buildGiveawayComponents,
  calculateWinChancePercent,
  formatWinChance,
  type GiveawayWithStats,
} from '../src/services/giveaway.js';
import { giveawayCommand } from '../src/commands/admin/giveaway.js';
import { gwinnerCommand } from '../src/commands/owner/gwinner.js';
import { PermissionLevel } from '../src/permissions/levels.js';

function makeMockGiveaway(overrides: Partial<GiveawayWithStats> = {}): GiveawayWithStats {
  return {
    id: 'gw_test_123',
    guildId: 'guild_1',
    channelId: 'chan_1',
    messageId: 'msg_1',
    hostId: 'host_1',
    prize: '10,000 Gold',
    description: null,
    winnerCount: 2,
    endsAt: new Date(Date.now() + 3_600_000),
    endedAt: null,
    status: 'ACTIVE',
    embedColor: null,
    title: null,
    imageUrl: null,
    thumbnailUrl: null,
    footerText: null,
    buttonLabel: 'Enter Giveaway',
    buttonEmoji: '🎉',
    requiredRoleId: null,
    requiredRoleIds: null,
    excludedRoleIds: null,
    bonusRoleId: null,
    bonusEntries: 1,
    bonusRolesJson: null,
    pingRoleId: null,
    minAccountAgeDays: null,
    winnerIds: null,
    winnerHistoryIds: null,
    forcedWinnerIds: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    entriesCount: 5,
    totalTickets: 5,
    ...overrides,
  };
}

describe('Giveaway Duration & Color Parsing', () => {
  it('parses valid single and combined duration strings', () => {
    expect(parseGiveawayDuration('30s')).toBe(30_000);
    expect(parseGiveawayDuration('15m')).toBe(15 * 60_000);
    expect(parseGiveawayDuration('2h')).toBe(2 * 3_600_000);
    expect(parseGiveawayDuration('1d 12h')).toBe(36 * 3_600_000);
    expect(parseGiveawayDuration('1w')).toBe(7 * 86_400_000);
  });

  it('rejects invalid or out-of-bounds durations', () => {
    expect(parseGiveawayDuration('')).toBeNull();
    expect(parseGiveawayDuration('5s')).toBeNull(); // below 10s minimum
    expect(parseGiveawayDuration('45d')).toBeNull(); // above 30d maximum
    expect(parseGiveawayDuration('2h foo')).toBeNull();
    expect(parseGiveawayDuration('-1 d')).toBeNull();
  });

  it('parses hex colors and named presets', () => {
    expect(parseEmbedColor('#FF5733')).toBe(0xff5733);
    expect(parseEmbedColor('00b0f4')).toBe(0x00b0f4);
    expect(parseEmbedColor('gold')).toBe(0xfee75c);
    expect(parseEmbedColor('PURPLE')).toBe(0x9b59b6);
    expect(parseEmbedColor('notacolor')).toBeNull();
    expect(parseEmbedColor('constructor')).toBeNull();
  });

  it('parses single and multiple excluded role IDs and bonus role rules', () => {
    expect(parseRoleIdsInput('<@&111111111111111111> <@&222222222222222222>, 111111111111111111')).toEqual([
      '111111111111111111',
      '222222222222222222',
    ]);

    expect(parseBonusRolesInput('<@&111111111111111111>:2 <@&222222222222222222>:5', 1)).toEqual([
      { roleId: '111111111111111111', entries: 2 },
      { roleId: '222222222222222222', entries: 5 },
    ]);

    expect(parseBonusRolesInput('<@&111111111111111111>, 222222222222222222', 3)).toEqual([
      { roleId: '111111111111111111', entries: 3 },
      { roleId: '222222222222222222', entries: 3 },
    ]);
  });
});

describe('Weighted Winner Selection', () => {
  it('selects unique winners without duplicates', () => {
    const entries = [
      { userId: 'u1', weight: 1 },
      { userId: 'u2', weight: 5 },
      { userId: 'u3', weight: 2 },
    ];
    const winners = selectWeightedWinners(entries, 2);
    expect(winners).toHaveLength(2);
    expect(new Set(winners).size).toBe(2);
  });

  it('respects excluded users for rerolls and caps at available pool', () => {
    const entries = [
      { userId: 'u1', weight: 1 },
      { userId: 'u2', weight: 1 },
    ];
    const rerolled = selectWeightedWinners(entries, 2, new Set(['u1']));
    expect(rerolled).toEqual(['u2']);
    expect(selectWeightedWinners([], 1)).toEqual([]);
  });
});

describe('Giveaway Embed & Button Customization', () => {
  it('renders custom title, color, description, images, rules, and footer on active giveaway', () => {
    const g = makeMockGiveaway({
      title: '⚔️ SkyPvP Season Drop',
      description: 'React below to win!',
      embedColor: 0xff5733,
      imageUrl: 'https://example.com/banner.png',
      thumbnailUrl: 'https://example.com/thumb.png',
      footerText: 'SkyPvP Events',
      requiredRoleId: 'role_req',
      requiredRoleIds: JSON.stringify(['role_req', 'role_req2']),
      excludedRoleIds: JSON.stringify(['role_excl1', 'role_excl2']),
      bonusRolesJson: JSON.stringify([
        { roleId: 'role_vip', entries: 2 },
        { roleId: 'role_mvp', entries: 5 },
      ]),
      minAccountAgeDays: 14,
      entriesCount: 10,
      totalTickets: 24,
    });

    const embed = buildGiveawayEmbed(g).toJSON();
    expect(embed.title).toBe('🎉 ⚔️ SkyPvP Season Drop');
    expect(embed.color).toBe(0xff5733);
    expect(embed.description).toContain('10,000 Gold');
    expect(embed.description).toContain('React below to win!');
    expect(embed.description).toContain('<@host_1>');
    expect(embed.image?.url).toBe('https://example.com/banner.png');
    expect(embed.thumbnail?.url).toBe('https://example.com/thumb.png');
    expect(embed.footer?.text).toContain('SkyPvP Events');
    expect(embed.footer?.text).toContain(g.id);

    const entriesField = embed.fields?.find((f) => f.name.includes('Entries'));
    expect(entriesField?.value).toBe('**10**');
    expect(entriesField?.value).not.toContain('tickets');

    const rulesField = embed.fields?.find((f) => f.name.includes('Requirements & Bonuses'));
    expect(rulesField?.value).toContain('<@&role_req>');
    expect(rulesField?.value).toContain('<@&role_req2>');
    expect(rulesField?.value).toContain('<@&role_excl1>');
    expect(rulesField?.value).toContain('<@&role_excl2>');
    expect(rulesField?.value).toContain('<@&role_vip> (+2 extra)');
    expect(rulesField?.value).toContain('<@&role_mvp> (+5 extra)');
    expect(rulesField?.value).toContain('14 days');

    const rows = buildGiveawayComponents(g);
    const btnJson = rows[0]!.components[0]!.toJSON() as any;
    expect(btnJson.label).toBe('Enter Giveaway (10)');
    expect(btnJson.disabled).toBe(false);
  });

  it('renders winners and disables enter button when ended', () => {
    const g = makeMockGiveaway({
      status: 'ENDED',
      endedAt: new Date(),
      winnerIds: JSON.stringify(['u1', 'u2']),
    });

    const embed = buildGiveawayEmbed(g).toJSON();
    expect(embed.title).toContain('Ended');
    const winnersField = embed.fields?.find((f) => f.name.includes('🥇'));
    expect(winnersField?.value).toBe('<@u1>, <@u2>');

    const rows = buildGiveawayComponents(g);
    const btnJson = rows[0]!.components[0]!.toJSON() as any;
    expect(btnJson.disabled).toBe(true);
    const rerollBtnJson = rows[0]!.components[2]!.toJSON() as any;
    expect(rerollBtnJson.custom_id).toBe(`giveaway_reroll:${g.id}`);
  });

  it('calculates and formats win chance percentages accurately', () => {
    expect(calculateWinChancePercent(0, 10, 1, 10)).toBe(0);
    expect(calculateWinChancePercent(2, 10, 1, 10)).toBeCloseTo(20, 2);
    expect(calculateWinChancePercent(1, 5, 5, 5)).toBe(100);
    expect(formatWinChance(20)).toBe('20%');
    expect(formatWinChance(0.002)).toBe('< 0.01%');
    expect(typeof giveawayCommand.autocomplete).toBe('function');
    expect(typeof gwinnerCommand.autocomplete).toBe('function');
  });

  it('defines /giveaway command with all subcommands and host permission', () => {
    const json = giveawayCommand.data.toJSON();
    expect(json.name).toBe('giveaway');
    expect(giveawayCommand.permission).toBe(PermissionLevel.GIVEAWAY_HOST);
    const subNames = json.options?.map((o: any) => o.name) || [];
    expect(subNames).toEqual(
      expect.arrayContaining([
        'create',
        'edit',
        'customize',
        'end',
        'reroll',
        'cancel',
        'list',
        'info',
        'require-role',
        'exclude-role',
        'bonus-role',
      ])
    );
  });

  it('defines hidden /gwinner command with OWNER permission and default_member_permissions=0', () => {
    const json = gwinnerCommand.data.toJSON();
    expect(json.name).toBe('gwinner');
    expect(json.default_member_permissions).toBe('0');
    expect(gwinnerCommand.permission).toBe(PermissionLevel.OWNER);
    const subNames = json.options?.map((o: any) => o.name) || [];
    expect(subNames).toEqual(expect.arrayContaining(['set', 'remove', 'clear', 'list']));
  });
});
