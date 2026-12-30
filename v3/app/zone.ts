// 設定の日時を、どの時間帯で見せるか。夏時間も時間帯の名前も、ブラウザの Intl が決める。
import { offsetMin } from "../pages/clock/zones.ts";

/** 選べる時間帯：西から東へ、時計ごとに 1 つ */
export const ZONES = [
	"Pacific/Honolulu",
	"America/Anchorage",
	"America/Los_Angeles",
	"America/Denver",
	"America/Chicago",
	"America/New_York",
	"America/Halifax",
	"America/Sao_Paulo",
	"UTC",
	"Europe/London",
	"Europe/Paris",
	"Europe/Athens",
	"Europe/Moscow",
	"Asia/Dubai",
	"Asia/Karachi",
	"Asia/Kolkata",
	"Asia/Dhaka",
	"Asia/Bangkok",
	"Asia/Shanghai",
	"Asia/Tokyo",
	"Australia/Sydney",
	"Pacific/Auckland",
];
/** その時間帯の時計の針：日にち（年-月-日）と、0 時からの分 */
export function wall(time: number, tz: string): { day: string; minutes: number } {
	const s = new Date(time + offsetMin(tz, new Date(time)) * 6e4).toISOString();
	return { day: s.slice(0, 10), minutes: +s.slice(11, 13) * 60 + +s.slice(14, 16) };
}
/** 時計の針 → 時刻。夏時間の変わり目に当たっても、変わった後の差で決まる */
export function fromWall(day: string, minutes: number, tz: string): number {
	const at = Date.parse(`${day}T00:00:00Z`) + minutes * 6e4,
		near = at - offsetMin(tz, new Date(at)) * 6e4;
	return at - offsetMin(tz, new Date(near)) * 6e4;
}
/** 時間帯の名前：short＝JST・long＝日本標準時・shortOffset＝GMT+9 */
export const zoneName = (time: number, tz: string, lang: string, how: "short" | "long" | "shortOffset"): string =>
	new Intl.DateTimeFormat(lang, { timeZone: tz, timeZoneName: how }).formatToParts(time).find((p) => p.type === "timeZoneName")?.value ??
	tz;
