import type {BlockButtonAction, ViewSubmitAction} from '@slack/bolt';
import type {ModalView} from '@slack/web-api';
import {emoji} from 'node-emoji';
import type {SlackInterface} from '../lib/slack';
import {getAllTSGMembers, getEmojis} from '../lib/slackUtils';

export interface Alias {
	name: string;
	user: string;
	emoji?: string;
	zone?: string;
}

const builtIns = [
	{name: 'mora', city: 'ケンブリッジ', zone: 'Europe/London', emoji: 'circled_moratorium08'},
	{name: 'kcz', city: 'ボストン', zone: 'America/New_York', emoji: 'kczclock'},
];

export function normalizeClockCommand(command: string) {
	if (command === 'こおしいず時間') {
		return 'kcztime';
	}
	const clock = builtIns.find(({name}) => command === `${name}clock`);
	return clock ? `${clock.name}time` : command;
}

type ResolvedAlias = Alias | (typeof builtIns[number] & {user?: string});
const builtIn = (name: string) => builtIns.find((alias) => alias.name === name);

const editorId = 'sushi_bot_alias_editor';
const plain = (text: string) => ({type: 'plain_text' as const, text});
const emojiAction = 'sushi_bot_alias_emoji';
const automatic = {text: plain('自動(エイリアスと同名の絵文字)'), value: ':auto:'};

function emojiOption(name: string) {
	const label = name.length <= 36 ? `:${name}: ${name}` : `:${name}:`;
	return {text: {...plain(label), emoji: true}, value: name};
}

const helpRows = [
	['コマンド', '用途'],
	['alias', '追加フォームを開く'],
	['alias list', '登録一覧を表示'],
	['alias edit (alias name)', '登録内容を編集'],
	['alias remove (alias name)', '登録を削除'],
	['(alias name)time', '現地時刻を表示'],
	['(alias name) wakeuptime', '起床時刻を日本時間で表示'],
];

const missing = '誰?';

export async function aliasIcon(alias: ResolvedAlias) {
	if (alias.emoji) {
		return `:${alias.emoji}:`;
	}
	return Object.hasOwn(await getEmojis(), alias.name) ? `:${alias.name}:` : undefined;
}

const zoneAction = 'sushi_bot_alias_zone';
const profileZone = {text: plain('自動(Slack のプロフィール設定)'), value: ':auto:'};
const zones = ['UTC', ...Intl.supportedValuesOf('timeZone')];
const zoneOption = (zone: string) => ({text: plain(zone), value: zone});

function editor(alias?: ResolvedAlias): ModalView {
	if (alias && 'city' in alias) {
		return {
			type: 'modal', callback_id: editorId, private_metadata: JSON.stringify(alias),
			title: plain(`${alias.name} を編集`), submit: plain('保存'), close: plain('キャンセル'),
			blocks: [
				{type: 'section', text: plain(`${alias.city} (${alias.zone}) の時刻とアイコンは固定です。`)},
				{
					type: 'input', block_id: 'user', label: plain('起床時刻の対象ユーザー'), optional: true,
					element: {type: 'users_select', action_id: 'value', initial_user: alias.user},
				},
			],
		};
	}
	return {
		type: 'modal',
		callback_id: editorId,
		private_metadata: JSON.stringify(alias ?? null),
		title: plain(alias ? 'エイリアスを編集' : 'エイリアスを追加'),
		submit: plain('保存'),
		close: plain('キャンセル'),
		blocks: [
			{
				type: 'input', block_id: 'user', label: plain('Slack ユーザー'),
				element: {type: 'users_select', action_id: 'value', initial_user: alias?.user},
			},
			{
				type: 'input', block_id: 'name', label: plain('エイリアス名'),
				hint: plain('例: al と登録すると altime と al wakeuptime が使えます。'),
				element: {type: 'plain_text_input', action_id: 'value', initial_value: alias?.name},
			},
			{
				type: 'input', block_id: 'emoji', label: plain('絵文字'), optional: true,
				hint: plain('"自動"を選ぶとエイリアスと同名の絵文字が使用されます。'),
				element: {
					type: 'external_select', action_id: emojiAction, min_query_length: 0,
					placeholder: plain('絵文字を検索'),
					initial_option: alias?.emoji ? emojiOption(alias.emoji) : automatic,
				},
			},
			{
				type: 'input', block_id: 'zone', label: plain('現地時刻のタイムゾーン'), optional: true,
				hint: plain('Tokyo や New York などの都市名で検索できます。起床時刻は日本時間です。'),
				element: {
					type: 'external_select', action_id: zoneAction, min_query_length: 0,
					placeholder: plain('タイムゾーンを検索'),
					initial_option: alias?.zone ? zoneOption(alias.zone) : profileZone,
				},
			},
		],
	};
}

