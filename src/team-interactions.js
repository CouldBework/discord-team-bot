const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionFlagsBits,
  StringSelectMenuBuilder
} = require('discord.js');
const { parseMembers, splitTeams } = require('./utils');
const {
  MAX_PLAYERS, PAGE_SIZE, NO_MENTIONS, shortLabel, safeName, voiceRoster, pageOf,
  setPageExclusions, chosenMembers, resultCard, textFallback
} = require('./teams');

const PREVIEW_TTL = 5 * 60 * 1000;
const MAX_SESSIONS = 300;

function button(id, label, style = ButtonStyle.Secondary, disabled = false) {
  return new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);
}

function notice(interaction, content) {
  return interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: NO_MENTIONS });
}

function previewPayload(id, preview) {
  const { page, members, excluded, teamCount, channelName } = preview;
  const lastPage = Math.ceil(members.length / PAGE_SIZE) - 1;
  const group = pageOf(members, page);
  const rest = members.length - excluded.size;
  const skip = excluded.size ? ' · 제외 ' + excluded.size + '명' : '';
  const lines = group.map(({ id: memberId, name }) =>
    (excluded.has(memberId) ? '✖ ' : '• ') + safeName(name)
  );
  const select = new StringSelectMenuBuilder()
    .setCustomId('ts:exclude:' + id + ':' + page)
    .setPlaceholder('배정에서 뺄 사람 선택 (선택 해제로 복구)')
    .setMinValues(0)
    .setMaxValues(group.length)
    .addOptions(group.map((member) => ({
      label: shortLabel(member.name, 80),
      description: shortLabel('@' + member.username, 80),
      value: member.id,
      default: excluded.has(member.id)
    })));
  const controls = new ActionRowBuilder();
  if (lastPage) {
    controls.addComponents(
      button('ts:prev:' + id + ':' + page, '이전', ButtonStyle.Secondary, page === 0),
      button('ts:next:' + id + ':' + page, '다음', ButtonStyle.Secondary, page === lastPage)
    );
  }
  controls.addComponents(
    button('ts:confirm:' + id, '팀 나누기', ButtonStyle.Primary, rest < teamCount),
    button('ts:cancel:' + id, '취소')
  );
  return {
    content: '**🎙️ 음성 채널: ' + safeName(channelName) + '**\n'
      + rest + '명 / ' + teamCount + '팀' + skip + ' · ' + (page + 1) + '/' + (lastPage + 1) + '쪽\n'
      + lines.join('\n') + '\n\n관전자를 빼고 **팀 나누기**를 누르세요. 이 미리보기는 나에게만 보여요.',
    allowedMentions: NO_MENTIONS,
    components: [new ActionRowBuilder().addComponents(select), controls]
  };
}

function resultPayload(interaction, id, session, rerolled = false) {
  const card = resultCard(splitTeams(session.members, session.teamCount), {
    rerolled, voice: session.source === 'voice'
  });
  const canEmbed = interaction.appPermissions?.has(PermissionFlagsBits.EmbedLinks) !== false;
  return {
    content: canEmbed ? null : textFallback(card),
    embeds: canEmbed ? [card] : [],
    allowedMentions: NO_MENTIONS,
    components: [new ActionRowBuilder().addComponents(button('ts:reroll:' + id, '다시 섞기', ButtonStyle.Primary))]
  };
}

