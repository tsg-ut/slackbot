import dayjs from 'dayjs';
import sample from 'lodash/sample.js';
import {get, increment, set} from '../achievements/index.js';
import {getAllTSGMembers} from '../lib/slackUtils';
import State from '../lib/state';
import {formatClockTime, localTime} from '../lib/localTime';
import type {SlackInterface} from '../lib/slack';
import {aliasIcon, initAliases, type Alias} from './alias';

const videos = [
	{icon_emoji: ':cure_answer_and_cure_mystique:', text: 'https://www.youtube.com/watch?v=ANZ2qYtKdMA'},
	{icon_emoji: ':cure_eclair:', text: 'https://www.youtube.com/watch?v=QwExFKxU5ok'},
	{icon_emoji: ':cure_arcana:', text: 'https://www.youtube.com/watch?v=l-PoXgn2kCk'},
	{icon_emoji: ':cure_arcana_shadow:', text: 'https://www.youtube.com/watch?v=jx91h6qKR6U'},
];

interface WakeupState {
	precureVideos: Record<string, string[]>;
	aliases: Alias[];
	mornings: {user: string; ts: string; channel: string; isPublic: boolean}[];
}

export async function initWakeup(slack: SlackInterface, morningEnabled: (user: string) => boolean) {
	const state = await State.init<WakeupState>('sushi-bot-wakeup', {aliases: [], mornings: [], precureVideos: {}});
	const aliases = initAliases(slack, state.aliases);
	const cutoff = () => Date.now() / 1000 - 86400;

	function record(user: string, ts: string, channel: string, isPublic: boolean) {
		const since = cutoff();
		if (!user || !(Number(ts) >= since)) {
			return;
		}
		const recent = state.mornings.filter((entry) => Number(entry.ts) >= since);
		if (!recent.some((entry) => entry.channel === channel && entry.ts === ts)) {
			state.mornings = [...recent, {user, ts, channel, isPublic}];
		}
	}

	async function clockReply(name: string, requester: string) {
		if (name === 'c' || name === 'caphosra') {
			return null;
		}
		const alias = aliases.find(name);
		if (!alias) {
			return null;
		}
		const zone = alias.zone ?? (await getAllTSGMembers()).find((member) => member.id === alias.user)?.tz;
		if (!zone) {
			return {text: 'Slack のプロフィールでタイムゾーンを設定してください。'};
		}
		const {text, now} = localTime('city' in alias ? alias.city : name, zone);
		if ('city' in alias) {
			// Keep the previous better-custom-response history for "It Works!".
			const key = `bcr-${name}time-last-time`;
			const previous = await get(requester, key);
			const current = now.format('YYYY-MM-DD HH:mm:ss');
			if (typeof previous === 'string' && current < previous) {
				await increment(requester, 'bcr-time-display-rewind');
			}
			await set(requester, key, current);
		}
		return {
			text,
			username: `${name}time`,
			icon_emoji: await aliasIcon(alias) ?? ':clock3:',
		};
	}

	async function respond(command: string, channel: string, requester: string) {
		const match = /^(\S+)\s+wakeuptime$/.exec(command);
		if (!match) {
			const clock = /^(\S+)time$/.exec(command);
			if (clock) {
				return clockReply(clock[1], requester);
			}
			return /^alias(?:\s|$)/.test(command) ? {...await aliases.command(command), mrkdwn: false, link_names: false} : null;
		}
		const name = match[1];
		const alias = aliases.find(name);
		if (!alias?.user) {
			return null;
		}
		const icon = await aliasIcon(alias);
		const label = icon ?? name;
		const sender = {username: `${name}wakeuptime`, icon_emoji: icon ?? ':clock3:'};
		if (!morningEnabled(alias.user)) {
			return {...sender, text: `${label} の起床時刻の記録･表示は無効です。`};
		}
		const since = cutoff();
		const times = state.mornings.filter((entry) => entry.user === alias.user &&
			(entry.channel === channel || entry.isPublic) &&
			Number(entry.ts) >= since).map((entry) => Number(entry.ts));
		if (!times.length) {
			return {...sender, text: label + ' will not see the sun today'};
		}
		const count = times.length > 1 ? '\n(' + times.length + '度寝)' : '';
		const latest = dayjs.unix(Math.max(...times)).tz('Asia/Tokyo');
		return {...sender, text: `今日の ${label} の起床時刻は\n${formatClockTime(latest)}\nだよ${count}`};
	}

	async function sendPrecure(user: string, channel: string, threadTs?: string) {
		const video = sample(videos);
		const result = await slack.webClient.chat.postMessage({channel, thread_ts: threadTs, ...video});
		if (!result.ok) {
			return;
		}
		const received = state.precureVideos[user] ?? [];
		if (!received.includes(video.text)) {
			state.precureVideos[user] = [...received, video.text];
			await set(user, 'precure-wakeuptime-video-count', received.length + 1);
		}
	}

	return {record, respond, sendPrecure};
}
