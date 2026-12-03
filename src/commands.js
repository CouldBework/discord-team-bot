const { InteractionContextType, SlashCommandBuilder } = require('discord.js');

const teamCount = (option) => option
  .setName('팀수')
  .setDescription('나눌 팀 수 (2~10)')
  .setRequired(true)
  .setMinValue(2)
  .setMaxValue(10);

const manualCommand = new SlashCommandBuilder()
  .setName('팀짜기')
  .setDescription('팀 짜기: 직접 입력한 참가자 명단을 랜덤으로 나눕니다.')
  .setContexts(InteractionContextType.Guild)
  .addStringOption((option) => option
    .setName('멤버')
    .setDescription('참가자 이름을 쉼표 또는 줄바꿈으로 구분해 입력하세요.')
    .setRequired(true)
    .setMaxLength(3000)
  )
  .addIntegerOption(teamCount);

const voiceCommand = new SlashCommandBuilder()
  .setName('팀셔플')
  .setDescription('팀 셔플: 현재 음성 채널에서 참가자를 불러와 추가·제외한 뒤 팀을 나눕니다.')
  .setContexts(InteractionContextType.Guild)
  .addIntegerOption(teamCount);

module.exports = { commands: [manualCommand, voiceCommand] };
