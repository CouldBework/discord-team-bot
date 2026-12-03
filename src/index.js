const { Client, Events, GatewayIntentBits, MessageFlags, REST, Routes } = require('discord.js');
const { commands } = require('./commands');
const { loadEnv } = require('./config/env');
const { getExpiryMs } = require('./utils');
const { createTeamHandler } = require('./team-interactions');

const env = loadEnv();
const team = createTeamHandler({ rerollTtlMs: getExpiryMs(env.rerollTtlMinutes) });
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });

client.once(Events.ClientReady, async (readyClient) => {
  console.log('로그인됨: ' + readyClient.user.tag);
  console.log('팀셔플 시작: 직접 입력과 음성 채널 명령어 분리');
  setInterval(team.cleanup, 60 * 1000).unref();
  if (env.displayName && readyClient.user.username !== env.displayName) {
    try {
      const updated = await readyClient.user.setUsername(env.displayName);
      console.log('Discord 봇 이름 변경 완료: ' + updated.username);
    } catch (error) {
      console.warn('Discord 봇 이름 변경 실패:', error?.code ?? error?.name);
    }
  }
  if (!env.registerCommandsOnBoot) return;
  try {
    const rest = new REST({ version: '10' }).setToken(env.token);
    const body = commands.map((command) => command.toJSON());
    if (env.commandScope === 'global') {
      await rest.put(Routes.applicationCommands(env.clientId), { body });
      console.log('부팅 시 전역 명령어 등록 완료: ' + body.map((command) => '/' + command.name).join(', '));
      // The original server may have an older guild-scoped /팀짜기 that shadows the global command.
      if (env.targetGuildId) {
        try {
          const old = await rest.get(Routes.applicationGuildCommands(env.clientId, env.targetGuildId));
          const legacy = old.find((command) => command.type === 1 && command.name === '팀짜기');
          if (legacy) {
            await rest.delete(Routes.applicationGuildCommand(env.clientId, env.targetGuildId, legacy.id));
            console.log('기존 서버의 /팀짜기 중복 등록 정리 완료');
          }
        } catch (error) {
          console.warn('기존 서버의 명령어 정리 실패:', error?.code ?? error?.name);
        }
      }
    } else {
      await rest.put(Routes.applicationGuildCommands(env.clientId, env.targetGuildId), { body });
      console.log('부팅 시 길드 명령어 등록 완료');
    }
  } catch (error) {
    console.error('명령어 자동 등록 실패:', error?.code ?? error?.name);
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    await team.handle(interaction);
  } catch (error) {
    // Do not log payloads: they may contain the names entered by users.
    console.error('인터랙션 처리 중 오류:', error?.code ?? error?.name);
    if (!interaction.isRepliable()) return;
    const payload = { content: '팀을 나누지 못했어요. 채널 권한을 확인하거나 /팀짜기를 다시 실행해 주세요.', flags: MessageFlags.Ephemeral };
    if (interaction.deferred || interaction.replied) await interaction.followUp(payload).catch(() => {});
    else await interaction.reply(payload).catch(() => {});
  }
});

client.login(env.token).catch((error) => {
  console.error('로그인 실패:', error?.code ?? error?.name);
  process.exit(1);
});
