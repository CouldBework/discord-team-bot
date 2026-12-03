const test = require('node:test');
const assert = require('node:assert/strict');
const { MessageFlags } = require('discord.js');
const { createTeamHandler } = require('../src/team-interactions');
const { commands } = require('../src/commands');
const { resultCard, safeName, MAX_PLAYERS } = require('../src/teams');
const { splitTeams } = require('../src/utils');

const owner = '100000000000000001';
const alice = '100000000000000002';
const bob = '100000000000000003';

function guild() {
  const channel = { id: 'voice', name: '내전', members: new Map() };
  for (const [id, name, bot] of [[owner, '진행자', false], [alice, '하늘', false], [bob, '바다', false], ['4', '자동봇', true]]) {
    channel.members.set(id, { id, displayName: name, user: { bot, username: 'user' + id } });
  }
  return { channel, voiceStates: { cache: new Map([[owner, { channel }]]) } };
}

const calls = (overrides = {}) => {
  const seen = [];
  const it = {
    id: '123456789', guildId: 'server', channelId: 'text', guild: guild(),
    user: { id: owner }, commandName: '팀셔플',
    options: { getString: () => null, getInteger: () => 2 },
    isChatInputCommand: () => true, isButton: () => false, isStringSelectMenu: () => false,
    reply: (payload) => seen.push(['reply', payload]),
    update: (payload) => seen.push(['update', payload]),
    followUp: (payload) => seen.push(['followUp', payload]),
    ...overrides
  };
  return { it, seen };
};
function component(customId, overrides = {}) {
  return calls({ customId, isChatInputCommand: () => false, isButton: () => true, ...overrides });
}
const jsons = (payload) => payload.components.map((row) => row.toJSON());

test('both slash commands are guild-only and expose distinct options', () => {
  const [manual, voice] = commands.map((command) => command.toJSON());
  assert.equal(manual.name, '팀짜기');
  assert.equal(voice.name, '팀셔플');
  for (const command of [manual, voice]) assert.deepEqual(command.contexts, [0]);
  assert.deepEqual(manual.options.map(({ name, required }) => [name, Boolean(required)]), [['멤버', true], ['팀수', true]]);
  assert.deepEqual(voice.options.map(({ name, required }) => [name, Boolean(required)]), [['팀수', true]]);
});

test('manual command without names cannot silently switch to voice mode', async () => {
  const handler = createTeamHandler({ rerollTtlMs: 1000 });
  const manual = calls({ commandName: '팀짜기' });
  await handler.handle(manual.it);
  assert.equal(manual.seen[0][1].flags, MessageFlags.Ephemeral);
  assert.match(manual.seen[0][1].content, /멤버 칸.*\/팀셔플/);
  assert.equal(manual.seen[0][1].components, undefined);
});

test('manual input replies with a public card and an owner-only reroll', async () => {
  const handler = createTeamHandler({ rerollTtlMs: 1000 });
  const manual = calls({ commandName: '팀짜기', options: { getString: () => '가, 나\n 다, 가', getInteger: () => 2 } });
  await handler.handle(manual.it);
  const result = manual.seen[0][1];
  assert.match(result.embeds[0].title, /팀 짜기/);
  assert.match(result.embeds[0].description, /참가자 3명 · 2팀 · 직접 입력/);
  assert.deepEqual(result.allowedMentions.parse, []);
  const id = jsons(result)[0].components[0].custom_id;
  const wrongUser = component(id, { user: { id: alice } });
  await handler.handle(wrongUser.it);
  assert.equal(wrongUser.seen[0][1].flags, MessageFlags.Ephemeral);
  const wrongServer = component(id, { guildId: 'other' });
  await handler.handle(wrongServer.it);
  assert.equal(wrongServer.seen[0][0], 'reply');
  const reroll = component(id);
  await handler.handle(reroll.it);
  assert.match(reroll.seen[0][1].embeds[0].title, /다시 섞기/);
});

