import schedule from 'node-schedule';
import {sortBy} from 'lodash';
import moment from 'moment';
import {unlock, increment, get, set} from '../achievements/index.js';
import type {SlackInterface} from '../lib/slack';
import {scoreTimeOfDay, getReactionName, timeOfDayDefinitions} from './time-scoring';

import State from '../lib/state';
import logger from '../lib/logger';
import {initSettings, type ReactionCategory} from './settings';
import {normalizeClockCommand} from './alias';
import {initWakeup} from './wakeup';

interface CounterStateObj {
	data: {[index: string]: number};
}

class Counter {
	name: string;
	state: CounterStateObj;
	_state: Promise<CounterStateObj>; // FIXME! DELETEME!

	static async init(name: string) {
		const instance = new Counter(name);
		instance.state = await instance._state;
		return instance;
	}

	private constructor(name: string) {
		this.name = name;
		this._state = State.init(`sushi-bot-counter-${name}`, {data: {}});
	}

	add(key: string, cnt: number = 1) {
		this.state.data[key] = (this.state.data[key] || 0) + cnt;
	}

	max(key: string, value: number) {
		if (this.state.data[key]) {
			this.state.data[key] = Math.max(value, this.state.data[key]);
		} else {
			this.state.data[key] = value;
		}
	}

	clear() {
		this.state.data = {};
	}

	entries() : Array<[string, number]> {
		const keys = Array.from(Object.keys(this.state.data));
		const sortedKeys = sortBy(keys, (key: string) => this.state.data[key]).reverse();
		return sortedKeys.map((key: string) => [key, this.state.data[key]]);
	}
}

function count(haystack: string, needle: string) {
	return haystack.split(needle).length - 1;
}

function numToEmoji(num: number) {
	switch(num) {
		case 0:
			return 'zero';
		case 1:
			return 'one';
		case 2:
			return 'two';
		case 3:
			return 'three';
		case 4:
			return 'four';
		case 5:
			return 'five';
		case 6:
			return 'six';
		case 7:
			return 'seven';
		case 8:
			return 'eight';
		case 9:
			return 'nine';
		case 10:
			return 'keycap_ten';
		default:
			return 'vsonline';
	}
}

