import moment from 'moment';
import sample from 'lodash/sample.js';

import schedule, {Job, JobCallback} from 'node-schedule';
import {unlock, increment, get, set} from '../achievements';
import State from '../lib/state';
import {MockedStateInterface} from '../lib/__mocks__/state';
import sushi from './index.js';
import Slack from '../lib/slackMock';

vi.mock('lodash/sample.js', {spy: true});
vi.mock('../achievements');
vi.mock('moment');
vi.mock('../lib/state');
vi.mock('../lib/slackUtils', () => ({
	getAllTSGMembers: async () => [{name: 'alice', id: 'U00000000', tz: 'Asia/Tokyo'}],
	getEmojis: async () => ({al: 'url'}),
}));
vi.mock('node-schedule', () => ({
	default: {
		scheduleJob: vi.fn(),
	},
	scheduleJob: vi.fn(),
}));
vi.mock('fs-extra', () => ({
	mkdirp: vi.fn(),
	readFile: vi.fn(() => Promise.resolve(Buffer.from(''))),
	writeFile: vi.fn(),
	pathExists: vi.fn(() => Promise.resolve(false)),
}));

let slack: InstanceType<typeof Slack> = null;
let scheduleCallback: JobCallback | null = null;

describe('sushi-bot', async () => {
	const originalMoment = (await vi.importActual<{default: typeof import('moment')}>('moment')).default;

	beforeEach(async () => {
		vi.clearAllMocks();
		scheduleCallback = null;
		vi.mocked(schedule.scheduleJob).mockImplementation((rule, fn) => {
			scheduleCallback = fn;
			return {} as Job;
		});
		slack = new Slack();
		await sushi(slack);

		vi.mocked(moment).mockReturnValue(originalMoment('2023-01-01T00:00:00.000Z'));
	});

	describe('wakeuptime', () => {
		const send = async (text: string) => {
			const response = slack.waitForResponse();
			slack.postMessage(text);
			return response;
		};

		const saveAlias = (name: string, metadata = 'null', icon = '', zone = '') => {
			const [, submit] = slack.messageClient.viewSubmission.mock.calls.find(([id]) => id === 'sushi_bot_alias_editor');
			return submit({view: {
				private_metadata: metadata,
				state: {values: {
					user: {value: {selected_user: slack.fakeUser}},
					name: {value: {value: name}},
					emoji: {sushi_bot_alias_emoji: {selected_option: {value: icon || ':auto:'}}},
					zone: {sushi_bot_alias_zone: {selected_option: {value: zone || ':auto:'}}},
				}},
			}});
		};

		it('saves personal reaction choices and respects the target user’s morning setting', async () => {
			const prompt = slack.waitForEvent('chat.postEphemeral');
			slack.postMessage('sushi-bot setting');
			expect(await prompt).toMatchObject({user: slack.fakeUser, channel: slack.fakeChannel});
			const id = 'sushi_bot_reaction_settings';
			const [, open] = slack.messageClient.action.mock.calls.find(([options]) => options.actionId === id);
			const [, submit] = slack.messageClient.viewSubmission.mock.calls.find(([callback]) => callback === id);
			const user = {id: slack.fakeUser};
			vi.mocked(slack.webClient.views.open).mockResolvedValue({ok: true});
			await open({user, trigger_id: 'trigger'});
			const view = vi.mocked(slack.webClient.views.open).mock.calls[0][0].view;
			expect(view.blocks[0]).toMatchObject({element: {initial_options: expect.arrayContaining([
				{value: 'time', text: expect.anything()}, {value: 'sushi', text: expect.anything()},
			])}});
			const save = (values: string[]) => submit({user, view: {state: {values: {
				reactions: {enabled: {selected_options: values.map((value) => ({value}))}},
			}}}});
			await saveAlias('al');
			await save(['cake']);
			vi.mocked(slack.webClient.reactions.add).mockResolvedValue({ok: true});
			slack.postMessage('すしすし 死 カス ケーキ');
			slack.postMessage('よる');
			slack.postMessage('asa', {ts: String(Date.now() / 1000)});
			expect(slack.webClient.reactions.add).toHaveBeenCalledTimes(1);
			expect(slack.webClient.reactions.add).toHaveBeenCalledWith(expect.objectContaining({name: 'cake'}));
			slack.postMessage('すし', {user: 'UOTHER'});
			expect(slack.webClient.reactions.add).toHaveBeenCalledWith(expect.objectContaining({name: 'sushi'}));
			const reply = slack.waitForResponse();
			slack.postMessage('al wakeuptime', {user: 'UOTHER'});
			expect(await reply).toMatchObject({text: ':al: の起床時刻の記録･表示は無効です。'});
			await save(['time']);
			vi.mocked(slack.webClient.reactions.add).mockClear();
			slack.postMessage('よる');
			expect(slack.webClient.reactions.add).toHaveBeenCalledTimes(1);
			expect(await send('al wakeuptime')).toMatchObject({text: ':al: will not see the sun today'});
			slack.postMessage('あさ', {ts: String(Date.now() / 1000)});
			expect(await send('al wakeuptime')).toMatchObject({text: expect.stringContaining('起床時刻は')});
			await save([]);
			expect(await send('al wakeuptime')).toMatchObject({text: expect.stringContaining('無効')});
		});

		it('registers only via the form and lists aliases without mentions', async () => {
			await send('alias add alice al');
			expect(await send('alias list')).toMatchObject({text: expect.not.stringContaining('al -> alice')});
			await saveAlias('al');
			expect(await send('alias list')).toMatchObject({text: expect.stringContaining('al -> alice'), link_names: false});
			expect(await send('al wakeuptime')).toMatchObject({text: ':al: will not see the sun today'});
			await send('alias remove al');
			expect(await send('alias list')).toMatchObject({text: expect.not.stringContaining('al -> alice')});
		});

		it('ignores unregistered clock and wakeup commands', async () => {
			const [onMessage] = slack.eventClient.listeners('message');
			const webcall = vi.fn();
			slack.on('webcall', webcall);
			for (const text of ['altime', 'al wakeuptime', 'sushi wakeuptime']) {
				await onMessage({text, channel: slack.fakeChannel, user: slack.fakeUser});
			}
			expect(webcall).not.toHaveBeenCalled();
		});

		it('shows a command table only for alias help', async () => {
			const help = await send('alias help');
			expect(JSON.stringify(help)).not.toContain('alias add');
			expect(help).toMatchObject({
				blocks: [{type: 'table', rows: expect.arrayContaining([
					[{type: 'raw_text', text: 'alias list'}, {type: 'raw_text', text: '登録一覧を表示'}],
				])}],
			});
			expect(await send('alias unknown')).not.toHaveProperty('blocks');
		});

		it('opens the editor, validates changes and applies them to both commands', async () => {
			const prompt = await send('alias');
			expect(prompt).toMatchObject({blocks: [
				{elements: [expect.objectContaining({text: {type: 'plain_text', text: 'エイリアスを追加'}})]},
			]});
			const [, open] = slack.messageClient.action.mock.calls.find(([options]) => options.actionId === 'sushi_bot_alias_editor');
			vi.mocked(slack.webClient.views.open).mockResolvedValue({ok: true});
			const openEditor = async (name?: string) => {
				await open({trigger_id: 'trigger', actions: [{value: name}]});
				return vi.mocked(slack.webClient.views.open).mock.calls.at(-1)[0].view;
			};
			const [, search] = slack.messageClient.options.mock.calls[0];
			expect((await search({value: ':sunny:'})).options[1].value).toBe('sunny');
			expect((await search({value: 'al'})).options[1].value).toBe('al');
			expect((await search({value: ''})).options.length).toBeLessThanOrEqual(100);
			const [, searchZone] = slack.messageClient.options.mock.calls.find(([options]) => options.actionId === 'sushi_bot_alias_zone');
			expect(searchZone({value: 'new york'}).options[1].value).toBe('America/New_York');
			expect(searchZone({value: 'TOKYO'}).options[1].value).toBe('Asia/Tokyo');
			expect(searchZone({value: ''}).options).toHaveLength(100);
			const create = await openEditor();
			expect(await saveAlias('al', create.private_metadata, 'no-such-emoji', 'Bad/Zone')).toMatchObject({
				response_action: 'errors', errors: {emoji: expect.any(String), zone: expect.any(String)},
			});
			expect(await saveAlias('al', create.private_metadata, 'sunny', 'Europe/London')).toMatchObject({response_action: 'clear'});
			expect(await send('altime')).toMatchObject({icon_emoji: ':sunny:'});
			expect(await send('al wakeuptime')).toMatchObject({
				username: 'alwakeuptime', icon_emoji: ':sunny:', text: ':sunny: will not see the sun today',
			});
			expect(await send('alias edit al')).toMatchObject({blocks: [
				{elements: [expect.objectContaining({value: 'al'})]},
			]});
			const edit = await openEditor('al');
			expect(edit.blocks).toMatchObject([
				{element: {initial_user: slack.fakeUser}}, {element: {initial_value: 'al'}},
				{element: {initial_option: {value: 'sunny'}}}, {element: {initial_option: {value: 'Europe/London'}}},
			]);
			expect(await saveAlias('al', edit.private_metadata, '', '')).toMatchObject({response_action: 'clear'});
			expect(await saveAlias('al', edit.private_metadata, 'sunny', '')).toMatchObject({response_action: 'errors'});
			expect(await send('altime')).toMatchObject({icon_emoji: ':al:'});
			expect(await send('alias list')).toMatchObject({text: expect.stringContaining('al -> alice')});
		});

		it('uses the Slack timezone or a fixed timezone for alias clocks', async () => {
			vi.useFakeTimers();
			try {
				vi.setSystemTime(new Date('2026-07-01T00:15:00Z'));
				await saveAlias('al');
				expect(await send('altime')).toMatchObject({
					username: 'altime', icon_emoji: ':al:',
					text: '現在のalの時刻は\n*2026年 7月1日 水曜日 午前9時15分*\nだよ',
				});
				await saveAlias('london', 'null', '', 'Europe/London');
				expect(await send('londontime')).toMatchObject({text: expect.stringContaining('午前1時15分')});
				expect(await saveAlias('bad', 'null', '', 'Invalid/Zone')).toMatchObject({errors: {zone: expect.any(String)}});
				expect(await saveAlias('mora')).toHaveProperty('errors.name');
				const post = vi.fn();
				slack.on('chat.postMessage', post);
				const [onMessage] = slack.eventClient.listeners('message');
				for (const text of ['ctime', 'caphosratime', 'runtime']) {
					await onMessage({text, channel: slack.fakeChannel, user: slack.fakeUser});
				}
				expect(post).not.toHaveBeenCalled();
			} finally {
				vi.useRealTimers();
			}
		});

		it.each([
			['mora', 'ケンブリッジ', ':circled_moratorium08:', '2026-10-25T01:00:00Z'],
			['kcz', 'ボストン', ':kczclock:', '2026-11-01T06:00:00Z'],
		])('preserves %s clock history across the end of daylight saving time', async (name, city, icon, transition) => {
			vi.useFakeTimers();
			try {
				const key = `bcr-${name}time-last-time`;
				const date = transition.slice(0, 10);
				const [onMessage] = slack.eventClient.listeners('message');
				const request = (text: string) => onMessage({text, channel: slack.fakeChannel, user: slack.fakeUser});
				const post = vi.fn();
				slack.on('chat.postMessage', post);
				vi.setSystemTime(Date.parse(transition) - 1000);
				await request(`${name}time`);
				expect(post).toHaveBeenCalledWith(expect.objectContaining({
					username: `${name}time`, icon_emoji: icon, text: expect.stringContaining(city),
				}));
				expect(set).toHaveBeenCalledWith(slack.fakeUser, key, `${date} 01:59:59`);
				expect(increment).not.toHaveBeenCalled();
				vi.mocked(get).mockResolvedValueOnce(`${date} 01:59:59`);
				vi.setSystemTime(Date.parse(transition));
				await request(`${name}clock`);
				expect(get).toHaveBeenCalledWith(slack.fakeUser, key);
				expect(set).toHaveBeenCalledWith(slack.fakeUser, key, `${date} 01:00:00`);
				expect(increment).toHaveBeenCalledWith(slack.fakeUser, 'bcr-time-display-rewind');
				expect(post).toHaveBeenCalledTimes(2);
			} finally {
				vi.useRealTimers();
			}
		});

		it('lists built-ins and lets users link a wakeup account without overriding the clock', async () => {
			expect(await send('alias list')).toMatchObject({text: expect.stringMatching(/mora .*Europe\/London[\s\S]*kcz .*America\/New_York/)});
			expect(await send('alias remove kcz')).toMatchObject({text: expect.stringContaining('削除できません')});
			const [, open] = slack.messageClient.action.mock.calls.find(([options]) => options.actionId === 'sushi_bot_alias_editor');
			vi.mocked(slack.webClient.views.open).mockResolvedValue({ok: true});
			await open({trigger_id: 'trigger', actions: [{value: 'kcz'}]});
			const view = vi.mocked(slack.webClient.views.open).mock.calls[0][0].view;
			expect(await saveAlias('other', view.private_metadata, 'sunny', 'Asia/Tokyo')).toMatchObject({response_action: 'clear'});
			expect(await send('kcz wakeuptime')).toMatchObject({text: ':kczclock: will not see the sun today'});
			expect(await send('こおしいず時間')).toMatchObject({username: 'kcztime', text: expect.stringContaining('ボストン')});
			await open({trigger_id: 'trigger', actions: [{value: 'kcz'}]});
			const edit = vi.mocked(slack.webClient.views.open).mock.calls[1][0].view;
			expect(edit.blocks[1]).toMatchObject({element: {initial_user: slack.fakeUser}});
			const [, submit] = slack.messageClient.viewSubmission.mock.calls.find(([id]) => id === 'sushi_bot_alias_editor');
			await submit({view: {private_metadata: edit.private_metadata, state: {values: {
				user: {value: {selected_user: null}},
			}}}});
			expect(await send('alias list')).toMatchObject({text: expect.not.stringContaining('kcz -> alice')});
			expect(await send('kcztime')).toMatchObject({icon_emoji: ':kczclock:'});
		});

		it('keeps the wakeup time when the workspace lacks a score emoji', async () => {
			await saveAlias('al');
			vi.mocked(slack.webClient.reactions.add).mockRejectedValueOnce(new Error('invalid_name'));
			const [onMessage] = slack.eventClient.listeners('message');
			await onMessage({
				text: 'asa', channel: slack.fakeChannel, user: slack.fakeUser, ts: String(Date.now() / 1000),
			});
			expect(await send('al wakeuptime')).toMatchObject({text: expect.stringContaining('今日の :al: の起床時刻は')});
		});

		it('counts distinct morning posts in the last day and formats the latest in JST', async () => {
			const now = Date.parse('2026-12-18T01:00:00Z');
			const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
			try {
				for (const [text, seconds] of [['朝', 86401], ['asa', 86400], ['あさ', 60], ['あさ', 60], ['ひる', 1]] as const) {
					slack.postMessage(text, {ts: String(now / 1000 - seconds), channel_type: 'channel'});
				}
				await saveAlias('alice2');
				expect(await send('alice2 wakeuptime')).toMatchObject({
					username: 'alice2wakeuptime', icon_emoji: ':clock3:',
					text: '今日の alice2 の起床時刻は\n*2026年 12月18日 金曜日 午前9時59分*\nだよ\n(2度寝)',
				});
			} finally {
				clock.mockRestore();
			}
		});

		it('counts only distinct successfully delivered Precure videos per requester', async () => {
			const [onMessage] = slack.eventClient.listeners('message');
			const request = (index: number, user = slack.fakeUser) => {
				vi.mocked(sample).mockImplementationOnce((videos) => Object.values(videos)[index]);
				return onMessage({channel: slack.fakeChannel, user, text: 'Precure wakeuptime'});
			};
			vi.mocked(slack.webClient.chat.postMessage).mockResolvedValue({ok: true});
			vi.mocked(slack.webClient.chat.postMessage).mockResolvedValueOnce({ok: false});
			await request(3);
			expect(set).not.toHaveBeenCalled();
			await Promise.all([request(0), request(0), request(1)]);
			await request(2);
			await request(3, 'UOTHER');
			const counter = 'precure-wakeuptime-video-count';
			expect(set).toHaveBeenCalledWith('UOTHER', counter, 1);
			expect(set).not.toHaveBeenCalledWith(slack.fakeUser, counter, 4);
			await request(3);
			await request(1);
			expect(vi.mocked(set).mock.calls).toEqual([
				[slack.fakeUser, counter, 1], [slack.fakeUser, counter, 2],
				[slack.fakeUser, counter, 3], ['UOTHER', counter, 1], [slack.fakeUser, counter, 4],
			]);
		});

		it.each(['precure', 'Precure'])('prioritizes the video and uses its matching icon for %s', async (name) => {
			await saveAlias('precure');
			const reply = await send(`${name} wakeuptime`);
			const icons = new Map([
				['ANZ2qYtKdMA', ':cure_answer_and_cure_mystique:'],
				['QwExFKxU5ok', ':cure_eclair:'],
				['l-PoXgn2kCk', ':cure_arcana:'],
				['jx91h6qKR6U', ':cure_arcana_shadow:'],
			]);
			expect([...icons].some(([id, icon]) => 'text' in reply &&
				reply.text === `https://www.youtube.com/watch?v=${id}` && reply.icon_emoji === icon)).toBe(true);
		});
	});

	it('reacts to "おすし"', () => new Promise<void>((resolve) => {
		slack.on('reactions.add', ({name, channel, timestamp}) => {
			expect(name).toBe('sushi');
			expect(channel).toBe(slack.fakeChannel);
			expect(timestamp).toBe(slack.fakeTimestamp);
			resolve();
		});

		slack.eventClient.emit('message', {
			channel: slack.fakeChannel,
			text: 'おすし',
			user: slack.fakeUser,
			ts: slack.fakeTimestamp,
		});
	}));

	it('reacts to ":korosuzo:"', () => new Promise<void>((resolve) => {
		const table: {[key: string]: boolean} = {no_good: false, shaved_ice: false};
		slack.on('reactions.add', ({name, channel, timestamp}) => {
			expect(Object.keys(table)).toContain(name); // FIXME
			expect(channel).toBe(slack.fakeChannel);
			expect(timestamp).toBe(slack.fakeTimestamp);
			table[name] = true;
			if(Object.values(table).every(x=>x)) {
				resolve();
			}
		});


		slack.eventClient.emit('message', {
			channel: slack.fakeChannel,
			text: ':korosuzo:',
			user: slack.fakeUser,
			ts: slack.fakeTimestamp,
		});
	}));

	it('marks :x::four: to "sushi"x4', () => new Promise<void>((resolve) => {
		const table: {[key: string]: boolean} = {sushi: false, x: false, four: false};
		slack.on('reactions.add', ({name, channel, timestamp}) => {
			expect(Object.keys(table)).toContain(name); // FIXME
			expect(channel).toBe(slack.fakeChannel);
			expect(timestamp).toBe(slack.fakeTimestamp);
			table[name] = true;
			if(Object.values(table).every(x=>x)) {
				resolve();
			}
		});

		slack.eventClient.emit('message', {
			channel: slack.fakeChannel,
			text: 'sushisushisushisushi',
			user: slack.fakeUser,
			ts: slack.fakeTimestamp,
		});
	}));

	it('reacts to "す̨"', () => new Promise<void>((resolve) => {
		slack.on('reactions.add', ({name, channel, timestamp}) => {
			expect(name).toBe('sushi');
			expect(channel).toBe(slack.fakeChannel);
			expect(timestamp).toBe(slack.fakeTimestamp);
			resolve();
		});

		slack.eventClient.emit('message', {
			channel: slack.fakeChannel,
			text: 'す̨',
			user: slack.fakeUser,
			ts: slack.fakeTimestamp,
		});
	}));

	it('reacts to "寿司ランキング 確認"', () => new Promise<void>((resolve) => {
		slack.on('chat.postMessage', ({username, channel, text}) => {
			expect(username).toBe('sushi-bot');
			expect(channel).toBe("D00000000");
			expect(text).toContain('あなたのすし数は1個');
			expect(text).toContain('現在の順位は');
			resolve();
		});

		(async () => {
			const promise = new Promise<void>(resolve => {
				slack.on('reactions.add', ({name, timestamp}) => {
					if (timestamp === slack.fakeTimestamp && name === 'sushi') {
						resolve();
					}
				});
			});

			slack.eventClient.emit('message', {
				channel: slack.fakeChannel,
				text: 'sushi',
				user: slack.fakeUser,
				ts: slack.fakeTimestamp,
			});

			await promise;

			slack.eventClient.emit('message', {
				channel: "D00000000",
				text: '寿司ランキング 確認',
				user: slack.fakeUser,
				ts: slack.fakeTimestamp,
			});
		})();
	}));

	it('reacts to "凍結ランキング 確認"', () => new Promise<void>((resolve) => {
		slack.on('chat.postMessage', ({username, channel, text}) => {
			expect(username).toBe('sushi-bot');
			expect(channel).toBe("D00000000");
			expect(text).toContain('あなたの凍結回数は1回');
			expect(text).toContain('現在の順位は');
			resolve();
		});

		(async () => {
			const promise = new Promise<void>(resolve => {
				const table: {[key: string]: boolean} = {no_good: false, shaved_ice: false};
				slack.on('reactions.add', ({name, timestamp}) => {
					if (timestamp === slack.fakeTimestamp && table.hasOwnProperty(name)) {
						table[name] = true;
					}
					if(Object.values(table).every(x=>x)) {
						resolve();
					}
				});
			});

			slack.eventClient.emit('message', {
				channel: slack.fakeChannel,
				text: '死',
				user: slack.fakeUser,
				ts: slack.fakeTimestamp,
			});

			await promise;

			slack.eventClient.emit('message', {
				channel: "D00000000",
				text: '凍結ランキング 確認',
				user: slack.fakeUser,
				ts: slack.fakeTimestamp,
			});
		})();
	}));

	it('reacts to "あさ！" with :100: at 8:59:59', () => new Promise<void>(async (resolve) => {
		vi.mocked(moment).mockReturnValue(originalMoment('2023-01-01T08:59:59+09:00'));

		slack.on('reactions.add', ({name, channel, timestamp}) => {
			expect(name).toBe('100');
			expect(channel).toBe(slack.fakeChannel);
			expect(timestamp).toBe(slack.fakeTimestamp);
			resolve();
		});

		slack.eventClient.emit('message', {
			channel: slack.fakeChannel,
			text: 'あさ！',
			user: slack.fakeUser,
			ts: slack.fakeTimestamp,
		});
	}));

	it('reacts to "あさ！" with :95: at 9:00:01', () => new Promise<void>((resolve) => {
		vi.mocked(moment).mockReturnValue(originalMoment('2023-01-01T09:00:01+09:00'));

		slack.on('reactions.add', ({name, channel, timestamp}) => {
			expect(name).toBe('95');
			expect(channel).toBe(slack.fakeChannel);
			expect(timestamp).toBe(slack.fakeTimestamp);
			resolve();
		});

		slack.eventClient.emit('message', {
			channel: slack.fakeChannel,
			text: 'あさ！',
			user: slack.fakeUser,
			ts: slack.fakeTimestamp,
		});
	}));

	it('reacts to "起床ランキング 確認', () => new Promise<void>((resolve) => {
		vi.mocked(moment).mockReturnValue(originalMoment('2023-01-01T10:00:00+09:00'));
		slack.on('chat.postMessage', ({username, channel, text}) => {
			expect(username).toBe('sushi-bot');
			expect(channel).toBe("D00000000");
			expect(text).toContain('あなたの起床点数は80点');
			expect(text).toContain('現在の順位は');
			resolve();
		});


		(async () => {
			const promise = new Promise<void>(resolve => {
				slack.on('reactions.add', ({name, timestamp}) => {
					if (timestamp === slack.fakeTimestamp && name === '80') {
						resolve();
					}
				});
			});

			slack.eventClient.emit('message', {
				channel: slack.fakeChannel,
				text: 'あさ',
				user: slack.fakeUser,
				ts: slack.fakeTimestamp,
			});

			await promise;

			slack.eventClient.emit('message', {
				channel: "D00000000",
				text: '起床ランキング 確認',
				user: slack.fakeUser,
				ts: slack.fakeTimestamp,
			});
		})();
	}));

	it('reacts to "エクササイズランキング 確認"', () => new Promise<void>((resolve) => {
		slack.on('chat.postMessage', ({username, channel, text}) => {
			expect(username).toBe('sushi-bot');
			expect(channel).toBe("D00000000");
			expect(text).toContain('あなたのエクササイズ日数は1日');
			expect(text).toContain('現在の順位は');
			resolve();
		});

		(async () => {
			const promise = new Promise<void>(resolve => {
				const table: {[key: string]: boolean} = {sugoi: false, erai: false};
				slack.on('reactions.add', ({name, timestamp}) => {
					if (timestamp === slack.fakeTimestamp && table.hasOwnProperty(name)) {
						table[name] = true;
					}
					if(Object.values(table).every(x=>x)) {
						resolve();
					}
				});
			});

			slack.eventClient.emit('message', {
				channel: slack.fakeChannel,
				text: ':exercise-done:',
				user: slack.fakeUser,
				ts: slack.fakeTimestamp,
			});

			await promise;

			slack.eventClient.emit('message', {
				channel: "D00000000",
				text: 'エクササイズランキング 確認',
				user: slack.fakeUser,
				ts: slack.fakeTimestamp,
			});
		})();
	}));

	it('reacts to "twitter" with :x-logo:', () => new Promise<void>((resolve) => {
		slack.on('reactions.add', ({name, channel, timestamp}) => {
			expect(name).toBe('x-logo');
			expect(channel).toBe(slack.fakeChannel);
			expect(timestamp).toBe(slack.fakeTimestamp);
			resolve();
		});

		slack.eventClient.emit('message', {
			channel: slack.fakeChannel,
			text: '私のtwitterアカウントは@hakatashiです',
			user: slack.fakeUser,
			ts: slack.fakeTimestamp,
		});
	}));

	it('reacts to "twitter" with :x-logo: case-insensitively', () => new Promise<void>((resolve) => {
		slack.on('reactions.add', ({name, channel, timestamp}) => {
			expect(name).toBe('x-logo');
			expect(channel).toBe(slack.fakeChannel);
			expect(timestamp).toBe(slack.fakeTimestamp);
			resolve();
		});

		slack.eventClient.emit('message', {
			channel: slack.fakeChannel,
			text: '私のTwIttERアカウントは@hakatashiです',
			user: slack.fakeUser,
			ts: slack.fakeTimestamp,
		});
	}));

	it('does not react to "twitter.com"', async () => {
		vi.mocked(slack.webClient.reactions.add).mockReturnValue(null);

		slack.eventClient.emit('message', {
			channel: slack.fakeChannel,
			text: '<https://twitter.com/hakatashi/status/1539187440476246017>',
			user: slack.fakeUser,
			ts: slack.fakeTimestamp,
		});

		await new Promise((resolve) => process.nextTick(resolve));

		expect(slack.webClient.reactions.add).not.toHaveBeenCalled();
	});

	it('reacts to "X" with :twitter:', () => new Promise<void>((resolve) => {
		slack.on('reactions.add', ({name, channel, timestamp}) => {
			expect(name).toBe('twitter');
			expect(channel).toBe(slack.fakeChannel);
			expect(timestamp).toBe(slack.fakeTimestamp);
			resolve();
		});

		slack.eventClient.emit('message', {
			channel: slack.fakeChannel,
			text: '私のXアカウントは@Sqrt10_31622776です',
			user: slack.fakeUser,
			ts: slack.fakeTimestamp,
		});
	}));

	it('does not react to words including letter "x" (e.g. "fox", "xylophone")', async () => {
		vi.mocked(slack.webClient.reactions.add).mockReturnValue(null);

		slack.eventClient.emit('message', {
			channel: slack.fakeChannel,
			text: 'The quick brown fox jumps over the lazy dog.',
			user: slack.fakeUser,
			ts: slack.fakeTimestamp,
		});

		await new Promise((resolve) => process.nextTick(resolve));

		expect(slack.webClient.reactions.add).not.toHaveBeenCalled();
	});

	it('reacts to sushi in an attachment', async () => {
		slack.on('reactions.add', ({ name, channel, timestamp }) => {
			expect(name).toBe('sushi');
			expect(channel).toBe(slack.fakeChannel);
			expect(timestamp).toBe(slack.fakeTimestamp);
		});

		slack.eventClient.emit('message', {
			channel: slack.fakeChannel,
			text: '',
			user: slack.fakeUser,
			ts: slack.fakeTimestamp,
			attachments: [{
				text: 'sushi',
			}],
		});
	});

	it('reacts to sushi in an attachment (dynamically added)', async () => {
		slack.on('reactions.add', ({ name, channel, timestamp }) => {
			expect(name).toBe('sushi');
			expect(channel).toBe(slack.fakeChannel);
			expect(timestamp).toBe(slack.fakeTimestamp);
		});

		slack.eventClient.emit('message', {
			channel: slack.fakeChannel,
			text: '',
			user: slack.fakeUser,
			ts: slack.fakeTimestamp,
			attachments: [],
		});
		slack.eventClient.emit('message', {
			subtype: 'message_changed',
			message: {
				text: '',
				user: slack.fakeUser,
				attachments: [{
					text: 'sushi'
				}],
				ts: slack.fakeTimestamp,
			},
			channel: slack.fakeChannel,
		});
	});

	it('reacts to "よる！" at 21:00 with :108:', () => new Promise<void>((resolve) => {
		vi.mocked(moment).mockReturnValue(originalMoment('2023-01-01T21:00:00+09:00'));

		slack.on('reactions.add', ({name, channel, timestamp}) => {
			expect(name).toBe('108');
			expect(channel).toBe(slack.fakeChannel);
			expect(timestamp).toBe(slack.fakeTimestamp);
			resolve();
		});

		slack.eventClient.emit('message', {
			channel: slack.fakeChannel,
			text: 'よる！',
			user: slack.fakeUser,
			ts: slack.fakeTimestamp,
		});
	}));

	it('reacts to "ひる" at 12:00 with :108:', () => new Promise<void>((resolve) => {
		vi.mocked(moment).mockReturnValue(originalMoment('2023-01-01T12:00:00+09:00'));

		slack.on('reactions.add', ({name, channel, timestamp}) => {
			expect(name).toBe('108');
			expect(channel).toBe(slack.fakeChannel);
			expect(timestamp).toBe(slack.fakeTimestamp);
			resolve();
		});

		slack.eventClient.emit('message', {
			channel: slack.fakeChannel,
			text: 'ひる',
			user: slack.fakeUser,
			ts: slack.fakeTimestamp,
		});
	}));

	it('reacts to "ゆうがた！" at 16:30 with :108:', () => new Promise<void>((resolve) => {
		vi.mocked(moment).mockReturnValue(originalMoment('2023-01-01T16:30:00+09:00'));

		slack.on('reactions.add', ({name, channel, timestamp}) => {
			expect(name).toBe('108');
			expect(channel).toBe(slack.fakeChannel);
			expect(timestamp).toBe(slack.fakeTimestamp);
			resolve();
		});

		slack.eventClient.emit('message', {
			channel: slack.fakeChannel,
			text: 'ゆうがた！',
			user: slack.fakeUser,
			ts: slack.fakeTimestamp,
		});
	}));

	describe('weekly wakeup ranking achievements', () => {
		beforeEach(() => {
			vi.mocked(slack.webClient.users.list).mockResolvedValue({
				ok: true,
				members: [
					{
						id: slack.fakeUser,
						name: 'fakeUser',
						profile: {
							display_name: 'Fake User',
							image_24: 'https://example.com/image.png',
						},
					},
				],
			});
		});

		it('unlocks "起床フィーバータイム" (asa-week-repdigit) when score is a 3-digit repdigit (e.g. 333)', async () => {
			const mockedState = State as MockedStateInterface<any>;
			const state = mockedState.mocks.get('sushi-bot-counter-asa');
			state.data = {[slack.fakeUser]: 333};

			expect(scheduleCallback).not.toBeNull();
			// 2023-01-01 is a Sunday!
			await scheduleCallback!(new Date('2023-01-01T19:00:00+09:00'));

			expect(increment).toHaveBeenCalledWith(slack.fakeUser, 'asa-week-repdigit');
		});

		it('does not unlock "起床フィーバータイム" when score is not a 3-digit repdigit (e.g. 334)', async () => {
			const mockedState = State as MockedStateInterface<any>;
			const state = mockedState.mocks.get('sushi-bot-counter-asa');
			state.data = {[slack.fakeUser]: 334};

			expect(scheduleCallback).not.toBeNull();
			await scheduleCallback!(new Date('2023-01-01T19:00:00+09:00'));

			expect(increment).not.toHaveBeenCalledWith(slack.fakeUser, 'asa-week-repdigit');
		});

		it('unlocks "起床ロボット" (asa-week-power-of-two) when score is a power of 2 (e.g. 256)', async () => {
			const mockedState = State as MockedStateInterface<any>;
			const state = mockedState.mocks.get('sushi-bot-counter-asa');
			state.data = {[slack.fakeUser]: 256};

			expect(scheduleCallback).not.toBeNull();
			await scheduleCallback!(new Date('2023-01-01T19:00:00+09:00'));

			expect(increment).toHaveBeenCalledWith(slack.fakeUser, 'asa-week-power-of-two');
		});

		it('does not unlock "起床ロボット" when score is not a power of 2 (e.g. 255)', async () => {
			const mockedState = State as MockedStateInterface<any>;
			const state = mockedState.mocks.get('sushi-bot-counter-asa');
			state.data = {[slack.fakeUser]: 255};

			expect(scheduleCallback).not.toBeNull();
			await scheduleCallback!(new Date('2023-01-01T19:00:00+09:00'));

			expect(increment).not.toHaveBeenCalledWith(slack.fakeUser, 'asa-week-power-of-two');
		});

		it('unlocks "なんでや" (asa-week-334) when score is exactly 334', async () => {
			const mockedState = State as MockedStateInterface<any>;
			const state = mockedState.mocks.get('sushi-bot-counter-asa');
			state.data = {[slack.fakeUser]: 334};

			expect(scheduleCallback).not.toBeNull();
			await scheduleCallback!(new Date('2023-01-01T19:00:00+09:00'));

			expect(increment).toHaveBeenCalledWith(slack.fakeUser, 'asa-week-334');
		});

		it('does not unlock "なんでや" when score is not exactly 334 (e.g. 333)', async () => {
			const mockedState = State as MockedStateInterface<any>;
			const state = mockedState.mocks.get('sushi-bot-counter-asa');
			state.data = {[slack.fakeUser]: 333};

			expect(scheduleCallback).not.toBeNull();
			await scheduleCallback!(new Date('2023-01-01T19:00:00+09:00'));

			expect(increment).not.toHaveBeenCalledWith(slack.fakeUser, 'asa-week-334');
		});
	});
});