test('voice preview is private, omits bots, supports exclusions and posts one public result on confirmation', async () => {
  const handler = createTeamHandler({ rerollTtlMs: 1000 });
  const voice = calls({ options: { getInteger: () => 2, getString: () => assert.fail('voice must not read manual names') } });
  await handler.handle(voice.it);
  const preview = voice.seen[0][1];
  assert.equal(preview.flags, MessageFlags.Ephemeral);
  assert.match(preview.content, /3명/);
  assert.doesNotMatch(preview.content, /자동봇/);
  const menu = jsons(preview)[0].components[0];
  assert.equal(menu.min_values, 0);
  const exclude = component(menu.custom_id, { values: [bob], isButton: () => false, isStringSelectMenu: () => true });
  await handler.handle(exclude.it);
  assert.match(exclude.seen[0][1].content, /제외 1명/);
  const confirmId = jsons(exclude.seen[0][1])[1].components[0].custom_id;
  const confirm = component(confirmId);
  await Promise.all([handler.handle(confirm.it), handler.handle(component(confirmId).it)]);
  assert.deepEqual(confirm.seen.map(([type]) => type), ['update', 'followUp']);
  const posted = confirm.seen[1][1];
  assert.equal(posted.flags, undefined);
  assert.match(posted.embeds[0].title, /팀 셔플/);
  assert.match(posted.embeds[0].description, /참가자 2명 · 2팀 · 음성 채널/);
  assert.doesNotMatch(JSON.stringify(posted.embeds), /바다/);
});

test('no channel, expired preview and departed participants never post results', async () => {
  let time = 0;
  const handler = createTeamHandler({ rerollTtlMs: 1000, now: () => time });
  const noChannel = calls({ guild: { voiceStates: { cache: new Map() } } });
  await handler.handle(noChannel.it);
  assert.match(noChannel.seen[0][1].content, /음성 채널에 먼저/);
  const voice = calls();
  await handler.handle(voice.it);
  const confirmId = jsons(voice.seen[0][1])[1].components[0].custom_id;
  voice.it.guild.channel.members.delete(alice);
  const leave = component(confirmId, { guild: voice.it.guild });
  await handler.handle(leave.it);
  assert.deepEqual(leave.seen.map(([type]) => type), ['update']);
  assert.match(leave.seen[0][1].content, /나갔거나/);
  const another = calls();
  await handler.handle(another.it);
  time += 5 * 60 * 1000;
  const expired = component(confirmId);
  await handler.handle(expired.it);
  assert.match(expired.seen[0][1].content, /만료/);
});

test('pagination keeps exclusions on other pages and preserves duplicate voice display names', async () => {
  const handler = createTeamHandler({ rerollTtlMs: 1000 });
  const voice = calls();
  voice.it.guild.channel.members.delete('4');
  const duplicates = ['200000000000000010', '200000000000000011'];
  for (let i = 0; i < 21; i++) {
    const id = String(200000000000000000n + BigInt(i));
    voice.it.guild.channel.members.set(id, {
      id, displayName: duplicates.includes(id) ? '같은별명' : '참가자' + i,
      user: { bot: false, username: 'u' + i }
    });
  }
  await handler.handle(voice.it);
  const preview = jsons(voice.seen[0][1]);
  assert.equal(preview[0].components[0].options.length, 20);
  const chosen = preview[0].components[0].options.find(({ value }) => !duplicates.includes(value)).value;
  const skip = component(preview[0].components[0].custom_id, { values: [chosen], isButton: () => false, isStringSelectMenu: () => true });
  await handler.handle(skip.it);
  const next = component(preview[1].components[1].custom_id);
  await handler.handle(next.it);
  assert.match(next.seen[0][1].content, /제외 1명 · 2\/2쪽/);
  const confirm = component(jsons(next.seen[0][1])[1].components[2].custom_id, { guild: voice.it.guild });
  await handler.handle(confirm.it);
  const result = confirm.seen[1][1].embeds[0];
  assert.match(result.description, /참가자 23명/);
  assert.equal((JSON.stringify(result).match(/같은별명/g) || []).length, 2);
});

test('large cards stay inside Discord limits, names cannot ping, and missing embed permission falls back to text', async () => {
  const names = Array.from({ length: MAX_PLAYERS }, (_, i) => '@everyone ' + '🤖'.repeat(70) + i);
  for (const n of [2, 3, 10]) {
    const teams = splitTeams(names, n);
    assert.ok(Math.max(...teams.map(t => t.length)) - Math.min(...teams.map(t => t.length)) <= 1);
    const card = resultCard(teams);
    assert.ok(card.fields.length <= 25);
    assert.ok(card.fields.every(f => f.value.length <= 1024));
    assert.ok(card.title.length + card.description.length + card.fields.reduce((n, f) => n + f.name.length + f.value.length, 0) <= 6000);
  }
  assert.doesNotMatch(safeName('@everyone <@123> **name**'), /@|\*/);
  const handler = createTeamHandler({ rerollTtlMs: 1000 });
  const request = calls({ commandName: '팀짜기', appPermissions: { has: () => false }, options: { getString: () => '가,나', getInteger: () => 2 } });
  await handler.handle(request.it);
  assert.equal(request.seen[0][1].embeds.length, 0);
  assert.match(request.seen[0][1].content, /팀 짜기/);
});