function createTeamHandler({ rerollTtlMs, now = Date.now }) {
  const previews = new Map();
  const results = new Map();
  function cleanup() {
    for (const store of [previews, results]) {
      for (const [id, entry] of store) {
        if (entry.expiresAt <= now()) store.delete(id);
      }
    }
  }
  function save(store, id, session) {
    if (store.size >= MAX_SESSIONS && !store.has(id)) {
      store.delete(store.keys().next().value);
    }
    store.set(id, session);
    return session;
  }
  function belongs(session, interaction) {
    return session.ownerId === interaction.user.id
      && session.guildId === interaction.guildId && session.channelId === interaction.channelId;
  }
  function createResult(id, interaction, members, teamCount, source) {
    return save(results, id, {
      ownerId: interaction.user.id, guildId: interaction.guildId, channelId: interaction.channelId,
      members, teamCount, source, expiresAt: now() + rerollTtlMs
    });
  }

  async function handle(interaction) {
    cleanup();
    if (interaction.isChatInputCommand() && interaction.commandName === '팀짜기') {
      if (!interaction.guildId) return notice(interaction, '서버에서 /팀짜기를 사용해 주세요.');
      const teamCount = interaction.options.getInteger('팀수', true);
      const raw = interaction.options.getString('멤버');
      if (raw !== null) {
        const members = parseMembers(raw);
        if (members.length < teamCount) return notice(interaction, '참가자 수는 팀 수(' + teamCount + '팀) 이상이어야 해요.');
        if (members.length > MAX_PLAYERS) return notice(interaction, '한 번에 최대 ' + MAX_PLAYERS + '명까지 나눌 수 있어요.');
        const session = createResult(interaction.id, interaction, members, teamCount, 'manual');
        return interaction.reply(resultPayload(interaction, interaction.id, session));
      }

      const voice = voiceRoster(interaction.guild, interaction.user.id);
      if (!voice) return notice(interaction, '음성 채널에 먼저 들어가거나, 멤버 칸에 이름을 직접 입력해 주세요.');
      if (voice.members.length < teamCount) return notice(interaction, '음성 채널의 참가자 수가 팀 수보다 적어요. 봇은 참가자에서 제외돼요.');
      if (voice.members.length > MAX_PLAYERS) return notice(interaction, '음성 채널은 한 번에 최대 ' + MAX_PLAYERS + '명까지 불러올 수 있어요.');
      const preview = save(previews, interaction.id, {
        ...voice, voiceChannelId: voice.channelId, channelId: interaction.channelId, guildId: interaction.guildId,
        ownerId: interaction.user.id, teamCount, excluded: new Set(), page: 0, expiresAt: now() + PREVIEW_TTL
      });
      return interaction.reply({ ...previewPayload(interaction.id, preview), flags: MessageFlags.Ephemeral });
    }

    if (!(interaction.isButton() || interaction.isStringSelectMenu()) || !interaction.customId.startsWith('ts:')) return;
    const [, action, id, page] = interaction.customId.split(':');
    if (action === 'reroll') {
      const result = results.get(id);
      if (!result) return notice(interaction, '재추첨 정보가 만료되었어요. 다시 /팀짜기 명령어를 사용해 주세요.');
      if (!belongs(result, interaction)) return notice(interaction, '처음 명령어를 실행한 사람만 다시 섞을 수 있어요.');
      result.expiresAt = now() + rerollTtlMs;
      return interaction.update(resultPayload(interaction, id, result, true));
    }

    const preview = previews.get(id);
    if (!preview) return notice(interaction, '미리보기가 만료되었어요. /팀짜기를 다시 실행해 주세요.');
    if (!belongs(preview, interaction)) return notice(interaction, '처음 명령어를 실행한 사람만 수정할 수 있어요.');
    if (action === 'cancel') {
      previews.delete(id);
      return interaction.update({ content: '팀 배정을 취소했어요.', components: [] });
    }
    if (action === 'confirm') {
      const voice = voiceRoster(interaction.guild, interaction.user.id);
      const members = chosenMembers({ ...preview, channelId: preview.voiceChannelId }, voice);
      if (!members || members.length < preview.teamCount) {
        previews.delete(id);
        return interaction.update({
          content: '참가자가 음성 채널을 나갔거나 인원이 부족해요. /팀짜기를 다시 실행해 주세요.',
          components: []
        });
      }
      previews.delete(id);
      await interaction.update({ content: '팀 배정 결과를 채팅에 표시해요.', components: [] });
      const result = createResult(id, interaction, members, preview.teamCount, 'voice');
      return interaction.followUp(resultPayload(interaction, id, result));
    }
    if (Number(page) !== preview.page) return notice(interaction, '참가자 목록이 바뀌었어요. 현재 페이지에서 다시 선택해 주세요.');
    if (action === 'exclude') {
      if (!interaction.isStringSelectMenu() || !setPageExclusions(preview, preview.page, interaction.values)) {
        return notice(interaction, '현재 페이지에서 제외할 사람을 다시 선택해 주세요.');
      }
    } else if (action === 'prev' || action === 'next') {
      const max = Math.ceil(preview.members.length / PAGE_SIZE) - 1;
      preview.page = Math.min(max, Math.max(0, preview.page + (action === 'next' ? 1 : -1)));
    } else {
      return;
    }
    return interaction.update(previewPayload(id, preview));
  }
  return { handle, cleanup };
}

module.exports = { createTeamHandler };
