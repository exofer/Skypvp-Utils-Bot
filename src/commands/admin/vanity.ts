import {
  SlashCommandBuilder,
  ChatInputCommandInteraction,
  ChannelType,
} from 'discord.js';
import { PermissionLevel } from '../../permissions/levels.js';
import type { CommandModule } from '../../types/index.js';
import {
  vanityService,
  extractCustomStatus,
  matchesVanity,
  expandVanityPatterns,
  hasServerTag,
} from '../../services/vanity.js';
import { infoEmbed, successEmbed, errorEmbed } from '../../utils/embeds.js';

export const vanityCommand: CommandModule = {
  data: new SlashCommandBuilder()
    .setName('vanity')
    .setDescription('Configure the server vanity status checker & auto-role')
    .addSubcommand((sub) =>
      sub
        .setName('setup')
        .setDescription('Configure vanity text, reward role, and optional log channel')
        .addRoleOption((opt) =>
          opt.setName('role').setDescription('Role to grant members who rep the vanity in their status').setRequired(true)
        )
        .addStringOption((opt) =>
          opt
            .setName('vanity')
            .setDescription('Vanity text/invite to match (e.g. discord.gg/skypvp). Auto-detects server vanity if omitted.')
        )
        .addChannelOption((opt) =>
          opt
            .setName('log_channel')
            .setDescription('Optional channel to log vanity role grants/removals')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        )
        .addBooleanOption((opt) =>
          opt
            .setName('remove_on_missing')
            .setDescription('Remove role if member removes vanity/tag (default: true)')
        )
        .addBooleanOption((opt) =>
          opt
            .setName('check_server_tag')
            .setDescription('Also grant role when member wears this server’s Discord Server Tag (default: true)')
        )
        .addStringOption((opt) =>
          opt
            .setName('server_tag')
            .setDescription('Optional specific Server Tag text to match (defaults to this server’s tag)')
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('toggle')
        .setDescription('Enable or disable the vanity checker')
        .addBooleanOption((opt) =>
          opt.setName('enabled').setDescription('Whether vanity checking is enabled').setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub.setName('view').setDescription('View current vanity checker configuration')
    )
    .addSubcommand((sub) =>
      sub.setName('sync').setDescription('Scan all online members right now and sync the vanity role')
    )
    .addSubcommand((sub) =>
      sub
        .setName('check')
        .setDescription('Check a member’s current custom status against the server vanity')
        .addUserOption((opt) =>
          opt.setName('user').setDescription('Member to check (defaults to you)')
        )
    ),
  permission: PermissionLevel.ADMIN,
  execute: async (interaction: ChatInputCommandInteraction) => {
    if (!interaction.guild || !interaction.guildId) {
      await interaction.reply({
        embeds: [errorEmbed('Guild Only', 'The vanity checker can only be used inside a Discord server.')],
        ephemeral: true,
      });
      return;
    }

    await interaction.deferReply({ ephemeral: true });
    const sub = interaction.options.getSubcommand();
    const guildId = interaction.guildId;

    if (sub === 'setup') {
      const role = interaction.options.getRole('role', true);
      let vanityText = interaction.options.getString('vanity')?.trim() || null;
      const checkServerTag = interaction.options.getBoolean('check_server_tag') ?? true;
      const serverTagText = interaction.options.getString('server_tag')?.trim() || null;

      if (!vanityText && interaction.guild.vanityURLCode) {
        vanityText = `discord.gg/${interaction.guild.vanityURLCode}`;
      }

      if (!vanityText && !checkServerTag) {
        await interaction.editReply({
          embeds: [
            errorEmbed(
              'Vanity or Server Tag Required',
              'Provide a `vanity` string (e.g. `discord.gg/yourserver`) or enable `check_server_tag`.'
            ),
          ],
        });
        return;
      }

      const logChannel = interaction.options.getChannel('log_channel');
      const removeOnMissing = interaction.options.getBoolean('remove_on_missing') ?? true;

      const config = await vanityService.upsertConfig(guildId, {
        vanityText,
        roleId: role.id,
        logChannelId: logChannel ? logChannel.id : undefined,
        checkServerTag,
        serverTagText,
        removeOnMissing,
        enabled: true,
      });

      const patterns = config.vanityText ? expandVanityPatterns(config.vanityText) : [];
      const tagDesc = config.checkServerTag
        ? config.serverTagText
          ? `Enabled (Tag: \`${config.serverTagText}\`)`
          : 'Enabled (This Server’s Tag)'
        : 'Disabled';

      await interaction.editReply({
        embeds: [
          successEmbed(
            'Vanity Checker Configured',
            `**Status:** 🟢 Enabled\n` +
              `**Reward Role:** <@&${config.roleId}>\n` +
              `**Custom Status Patterns:** ${patterns.length > 0 ? patterns.map((p) => `\`${p}\``).join(', ') : 'None (Tag-only mode)'}\n` +
              `**Server Tag Detection:** ${tagDesc}\n` +
              `**Remove When Missing:** ${config.removeOnMissing ? 'Yes' : 'No'}\n` +
              `**Log Channel:** ${config.logChannelId ? `<#${config.logChannelId}>` : 'None'}\n\n` +
              `*Note: Checks members' Discord **Custom Status** & **Server Tag** in real-time. Make sure **Presence Intent** & **Server Members Intent** are enabled in the Discord Developer Portal and the bot's role is above <@&${config.roleId}>.*`
          ),
        ],
      });
    } else if (sub === 'toggle') {
      const enabled = interaction.options.getBoolean('enabled', true);
      const updated = await vanityService.toggleEnabled(guildId, enabled);

      if (!updated) {
        await interaction.editReply({
          embeds: [errorEmbed('Not Configured', 'Run `/vanity setup` first to configure the vanity checker.')],
        });
        return;
      }

      await interaction.editReply({
        embeds: [
          successEmbed(
            'Vanity Checker Updated',
            `Vanity checker is now **${enabled ? '🟢 ENABLED' : '🔴 DISABLED'}**.`
          ),
        ],
      });
    } else if (sub === 'view') {
      const config = await vanityService.getConfig(guildId);
      if (!config || !config.roleId || (!config.vanityText && !config.checkServerTag)) {
        await interaction.editReply({
          embeds: [
            infoEmbed(
              'Vanity Checker Settings',
              'Not configured yet. Use `/vanity setup role:@Role` to get started.'
            ),
          ],
        });
        return;
      }

      const patterns = config.vanityText ? expandVanityPatterns(config.vanityText) : [];
      const tagDesc = config.checkServerTag
        ? config.serverTagText
          ? `Enabled (\`${config.serverTagText}\`)`
          : 'Enabled (This Server’s Tag)'
        : 'Disabled';

      await interaction.editReply({
        embeds: [
          infoEmbed(
            'Vanity Checker Settings',
            `**Status:** ${config.enabled ? '🟢 Enabled' : '🔴 Disabled'}\n` +
              `**Reward Role:** <@&${config.roleId}>\n` +
              `**Configured Vanity:** \`${config.vanityText || 'None'}\`\n` +
              `**Status Patterns:** ${patterns.length > 0 ? patterns.map((p) => `\`${p}\``).join(', ') : 'None'}\n` +
              `**Server Tag Detection:** ${tagDesc}\n` +
              `**Remove When Missing:** ${config.removeOnMissing ? 'Yes' : 'No'}\n` +
              `**Log Channel:** ${config.logChannelId ? `<#${config.logChannelId}>` : 'None'}`
          ),
        ],
      });
    } else if (sub === 'sync') {
      const config = await vanityService.getConfig(guildId);
      if (!config || !config.enabled || !config.roleId || (!config.vanityText && !config.checkServerTag)) {
        await interaction.editReply({
          embeds: [errorEmbed('Not Ready', 'Configure and enable `/vanity setup` before syncing.')],
        });
        return;
      }

      const result = await vanityService.syncGuildVanity(interaction.guild);
      await interaction.editReply({
        embeds: [
          successEmbed(
            'Vanity Role Sync Complete',
            `**Members Checked:** ${result.checked}\n` +
              `**Roles Granted:** ${result.added}\n` +
              `**Roles Removed:** ${result.removed}\n` +
              `**Errors:** ${result.errors}`
          ),
        ],
      });
    } else if (sub === 'check') {
      const config = await vanityService.getConfig(guildId);
      if (!config || (!config.vanityText && !config.checkServerTag)) {
        await interaction.editReply({
          embeds: [errorEmbed('Not Configured', 'Run `/vanity setup` first.')],
        });
        return;
      }

      const targetUser = interaction.options.getUser('user') || interaction.user;
      const member = await interaction.guild.members
        .fetch({ user: targetUser.id, force: true })
        .catch(() => null);

      if (!member) {
        await interaction.editReply({
          embeds: [errorEmbed('Member Not Found', 'Could not find that member in this server.')],
        });
        return;
      }

      const statusText = extractCustomStatus(member.presence);
      const matchedStatus = config.vanityText ? matchesVanity(statusText, config.vanityText) : false;
      const matchedTag = config.checkServerTag
        ? hasServerTag(member.user, interaction.guildId, config.serverTagText)
        : false;
      const hasRole = config.roleId ? member.roles.cache.has(config.roleId) : false;

      const pg = member.user.primaryGuild;
      const tagDisplay = pg?.tag
        ? `${pg.tag}${pg.identityGuildId === interaction.guildId ? ' (This Server)' : ''}`
        : 'None';

      await interaction.editReply({
        embeds: [
          infoEmbed(
            `Vanity Check: ${targetUser.tag}`,
            `**Presence Status:** \`${member.presence?.status || 'offline/invisible'}\`\n` +
              `**Custom Status:** \`${statusText || '(none)'}\`\n` +
              `**Server Tag:** \`${tagDisplay}\`\n` +
              `**Matches Vanity Status:** ${matchedStatus ? '✅ Yes' : '❌ No'}\n` +
              `**Matches Server Tag:** ${matchedTag ? '✅ Yes' : '❌ No'}\n` +
              `**Has Reward Role:** ${hasRole ? '✅ Yes' : '❌ No'}`
          ),
        ],
      });
    }
  },
};
