// Based on https://github.com/ut-ap2021/ap2021bot/blob/main/src/adventar/index.ts

import axios from 'axios';
import { stripIndent } from 'common-tags';
import logger from '../lib/logger';
import type { SlackInterface } from '../lib/slack';
import State from '../lib/state';
import {
  AdventarCalendarSnapshot,
  fetchAdventarSnapshot,
} from './fetch';

const log = logger.child({ bot: 'adventar' });

// Titles and user names come from an external site, so they must not be able to
// inject mentions or links into messages
const escapeText = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const formatCalendarLink = ({ pageID, title }: AdventarCalendarSnapshot) =>
  `『<https://adventar.org/calendars/${pageID}|*${escapeText(title)}*>』`;

const adventar = async ({
  eventClient,
  webClient: slack,
}: SlackInterface): Promise<void> => {
  const postMessage = (text: string, unfurl_links = false) => {
    slack.chat
      .postMessage({
        text,
        channel: process.env.CHANNEL_SANDBOX as string,
        username: 'Advent Calendar',
        icon_emoji: 'calendar',
        unfurl_links,
      })
      .catch(error => {
        log.error('Failed to post message', error);
      });
  };

  const state = await State.init<{ calendars: AdventarCalendarSnapshot[] }>(
    'adventar',
    { calendars: [] }
  );

  const notifyAdventarCalendarsUpdate = async () => {
    state.calendars.forEach(async (ss: AdventarCalendarSnapshot, index: number) => {
      let ssNew: AdventarCalendarSnapshot;
      try {
        ssNew = await fetchAdventarSnapshot(ss.pageID);
      } catch (error) {
        log.error(`Failed to fetch calendar ${ss.pageID}`, error);
        return;
      }
      for (let i = 1; i <= 25; i++) {
        if (!ss.entryList[i] && ssNew.entryList[i]) {
          postMessage(
            `${formatCalendarLink(ss)}の${i}日目に *${escapeText(ssNew.entryList[i]?.user.name ?? '')}* さんが登録したよ :pro::tensai::100::yatta-:`
          );
        }
        if (ss.entryList[i] && !ssNew.entryList[i]) {
          postMessage(
            `${formatCalendarLink(ss)}の${i}日目の登録がキャンセルされたよ :cry:`
          );
        }
        if (
          (!ss.entryList[i] || !ss.entryList[i]?.articleURI) &&
          ssNew.entryList[i] &&
          ssNew.entryList[i]?.articleURI
        ) {
          postMessage(
            stripIndent`
            ${formatCalendarLink(ss)}の${i}日目の *${escapeText(ssNew.entryList[i]?.user.name ?? '')}* さんの記事が公開されたよ :tada::iihanashi::essential-information:
            <${ssNew.entryList[i]?.articleURI}>`,
            true
          );
        }
        if (
          ss.entryList[i] &&
          ss.entryList[i]?.articleURI &&
          (!ssNew.entryList[i] || !ssNew.entryList[i]?.articleURI)
        ) {
          postMessage(
            stripIndent`
            ${formatCalendarLink(ss)}の${i}日目の記事の公開が取り下げられたよ :cry:`
          );
        }
      }
      state.calendars[index].entryList = ssNew.entryList;
    });
  };

  setInterval(notifyAdventarCalendarsUpdate, 60 * 1000);

  eventClient.on('message', async message => {
    if (message.channel !== process.env.CHANNEL_SANDBOX) {
      return;
    }
    if (
      message.subtype === 'bot_message' ||
      message.subtype === 'slackbot_response'
    ) {
      return;
    }
    if (!message.text) {
      return;
    }

    // アドカレ登録
    if (
      message.text.match(
        /^@advent\sregister\s<https:\/\/adventar\.org\/calendars\/(\d+)(\|.*)?>$/
      )
    ) {
      const pageID = parseInt(
        message.text.match(
          /^@advent\sregister\s<https:\/\/adventar\.org\/calendars\/(\d+)(\|.*)?>$/
        )[1]
      );
      if (state.calendars.some(ss => ss.pageID === pageID)) {
        postMessage(
          'そのアドベントカレンダーはすでに登録されているよ :yosasou:'
        );
        return;
      } else {
        try {
          const ss = await fetchAdventarSnapshot(pageID);
          const date = new Date();
          date.setHours(date.getUTCHours() + 9);
          if (ss.year < date.getFullYear()) {
            postMessage('終了したアドベントカレンダーは登録できないよ :cry:');
            return;
          } else {
            state.calendars.push(ss);
            postMessage(
              `${formatCalendarLink(ss)}を登録したよ :waiwai:`,
              true
            );
          }
        } catch (error) {
          log.error(`Failed to register calendar ${pageID}`, error);
          const url = `<https://adventar.org/calendars/${pageID}>`;
          const reason =
            axios.isAxiosError(error) && error.response?.status === 404
              ? `${url} は存在しない可能性があります`
              : `${url} の取得か解析に失敗しました`;
          postMessage(`:cry:読み込みエラー\n${reason}`);
          return;
        }
      }
    }

    // アドカレ一覧
    if (message.text.match(/^@advent list$/)) {
      let adventsStr = '登録されたアドカレ：\n';
      if (state.calendars.length > 0) {
        state.calendars.forEach((ss: AdventarCalendarSnapshot) => {
          adventsStr += `- ${formatCalendarLink(ss)}\n`;
        });
      } else {
        adventsStr += '該当なし\n';
      }
      postMessage(adventsStr);
    }
  });
};

export default adventar;
