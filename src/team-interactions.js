const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, LabelBuilder, MessageFlags, ModalBuilder,
  PermissionFlagsBits, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle
} = require('discord.js');
const { parseMembers, splitTeams } = require('./utils');
const {
  MAX_PLAYERS, PAGE_SIZE, NO_MENTIONS, shortLabel, safeName, voiceRoster, pageOf,
  setPageExclusions, addManualMembers, chosenMembers, resultCard, textFallback
} = require('./teams');

const PREVIEW_TTL = 5 * 60 * 1000;
const MAX_SESSIONS = 300;

function button(id, label, style = ButtonStyle.Secondary, disabled = false) {
  return new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);
}

function notice(interaction, content) {
  return interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: NO_MENTIONS });
}

function previewPayload(id, preview, note = '') {
  const { page, members, excluded, teamCount, channelName } = preview;
  const lastPage = Math.ceil(members.length / PAGE_SIZE) - 1;
  const group = pageOf(members, page);
  const rest = members.length - excluded.size;
  const skip = excluded.size ? ' · 제외 ' + excluded.size + '명' : '';
  const lines = group.map(({ id: memberId, name, manual }) =>
    (excluded.has(memberId) ? '✖ ' : '• ') + safeName(name) + (manual ? ' (직접 추가)' : '')
  );
  const select = new StringSelectMenuBuilder()
    .setCustomId('ts:exclude:' + id + ':' + page)
    .setPlaceholder('배정에서 뺄 사람 선택 (선택 해제로 복구)')
    .setMinValues(0)
    .setMaxValues(group.length)
    .addOptions(group.map((member) => ({
      label: shortLabel(member.name, 80),
      description: member.manual ? '직접 추가' : shortLabel('@' + member.username, 80),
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
    button('ts:cancel:' + id, '취소'),
    button('ts:add:' + id, '참가자 추가', ButtonStyle.Secondary, members.length >= MAX_PLAYERS)
  );
  return {
    content: '**🎙️ 음성 채널: ' + safeName(channelName) + '**\n'
      + rest + '명 / ' + teamCount + '팀' + skip + ' · ' + (page + 1) + '/' + (lastPage + 1) + '쪽\n'
      + lines.join('\n') + '\n\n'
      + (note ? note + '\n' : '')
      + (rest < teamCount ? '팀을 나누려면 ' + (teamCount - rest) + '명이 더 필요해요.\n' : '')
      + '관전자를 빼거나 **참가자 추가**로 이름을 더할 수 있어요. 이 미리보기는 나에게만 보여요.',
    allowedMentions: NO_MENTIONS,
    components: [new ActionRowBuilder().addComponents(select), controls]
  };
}

function resultPayload(interaction, id, session, rerolled = false) {
  const card = resultCard(splitTeams(session.members, session.teamCount), {
    rerolled, source: session.source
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
    if (interaction.isChatInputCommand()) {
      const { commandName } = interaction;
      if (commandName !== '팀짜기' && commandName !== '팀셔플') return;
      if (!interaction.guildId) return notice(interaction, '서버 채팅에서 /' + commandName + '를 사용해 주세요.');
      const teamCount = interaction.options.getInteger('팀수', true);
      if (commandName === '팀짜기') {
        const raw = interaction.options.getString('멤버');
        if (!raw?.trim()) {
          return notice(interaction, '멤버 칸에 참가자 이름을 입력해 주세요. 음성 채널에서 불러오려면 /팀셔플을 사용해 주세요.');
        }
        const members = parseMembers(raw);
        if (members.length < teamCount) return notice(interaction, '참가자 수는 팀 수(' + teamCount + '팀) 이상이어야 해요.');
        if (members.length > MAX_PLAYERS) return notice(interaction, '한 번에 최대 ' + MAX_PLAYERS + '명까지 나눌 수 있어요.');
        const session = createResult(interaction.id, interaction, members, teamCount, 'manual');
        return interaction.reply(resultPayload(interaction, interaction.id, session));
      }

      const voice = voiceRoster(interaction.guild, interaction.user.id);
      if (!voice) return notice(interaction, '음성 채널에 먼저 들어간 뒤 /팀셔플을 사용해 주세요. 이름을 직접 입력하려면 /팀짜기를 사용하세요.');
      if (!voice.members.length) return notice(interaction, '음성 채널에서 참가자를 불러오지 못했어요. /팀셔플을 다시 시도하거나 /팀짜기로 이름을 직접 입력해 주세요.');
      if (voice.members.length > MAX_PLAYERS) return notice(interaction, '음성 채널은 한 번에 최대 ' + MAX_PLAYERS + '명까지 불러올 수 있어요.');
      const preview = save(previews, interaction.id, {
        ...voice, voiceChannelId: voice.channelId, channelId: interaction.channelId, guildId: interaction.guildId,
        ownerId: interaction.user.id, teamCount, excluded: new Set(), page: 0, expiresAt: now() + PREVIEW_TTL
      });
      return interaction.reply({ ...previewPayload(interaction.id, preview), flags: MessageFlags.Ephemeral });
    }

    if (!(interaction.isButton() || interaction.isStringSelectMenu() || interaction.isModalSubmit?.())
      || !interaction.customId?.startsWith('ts:')) return;
    const [, action, id, page] = interaction.customId.split(':');
    if (action === 'reroll') {
      const result = results.get(id);
      if (!result) return notice(interaction, '재추첨 정보가 만료되었어요. 처음 사용한 명령어를 다시 실행해 주세요.');
      if (!belongs(result, interaction)) return notice(interaction, '처음 명령어를 실행한 사람만 다시 섞을 수 있어요.');
      result.expiresAt = now() + rerollTtlMs;
      return interaction.update(resultPayload(interaction, id, result, true));
    }

    const preview = previews.get(id);
    if (!preview) return notice(interaction, '미리보기가 만료되었어요. /팀셔플을 다시 실행해 주세요.');
    if (!belongs(preview, interaction)) return notice(interaction, '처음 명령어를 실행한 사람만 수정할 수 있어요.');
    if (action === 'add' && interaction.isButton()) {
      if (preview.members.length >= MAX_PLAYERS) return notice(interaction, '한 번에 최대 ' + MAX_PLAYERS + '명까지 나눌 수 있어요.');
      const names = new TextInputBuilder()
        .setCustomId('names')
        .setStyle(TextInputStyle.Paragraph)
        .setPlaceholder('예: 하늘, 바다')
        .setMaxLength(3000)
        .setRequired(true);
      const modal = new ModalBuilder()
        .setCustomId('ts:add-submit:' + id)
        .setTitle('참가자 추가')
        .addLabelComponents(new LabelBuilder()
          .setLabel('참가자 이름')
          .setDescription('여러 이름은 쉼표나 줄바꿈으로 구분해 주세요.')
          .setTextInputComponent(names));
      return interaction.showModal(modal);
    }
    if (action === 'add-submit' && interaction.isModalSubmit() && interaction.isFromMessage()) {
      const previousSize = preview.members.length;
      const { added, duplicates, limit } = addManualMembers(preview, interaction.fields.getTextInputValue('names'));
      if (limit) return notice(interaction, '한 번에 최대 ' + MAX_PLAYERS + '명이에요. 최대 '
        + (MAX_PLAYERS - previousSize) + '명을 더 추가할 수 있어요.');
      if (!added) return notice(interaction, duplicates
        ? '이미 명단에 있는 이름이에요. 기존 명단은 그대로 뒀어요.'
        : '추가할 이름을 입력해 주세요.');
      preview.page = Math.floor(previousSize / PAGE_SIZE);
      const note = added + '명을 추가했어요.' + (duplicates ? ' 중복 이름 ' + duplicates + '개는 건너뛰었어요.' : '');
      return interaction.update(previewPayload(id, preview, note));
    }
    if (action === 'cancel') {
      previews.delete(id);
      return interaction.update({ content: '팀 배정을 취소했어요.', components: [] });
    }
    if (action === 'confirm') {
      const voice = voiceRoster(interaction.guild, interaction.user.id);
      const members = chosenMembers(preview, voice);
      if (members && members.length < preview.teamCount) {
        return notice(interaction, '인원이 부족해요. 참가자를 더 추가한 뒤 다시 눌러 주세요.');
      }
      if (!members) {
        previews.delete(id);
        return interaction.update({
          content: '참가자가 음성 채널을 나갔거나 내가 다른 채널로 이동했어요. /팀셔플을 다시 실행해 주세요.',
          components: []
        });
      }
      previews.delete(id);
      await interaction.update({ content: '팀 배정 결과를 채팅에 표시해요.', components: [] });
      const source = members.some((member) => member.manual) ? 'mixed' : 'voice';
      const result = createResult(id, interaction, members.map(({ name }) => name), preview.teamCount, source);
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
