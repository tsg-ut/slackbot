import dayjs from 'dayjs';
import timezone from 'dayjs/plugin/timezone';
import utc from 'dayjs/plugin/utc';

dayjs.extend(utc);
dayjs.extend(timezone);

export function formatClockTime(now: dayjs.Dayjs) {
	const date = now.format('YYYY年 M月D日');
	const weekday = '日月火水木金土'[now.day()];
	const period = now.hour() < 12 ? '午前' : '午後';
	return `*${date} ${weekday}曜日 ${period}${now.hour() % 12}時${now.minute()}分*`;
}

export function localTime(label: string, zone: string) {
	const now = dayjs().tz(zone);
	return {
		now,
		text: `現在の${label}の時刻は\n${formatClockTime(now)}\nだよ`,
	};
}