function zoneError(name: string, zone?: string) {
	if (!zone) {
		return;
	}
	if (name === 'c' || name === 'caphosra') {
		return '既存の時刻コマンドと重なるため、別のエイリアスを指定してください。';
	}
	try {
		new Intl.DateTimeFormat('ja-JP', {timeZone: zone});
	} catch {
		return 'タイムゾーンを確認してください。例: Asia/Tokyo';
	}
}

export function initAliases({messageClient, webClient}: SlackInterface, aliases: Alias[]) {
	function find(name: string): ResolvedAlias | undefined {
		const saved = aliases.find((alias) => alias.name === name);
		const fixed = builtIn(name);
		return fixed ? {...fixed, user: saved?.user} : saved;
	}

	messageClient.options({actionId: emojiAction, within: 'block_actions'}, async ({value}: {value: string}) => {
		const query = value.trim().toLowerCase().replace(/^:|:$/g, '');
		const custom = await getEmojis();
		const names = new Set([...Object.keys(custom), ...Object.keys(emoji)]);
		const matches = [...names].filter((name) => name.length <= 73 && name.toLowerCase().includes(query));
		const exact = matches.indexOf(query);
		if (exact > 0) {
			matches.unshift(...matches.splice(exact, 1));
		}
		const options = matches.slice(0, 99);
		return {options: [automatic, ...options.map(emojiOption)]};
	});

	messageClient.options({actionId: zoneAction, within: 'block_actions'}, ({value}: {value: string}) => {
		const query = value.trim().toLowerCase().replace(/\s+/g, '_');
		const matches = zones.filter((zone) => zone.toLowerCase().includes(query));
		return {options: [profileZone, ...matches.slice(0, 99).map(zoneOption)]};
	});

	messageClient.action({type: 'button', actionId: editorId}, async (payload: BlockButtonAction) => {
		const name = payload.actions[0].value;
		const alias = find(name);
		if (name && !alias) {
			await webClient.chat.postEphemeral({channel: payload.channel.id, user: payload.user.id, text: missing});
			return;
		}
		await webClient.views.open({trigger_id: payload.trigger_id, view: editor(alias)});
	});

	messageClient.viewSubmission(editorId, async ({view}: ViewSubmitAction) => {
		const fields = view.state.values;
		const user = fields.user.value.selected_user;
		const old: ResolvedAlias | null = JSON.parse(view.private_metadata);
		const members = await getAllTSGMembers();
		const validUser = members.some((member) => member.id === user && !member.deleted && !member.is_bot);
		if (old && builtIn(old.name)) {
			if (JSON.stringify(find(old.name)) !== view.private_metadata) {
				return {response_action: 'errors', errors: {user: '編集画面を開き直してください。'}};
			}
			if (user && !validUser) {
				return {response_action: 'errors', errors: {user: '有効なユーザーを選んでください。'}};
			}
			const index = aliases.findIndex((alias) => alias.name === old.name);
			if (index >= 0 && user) {
				aliases[index] = {name: old.name, user};
			} else if (index >= 0) {
				aliases.splice(index, 1);
			} else if (user) {
				aliases.push({name: old.name, user});
			}
			return {response_action: 'clear'};
		}
		const name = fields.name.value.value?.trim();
		const selectedZone = fields.zone[zoneAction]?.selected_option?.value ?? fields.zone.value?.value?.trim();
		const zone = selectedZone === profileZone.value ? undefined : selectedZone;
		const selected = fields.emoji[emojiAction]?.selected_option?.value;
		const icon = selected === automatic.value ? undefined : selected ?? fields.emoji.value?.value?.trim().replace(/^:(.+):$/, '$1');
		const errors: Record<string, string> = {};
		if (!name || /[\s<>&]/.test(name)) {
			errors.name = '空白と < > & を含まない名前を入力してください。';
		}
		const invalidZone = zoneError(name, zone);
		if (invalidZone) {
			errors.zone = invalidZone;
		}
		if (icon && !Object.hasOwn(emoji, icon) && !Object.hasOwn(await getEmojis(), icon)) {
			errors.emoji = '絵文字名を確認してください。例: :sunny:';
		}
		if (!validUser) {
			errors.user = '有効なユーザーを選んでください。';
		}
		const index = old ? aliases.findIndex((alias) => alias.name === old.name) : -1;
		if (old && JSON.stringify(aliases[index]) !== view.private_metadata) {
			errors.name = '登録内容が変更されました。編集画面を開き直してください。';
		} else if (name !== old?.name && find(name)) {
			errors.name = 'そのエイリアスは登録済みです。';
		}
		if (Object.keys(errors).length) {
			return {response_action: 'errors', errors};
		}
		const entry = {name, user, ...(zone && {zone}), ...(icon && {emoji: icon})};
		if (old) {
			aliases[index] = entry;
		} else {
			aliases.push(entry);
		}
		return {response_action: 'clear'};
	});

	async function command(text: string) {
		const [, action, arg, extra] = text.split(/\s+/);
		if (action === 'remove' && arg && !extra) {
			if (builtIn(arg)) {
				return {text: '組み込みエイリアスは削除できません。'};
			}
			const index = aliases.findIndex((alias) => alias.name === arg);
			if (index < 0) {
				return {text: missing};
			}
			aliases.splice(index, 1);
			return {text: `${arg} を削除しました。`};
		}
		if (action === 'list' && !arg) {
			const members = await getAllTSGMembers();
			const names = new Map(members.map((member) => [member.id, member.name]));
			const keys = new Set([...builtIns, ...aliases].map((alias) => alias.name));
			const lines = Array.from(keys, (key) => {
				const alias = find(key);
				const {name, user, zone, emoji} = alias;
				const target = user ? names.get(user) ?? user : undefined;
				const city = 'city' in alias ? `${alias.city} (固定)` : undefined;
				return [`${name} ->`, target, city, emoji && `:${emoji}:`, zone].filter(Boolean).join(' ');
			});
			return {text: lines.join('\n')};
		}
		if (action === 'help' && !arg) {
			return {
				text: helpRows.map((row) => row.join(' - ')).join('\n'),
				blocks: [{
					type: 'table' as const,
					column_settings: [{is_wrapped: true}, {is_wrapped: true}],
					rows: helpRows.map((row) => row.map((text) => ({type: 'raw_text' as const, text}))),
				}],
			};
		}
		const edit = action === 'edit' && arg && !extra;
		if (action && !edit) {
			return {text: '使い方は alias help で確認できます。'};
		}
		if (edit && !find(arg)) {
			return {text: missing};
		}
		const label = edit ? `${arg} を編集` : 'エイリアスを追加';
		return {
			text: label,
			blocks: [{
				type: 'actions' as const, elements: [{
					type: 'button' as const, action_id: editorId,
					text: plain(label), value: edit ? arg : undefined,
				}],
			}],
		};
	}

	return {command, find};
}