export default async function (clients: SlackInterface) {
	const {eventClient, webClient: slack} = clients;
	const [
		sushiCounter,
		suspendCounter,
		dailyAsaCounter,
		weeklyAsaCounter,
		dailyexerciseCounter,
		exerciseCounter,
		kasuCounter,
		settings,
	] = await Promise.all([
		Counter.init('sushi'),
		Counter.init('suspend'),
		Counter.init('dailyAsa'),
		Counter.init('asa'),
		Counter.init('dailyexercise'),
		Counter.init('exercise'),
		Counter.init('kasu'),
		initSettings(clients),
	]);
	const wakeup = await initWakeup(clients, (user) => settings.enabled(user, 'time'));

	eventClient.on('message', async (message) => {
		// when a message is changed (eg. link preview is loaded),
		// this event is fired with message = {
		// 	type: 'message', subtype: 'message_changed', channel: ..,
		// 	message: .., ..
		// }
		const isChanged = message.subtype === 'message_changed';
		const { channel, text, user, ts: timestamp, attachments } =
			isChanged ? { ...message, ...message.message } as any : message;
		if (!text) {
			return;
		}
		if (message.subtype === undefined && user && !message.bot_id && text.trim() === 'sushi-bot setting') {
			await settings.show(channel, user);
			return;
		}
		const command = normalizeClockCommand(text.trim());
		const canRespond = message.subtype === undefined || message.subtype === 'thread_broadcast';
		if (canRespond && user && !message.bot_id && /^(?:alias(?:\s|$)|\S+\s+wakeuptime$|\S+time$)/.test(command)) {
			if (/^precure\s+wakeuptime$/i.test(command)) {
				await wakeup.sendPrecure(user, channel, message.thread_ts);
				return;
			}
			const reply = await wakeup.respond(command, channel, user);
			if (reply) {
				await slack.chat.postMessage({
					channel, thread_ts: message.thread_ts, reply_broadcast: message.subtype === 'thread_broadcast', ...reply,
				});
			}
			return;
		}
		if (channel.startsWith('D')) {
			const postDM = (text: string) => (
				slack.chat.postMessage({
					channel,
					text,
					username: 'sushi-bot',
					// eslint-disable-next-line camelcase
					icon_emoji: ':sushi:',
				})
			);

			const tokens = text.trim().split(/\s+/);

			if (tokens[0] === '寿司ランキング' && tokens[1] === '確認') {
				let currentRank = 1;
				for (let entry of sushiCounter.entries()) {
					if (entry[0] === user) {
						return postDM(`あなたのすし数は${entry[1]}個、現在の順位は${currentRank}位`);
					}
					currentRank++;
				}
			}

			if (tokens[0] === '凍結ランキング' && tokens[1] === '確認') {
				let currentRank = 1;
				for (let entry of suspendCounter.entries()) {
					if (entry[0] === user) {
						return postDM(`あなたの凍結回数は${entry[1]}回、現在の順位は${currentRank}位`);
					}
					currentRank++;
				}
			}

			if (tokens[0] === '起床ランキング' && tokens[1] === '確認') {
				const total = new Map(weeklyAsaCounter.entries());
				dailyAsaCounter.entries().map(([user, score]) => {
					if (!total.has(user)) {
						total.set(user, 0);
					}
					total.set(user, score + total.get(user));
				});
				const scores = Array.from(total.entries()).sort(([u1, s1], [u2, s2]) => s2 - s1);
				const index = scores.findIndex(([u, _]) => u === user);
				postDM(`あなたの起床点数は${scores[index][1]}点、現在の順位は${index + 1}位`);
			}

			if (tokens[0] === 'エクササイズランキング' && tokens[1] === '確認') {
				const total = new Map(exerciseCounter.entries());
				dailyexerciseCounter.entries().map(([user, score]) => {
					if (!total.has(user)) {
						total.set(user, 0);
					}
					total.set(user, score + total.get(user));
				});
				const scores = Array.from(total.entries()).sort(([u1, s1], [u2, s2]) => s2 - s1);
				const index = scores.findIndex(([u, _]) => u === user);
				postDM(`あなたのエクササイズ日数は${scores[index][1]}日、現在の順位は${index + 1}位`);
			}

			if (tokens[0] === 'カスランキング' && tokens[1] === '確認') {
				let currentRank = 1;
				for (let entry of kasuCounter.entries()) {
					if (entry[0] === user) {
						return postDM(`あなたのカス数は${entry[1]}回、現在の順位は${currentRank}位`);
					}
					currentRank++;
				}
			}
		}

		const texts = [text];
		if (attachments) {
			for (const attachment of attachments) {
				if (attachment.pretext) texts.push(attachment.pretext);
				if (attachment.text) texts.push(attachment.text);
				if (attachment.title) texts.push(attachment.title);
			}
		}
		const allText = texts.join('\n');

		async function react(category: ReactionCategory, ...names: string[]) {
			if (!settings.enabled(user, category)) {
				return;
			}
			for (const name of names) {
				try {
					await slack.reactions.add({name, channel, timestamp});
				} catch (error) {
					logger.warn(`sushi-bot: failed to add :${name}: (${error.message})`);
				}
			}
		}

		{
			const rtext = allText.
				replace(/[鮨鮓]/g, 'すし').
				replace(/(su|zu|[スズず寿壽])/gi, 'す').
				replace(/(sh?i|ci|[しシ司\u{0328}])/giu, 'し');
			const cnt = count(rtext, 'すし');

			if (cnt >= 1) {
				void react('sushi', 'sushi', ...(cnt >= 2 ? ['x', numToEmoji(cnt)] : []));

				if (channel.startsWith('C')) {
					sushiCounter.add(user, cnt);

					switch (true) {
						case cnt > 10:
							unlock(user, 'get-infinite-sushi');
							// fall through
						case cnt >= 2:
							unlock(user, 'get-multiple-sushi');
							// fall through
						case cnt >= 1:
							unlock(user, 'get-sushi');
					}

					if (moment().utcOffset(9).day() === 3) {
						unlock(user, 'wednesday-sushi');
					}
				}
			}
		}

		{
			const rtext = allText.
				replace(/(ca|(ke|け|ケ)(i|ぃ|い|ｨ|ィ|ｲ|イ|e|ぇ|え|ｪ|ェ|ｴ|エ|-|ー))(ki|ke|き|キ)/gi, 'ケーキ');

			if (rtext.includes("ケーキ")) {
				void react('cake', 'cake');
			}
		}

		{
			const chians = ["殺", "死", ":korosuzo:"];

			const cnt = chians.reduce((sum, cur) => sum + count(allText, cur), 0);

			if(cnt >= 1) {
				void react('freeze', 'no_good', 'shaved_ice', ...(cnt >= 2 ? ['x', numToEmoji(cnt)] : []));

				if (channel.startsWith('C')) {
					unlock(user, 'freezing');

					suspendCounter.add(user, cnt);
				}
			}
		}

		{
			const rtext = allText.
				replace(/akouryyy/gi, 'akkoury').
				replace(/akouryy/gi, '').
				replace(/kk/gi, 'k').
				replace(/rr/gi, 'r').
				replace(/y/gi, 'yy');

			if (rtext.includes("akouryy")) {
				void react('akouryy', 'no_good', 'akouryy');
			}
		}

		{
			const stars = ["欲し", "干し", "ほし", "星", "★", "☆"];
			for(const star of stars) {
				if (allText.includes(star)) {
					void react('grapes', 'grapes');
					break;
				}
			}
		}

		{
			const result = scoreTimeOfDay(allText);
			if (result !== null) {
				const reaction = getReactionName(result.score);

				if (result.scoreName === 'asa') {
					if (!isChanged && !message.bot_id && settings.enabled(user, 'time')) {
						wakeup.record(user, timestamp, channel, message.channel_type === 'channel');
					}
					if (reaction.score > 0) {
						unlock(user, 'asa');
					}
					if (reaction.score >= 80) {
						unlock(user, 'asa-over80');
					}
					if (reaction.score >= 100) {
						increment(user, 'asa-over100');
					}
					if (reaction.score >= 108) {
						increment(user, 'asa-over108');
					}
					dailyAsaCounter.max(user, reaction.score);
				}

				if (result.score >= 100 && channel.startsWith('C')) {
					const clearedZones = await get(user, 'sushi-bot-time-zone-cleared');
					const clearedArray = Array.isArray(clearedZones) ? clearedZones as string[] : [];
					if (!clearedArray.includes(result.scoreName)) {
						const newClearedZones = [...clearedArray, result.scoreName];
						await set(user, 'sushi-bot-time-zone-cleared', newClearedZones);
						const allScoreNames = timeOfDayDefinitions.map((d) => d.scoreName);
						if (allScoreNames.every((name) => newClearedZones.includes(name))) {
							unlock(user, 'sushi-bot-all-time-zones-100');
						}
					}
				}

				await react('time', reaction.name);
			}
		}

		{
			const kasu = 'カス';
			if (channel === process.env.CHANNEL_SANDBOX && allText.includes(kasu)) {
				void react('kasu', 'kasukasu_dance');
				kasuCounter.add(user);
			}
		}

		{
			if(allText.includes(":exercise-done:")||allText.includes(":kintore_houkoku:")){
				void react('exercise', 'erai', 'sugoi');
	
				if (channel.startsWith('C')) {
					unlock(user, 'first-exercise');
					
					dailyexerciseCounter.add(user, 1);
				}
			}
		}

		{
			if (allText.match(/twitter(?!\.com)/i)) {
				void react('twitter', 'x-logo');
			}
		}

		{
			if (allText.match(/\bx(?!\.com)\b/i)) {
				void react('twitter', 'twitter');
			}
		}
	});

	schedule.scheduleJob('0 19 * * *', async (date) => {
		dailyAsaCounter.entries().map(([user, score]) => {
			weeklyAsaCounter.add(user, score);
		});
		dailyAsaCounter.clear();
		dailyexerciseCounter.entries().map(([user, score]) => {
			exerciseCounter.add(user, 1);
			increment(user, 'exercise-cumulative');
		});
		dailyexerciseCounter.clear();

		// on Sundays
		if (date.getDay() === 0) {
			const {members} = await slack.users.list({});

			await slack.chat.postMessage({
				channel: process.env.CHANNEL_SANDBOX,
				username: 'sushi-bot',
				text: '今週の凍結ランキング',
				icon_emoji: ':shaved_ice:',
				attachments: suspendCounter.entries().map(([user, count], index) => {
					const member = members.find(({id}) => id === user);
					if (!member) {
						return null;
					}
					const name = member.profile.display_name || member.name;
					if (index === 0) {
						unlock(user, 'freezing-master');
					}

					return {
						author_name: `${index + 1}位: ${name} (${count}回)`,
						author_icon: member.profile.image_24,
					};
				}).filter((attachment) => attachment !== null),
			});

			suspendCounter.clear();

			await slack.chat.postMessage({
				channel: process.env.CHANNEL_SANDBOX,
				username: 'sushi-bot',
				text: '今週の寿司ランキング',
				icon_emoji: ':sushi:',
				attachments: sushiCounter.entries().map(([user, count], index) => {
					const member = members.find(({id}) => id === user);
					if (!member) {
						return null;
					}
					const name = member.profile.display_name || member.name;

					return {
						author_name: `${index + 1}位: ${name} (${count}回)`,
						author_icon: member.profile.image_24,
					};
				}).filter((attachment) => attachment !== null),
			});

			sushiCounter.clear();

			await slack.chat.postMessage({
				channel: process.env.CHANNEL_SANDBOX,
				username: 'sushi-bot',
				text: '今週の起床ランキング',
				icon_emoji: ':sunrise:',
				attachments: weeklyAsaCounter.entries().map(([user, count], index) => {
					const member = members.find(({id}) => id === user);
					if (!member) {
						return null;
					}
					const name = member.profile.display_name || member.name;
					if (index === 0 && weeklyAsaCounter.entries().filter(([, c]) => c === count).length === 1) {
						unlock(user, 'asa-master');
					}
					if (count <= 0) {
						unlock(user, 'asa-week-0');
					}
					if (count >= 720) {
						unlock(user, 'asa-week-720');
					}
					if (count >= 7 * 108) {
						unlock(user, 'asa-week-perfect');
					}
					if (count >= 100 && count <= 999 && count % 111 === 0) {
						increment(user, 'asa-week-repdigit');
					}
					if (count > 0 && (count & (count - 1)) === 0) {
						increment(user, 'asa-week-power-of-two');
					}
					if (count === 334) {
						increment(user, 'asa-week-334');
					}

					return {
						author_name: `${index + 1}位: ${name} (${count}点)`,
						author_icon: member.profile.image_24,
					};
				}).filter((attachment) => attachment !== null),
			});

			weeklyAsaCounter.clear();

			await slack.chat.postMessage({
				channel: process.env.CHANNEL_SANDBOX,
				username: 'exercise-bot',
				text: '今週のエクササイズランキング',
				icon_emoji: ':muscle:',
				attachments: exerciseCounter.entries().map(([user, count], index) => {
					const member = members.find(({id}) => id === user);
					if (!member) {
						return null;
					}
					const name = member.profile.display_name || member.name;
					if (count === 7) {
						unlock(user, 'everyday-exercise-week');
					}

					return {
						author_name: `${index + 1}位: ${name} (${count}日)`,
						author_icon: member.profile.image_24,
					};
				}).filter((attachment) => attachment !== null),
			});

			exerciseCounter.clear();

			await slack.chat.postMessage({
				channel: process.env.CHANNEL_SANDBOX,
				username: 'kasu',
				text: '今週のカスランキング',
				icon_emoji: ':kasu:',
				attachments: kasuCounter.entries().map(([user, count], index) => {
					const member = members.find(({id}) => id === user);
					if (!member) {
						return null;
					}
					const name = member.profile.display_name || member.name;

					return {
						author_name: `${index + 1}位: ${name} (${count}回)`,
						author_icon: member.profile.image_24,
					};
				}).filter((attachment) => attachment !== null),
			});

			kasuCounter.clear();
		}
	});
}
