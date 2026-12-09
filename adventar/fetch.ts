import assert from 'node:assert';
import axios from 'axios';
import { JSDOM } from 'jsdom';

export interface AdventarArticle {
  user: { uid: number; name: string; iconURI: string };
  articleURI: string | null;
}

export interface AdventarCalendarSnapshot {
  title: string;
  year: number;
  pageID: number;
  entryList: Array<AdventarArticle | null>;
}

const getElement = (parent: ParentNode, selector: string) => {
  const element = parent.querySelector(selector);
  assert(element, `Element not found: ${selector}`);
  return element;
};

export const parseAdventarPage = (
  html: string,
  pageID: number
): AdventarCalendarSnapshot => {
  const { document } = new JSDOM(html).window;
  const header = getElement(document, '.calendar-detailHeader');
  const title = getElement(header, 'h1').textContent as string;

  const matchedYear = /(\d{4})$/.exec(title);
  assert(matchedYear, `Year not found in title: ${title}`);
  const year = Number.parseInt(matchedYear[1], 10);

  const entryList = new Array<AdventarArticle | null>(26).fill(null);
  const items = document.querySelectorAll('.EntryList-item');

  // Without this check, a markup change would look like every entry being
  // cancelled and flood the channel with notifications.
  const matchedCount = /登録数\s*(\d+)\//.exec(header.textContent ?? '');
  assert(matchedCount, 'Entry count not found');
  assert.strictEqual(items.length, Number.parseInt(matchedCount[1], 10));

  for (const item of Array.from(items)) {
    // The date is written like "12/1"
    const date = Number.parseInt(
      getElement(item, '.EntryList-date').textContent?.split('/')[1] ?? '',
      10
    );
    assert(date >= 1 && date <= 25, `Invalid date: ${date}`);

    const userLink = getElement(item, '.EntryList-user a');
    const user = {
      uid: Number.parseInt(userLink.getAttribute('href')?.split('/').pop() ?? '', 10),
      name: userLink.textContent as string,
      iconURI: getElement(item, '.EntryList-user img').getAttribute(
        'src'
      ) as string,
    };
    const articleURI =
      item.querySelector('.EntryList-link a')?.getAttribute('href') ?? null;

    entryList[date] = { user, articleURI };
  }

  return { title, year, pageID, entryList };
};

export const fetchAdventarSnapshot = async (pageID: number) => {
  const { data } = await axios.get<string>(
    `https://adventar.org/calendars/${pageID}`,
    { responseType: 'text' }
  );
  return parseAdventarPage(data, pageID);
};
