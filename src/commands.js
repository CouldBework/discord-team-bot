const { InteractionContextType, SlashCommandBuilder } = require('discord.js');

const splitTeamsCommand = new SlashCommandBuilder()
  .setName('팀짜기')
  .setDescription('팀셔플: 직접 입력한 명단이나 현재 음성 채널 참가자를 랜덤으로 나눕니다.')
  .setContexts(InteractionContextType.Guild)
  .addIntegerOption((option) =>
    option
      .setName('팀수')
      .setDescription('나눌 팀 수 (2~10)')
      .setRequired(true)
      .setMinValue(2)
      .setMaxValue(10)
  )
  .addStringOption((option) =>
    option
      .setName('멤버')
      .setDescription('쉼표 또는 줄바꿈으로 명단 입력. 비우면 현재 음성 채널에서 불러와요.')
      .setMaxLength(3000)
  );

module.exports = { commands: [splitTeamsCommand] };
