const MAX_PLAYERS = 60;
const PAGE_SIZE = 20;
const NO_MENTIONS = { parse: [], repliedUser: false };
const COLORS = ['🔴', '🔵', '🟢', '🟣', '🟠', '🟡', '⚪', '⚫', '🟤', '🔷'];

function shortLabel(value, max = 42) {
  const cleaned = String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim() || '이름 없는 참가자';
  if (cleaned.length <= max) return cleaned;
  let result = '';
  for (const char of cleaned) {
    if (result.length + char.length >= max) break;
    result += char;
  }
  return result + '…';
}

function safeName(value) {
  return shortLabel(value).replace(/[\\`*_~|<>@\[\]]/g, (symbol) =>
    String.fromCharCode(symbol.charCodeAt(0) + 0xfee0)
  );
}

function voiceRoster(guild, userId) {
  const channel = guild?.voiceStates.cache.get(userId)?.channel;
  if (!channel) return null;
  const members = [...channel.members.values()]
    .filter((member) => member.user && !member.user.bot)
    .map((member) => ({
      id: member.id,
      name: member.displayName,
      username: member.user.username
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ko') || a.id.localeCompare(b.id));
  return { channelId: channel.id, channelName: channel.name, members };
}

function pageOf(members, page) {
  return members.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
}

function setPageExclusions(preview, page, values) {
  const valid = new Set(pageOf(preview.members, page).map(({ id }) => id));
  if (values.some((id) => !valid.has(id))) return false;
  for (const id of valid) preview.excluded.delete(id);
  for (const id of values) preview.excluded.add(id);
  return true;
}

function addManualMembers(preview, raw) {
  const nameKey = (name) => name.trim().normalize('NFC').toLowerCase();
  const seen = new Set(preview.members.map(({ name }) => nameKey(name)));
  const names = [];
  let duplicates = 0;
  for (const name of raw.split(/[,\n]/).map((entry) => entry.trim()).filter(Boolean)) {
    const key = nameKey(name);
    if (seen.has(key)) {
      duplicates += 1;
    } else {
      seen.add(key);
      names.push(name);
    }
  }
  if (preview.members.length + names.length > MAX_PLAYERS) return { added: 0, duplicates, limit: true };
  const offset = preview.members.length;
  preview.members.push(...names.map((name, index) => ({
    id: 'manual-' + (offset + index), name, manual: true
  })));
  return { added: names.length, duplicates, limit: false };
}

function chosenMembers(preview, live) {
  if (live?.channelId !== preview.voiceChannelId) return null;
  const currentIds = new Set(live.members.map(({ id }) => id));
  const chosen = preview.members.filter(({ id }) => !preview.excluded.has(id));
  if (chosen.some(({ id, manual }) => !manual && !currentIds.has(id))) return null;
  return chosen;
}

function resultCard(teams, { rerolled = false, source = 'manual' } = {}) {
  const total = teams.reduce((sum, team) => sum + team.length, 0);
  const mode = source === 'manual' ? '팀 짜기' : '팀 셔플';
  const title = rerolled ? '🔀 ' + mode + ' · 다시 섞기' : '🎲 ' + mode + ' · 배정 결과';
  const sourceLabel = { manual: '직접 입력', voice: '음성 채널', mixed: '음성 채널 + 직접 추가' }[source];
  const description = '참가자 ' + total + '명 · ' + teams.length + '팀 · ' + sourceLabel;
  const fields = teams.flatMap((names, i) => {
    const label = COLORS[i] + ' 팀 ' + String.fromCharCode(65 + i) + ' · ' + names.length + '명';
    const lines = names.map((name) => '• ' + safeName(name));
    const groups = [];
    for (let offset = 0; offset < lines.length; offset += 20) {
      groups.push({
        name: offset ? label + ' (계속)' : label,
        value: lines.slice(offset, offset + 20).join('\n'),
        inline: teams.length < 5
      });
    }
    return groups;
  });
  return { title, description, color: rerolled ? 0x14b8a6 : 0x5865f2, fields };
}

function textFallback(card) {
  const sections = card.fields.map(({ name, value }) => '**' + name + '**\n' + value);
  const text = '**' + card.title + '**\n' + card.description + '\n\n' + sections.join('\n\n');
  if (text.length <= 2000) return text;
  return '**' + card.title + '**\n' + card.description
    + '\n전체 명단을 표시하려면 봇에 이 채널의 링크 임베드 권한을 허용해 주세요.';
}

module.exports = {
  MAX_PLAYERS, PAGE_SIZE, NO_MENTIONS, shortLabel, safeName, voiceRoster, pageOf,
  setPageExclusions, addManualMembers, chosenMembers, resultCard, textFallback
};