function modalSubmit(customId, names, overrides = {}) {
  return calls({
    customId, isChatInputCommand: () => false, isModalSubmit: () => true, isFromMessage: () => true,
    fields: { getTextInputValue: (key) => { assert.equal(key, 'names'); return names; } },
    ...overrides
  });
}
function control(payload, label) {
  return jsons(payload).flatMap((row) => row.components).find((button) => button.label === label);
}

test('one voice participant can open the add modal and form teams with offline names', async () => {
  const handler = createTeamHandler({ rerollTtlMs: 1000 });
  const voice = calls();
  voice.it.guild.channel.members.delete(alice);
  voice.it.guild.channel.members.delete(bob);
  await handler.handle(voice.it);
  const preview = voice.seen[0][1];
  assert.equal(preview.flags, MessageFlags.Ephemeral);
  assert.equal(control(preview, '팀 나누기').disabled, true);
  assert.match(preview.content, /1명이 더 필요/);

  const add = component(control(preview, '참가자 추가').custom_id);
  let modal;
  add.it.showModal = (value) => { modal = value.toJSON(); };
  await handler.handle(add.it);
  assert.equal(modal.title, '참가자 추가');
  assert.equal(modal.components[0].type, 18);
  assert.equal(modal.components[0].component.custom_id, 'names');

  const outsider = modalSubmit(modal.custom_id, '외부인', { user: { id: alice } });
  await handler.handle(outsider.it);
  assert.equal(outsider.seen[0][1].flags, MessageFlags.Ephemeral);

  const submitted = modalSubmit(modal.custom_id, '하늘, 진행자\n바다, 하늘');
  await handler.handle(submitted.it);
  const [update, merged] = submitted.seen[0];
  assert.equal(update, 'update');
  assert.match(merged.content, /3명 \/ 2팀/);
  assert.match(merged.content, /하늘 \(직접 추가\)/);
  assert.match(merged.content, /2명을 추가.*중복 이름 2개/);
  assert.equal(control(merged, '팀 나누기').disabled, false);
  const menu = jsons(merged)[0].components[0];
  const sky = menu.options.find(({ label }) => label === '하늘');
  const exclude = component(menu.custom_id, {
    values: [sky.value], isButton: () => false, isStringSelectMenu: () => true
  });
  await handler.handle(exclude.it);
  const confirm = component(control(exclude.seen[0][1], '팀 나누기').custom_id, { guild: voice.it.guild });
  await handler.handle(confirm.it);
  const card = confirm.seen[1][1].embeds[0];
  assert.match(card.description, /참가자 2명 · 2팀 · 음성 채널 \+ 직접 추가/);
  assert.match(JSON.stringify(card), /바다/);
  assert.doesNotMatch(JSON.stringify(card), /하늘/);
});

test('oversized addition is rejected without changing the preview; duplicate-only inputs leave it usable', async () => {
  const handler = createTeamHandler({ rerollTtlMs: 1000 });
  const voice = calls();
  await handler.handle(voice.it);
  const id = 'ts:add-submit:' + voice.it.id;
  const duplicate = modalSubmit(id, '진행자, 하늘');
  await handler.handle(duplicate.it);
  assert.match(duplicate.seen[0][1].content, /이미 명단/);
  const oversize = modalSubmit(id, Array.from({ length: 58 }, (_, i) => '추가' + i).join(','));
  await handler.handle(oversize.it);
  assert.match(oversize.seen[0][1].content, /최대 57명을 더/);
  const retry = modalSubmit(id, '서늘');
  await handler.handle(retry.it);
  assert.match(retry.seen[0][1].content, /4명 \/ 2팀/);
  assert.doesNotMatch(retry.seen[0][1].content, /추가0/);
});
