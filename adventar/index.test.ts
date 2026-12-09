import axios from 'axios';
import Slack from '../lib/slackMock';
import { parseAdventarPage } from './fetch';
import adventar from '.';

vi.mock('axios', () => ({
  default: { get: vi.fn(), isAxiosError: vi.fn(() => true) },
}));
vi.mock('../lib/state');
vi.mock('../lib/logger');

const entry = (date: number, name: string, articleURI?: string) => `
  <li class="EntryList-item">
    <div class="EntryList-head">
      <div class="EntryList-date">12/${date}</div>
      <div class="EntryList-user">
        <span class="UserIcon"><img src="https://example.com/icon.png"></span>
        <a href="/users/${date}">${name}</a>
      </div>
    </div>
    <div class="EntryList-comment">comment</div>
    ${
      articleURI
        ? `<div class="EntryList-article"><div class="EntryList-link"><a href="${articleURI}">${articleURI}</a></div></div>`
        : ''
    }
  </li>`;

const page = (entries: string[], count = entries.length) => `
  <header class="calendar-detailHeader">
    <h1>TSG Advent Calendar 2026</h1>
    <div>登録数 ${count}/25人</div>
  </header>
  <ul class="EntryList">${entries.join('')}</ul>`;

describe('parseAdventarPage', () => {
  it('parses title and entries', () => {
    const snapshot = parseAdventarPage(
      page([
        entry(1, 'alice', 'https://example.com/article'),
        entry(10, 'bob'),
      ]),
      13069
    );

    expect(snapshot.title).toBe('TSG Advent Calendar 2026');
    expect(snapshot.year).toBe(2026);
    expect(snapshot.entryList[1]).toEqual({
      user: { uid: 1, name: 'alice', iconURI: 'https://example.com/icon.png' },
      articleURI: 'https://example.com/article',
    });
    expect(snapshot.entryList[10]?.articleURI).toBeNull();
    expect(snapshot.entryList.filter(Boolean)).toHaveLength(2);
  });

  it('rejects a page whose entries cannot be read', () => {
    expect(() => parseAdventarPage(page([], 1), 13069)).toThrow();
  });
});

describe('adventar', () => {
  const register = async () => {
    const slack = new Slack();
    process.env.CHANNEL_SANDBOX = slack.fakeChannel;
    await adventar(slack);

    const response = slack.waitForResponse();
    slack.eventClient.emit('message', {
      channel: slack.fakeChannel,
      text: '@advent register <https://adventar.org/calendars/13069>',
    });
    return (await response) as { text: string };
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('registers a calendar', async () => {
    vi.mocked(axios.get).mockResolvedValue({ data: page([]) });
    const { text } = await register();
    expect(text).toContain('を登録したよ');
  });

  it('reports a missing calendar', async () => {
    vi.mocked(axios.get).mockRejectedValue({ response: { status: 404 } });
    const { text } = await register();
    expect(text).toContain('存在しない可能性があります');
  });

  it('distinguishes parse failures from missing calendars', async () => {
    vi.mocked(axios.get).mockResolvedValue({ data: '<p>changed</p>' });
    const { text } = await register();
    expect(text).toContain('取得か解析に失敗しました');
  });
});
