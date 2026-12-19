import type {BlockButtonAction, ViewSubmitAction} from '@slack/bolt';
import type {SlackInterface} from '../lib/slack';
import State from '../lib/state';

const categories = {
	time: '時間帯の採点(朝･起床時刻の記録と表示を含む)',
	sushi: 'すし',
	freeze: '凍結',
	kasu: 'カス',
	cake: 'ケーキ',
	akouryy: 'akouryy',
	grapes: 'ほし･星(ぶどう)',
	exercise: 'エクササイズ',
	twitter: 'Twitter･X',
};

export type ReactionCategory = keyof typeof categories;
const options = Object.entries(categories).map(([value, text]) => ({
	value, text: {type: 'plain_text' as const, text},
}));
const settingsId = 'sushi_bot_reaction_settings';

export async function initSettings({messageClient, webClient}: SlackInterface) {
	const state = await State.init<{disabled: Record<string, string[]>}>('sushi-bot-settings', {disabled: {}});

	// Preserve opt-outs from when morning reactions had a separate setting.
	for (const [user, disabled] of Object.entries(state.disabled)) {
		if (disabled.includes('asa')) {
			state.disabled[user] = [...disabled.filter((key) => key !== 'asa' && key !== 'time'), 'time'];
		}
	}

	function enabled(user: string, category: ReactionCategory) {
		return !state.disabled[user]?.includes(category);
	}

	async function show(channel: string, user: string) {
		await webClient.chat.postEphemeral({
			channel, user, text: '自分の投稿へのリアクションを設定できます。',
			blocks: [{
				type: 'section',
				text: {type: 'plain_text', text: '自分の投稿へのリアクションを設定できます。'},
				accessory: {
					type: 'button', action_id: settingsId,
					text: {type: 'plain_text', text: '設定を開く'},
				},
			}],
		});
	}

	messageClient.action({type: 'button', actionId: settingsId}, async (payload: BlockButtonAction) => {
		const disabled = state.disabled[payload.user.id] ?? [];
		const selected = options.filter((option) => !disabled.includes(option.value));
		await webClient.views.open({
			trigger_id: payload.trigger_id,
			view: {
				type: 'modal', callback_id: settingsId,
				title: {type: 'plain_text', text: 'sushi-bot の設定'},
				submit: {type: 'plain_text', text: '保存'},
				close: {type: 'plain_text', text: 'キャンセル'},
				blocks: [{
					type: 'input', block_id: 'reactions', optional: true,
					label: {type: 'plain_text', text: '有効にするリアクション'},
					hint: {type: 'plain_text', text: 'チェックを外すと、自分の投稿にそのリアクションが付きません。'},
					element: {
						type: 'checkboxes', action_id: 'enabled', options,
						initial_options: selected.length ? selected : undefined,
					},
				}],
			},
		});
	});

	messageClient.viewSubmission(settingsId, ({user, view}: ViewSubmitAction) => {
		const selected = view.state.values.reactions.enabled.selected_options ?? [];
		const active = new Set(selected.map((option) => option.value));
		state.disabled[user.id] = options.map((option) => option.value).filter((value) => !active.has(value));
	});

	return {enabled, show};
}
