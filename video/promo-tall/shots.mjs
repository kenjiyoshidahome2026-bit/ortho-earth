// V3 の紹介（30 秒・縦長）。ショート動画用。言葉と声は横長の promo-short と同じで、絵だけ縦に撮る。
const light = { ridge: "1" };
export default {
	size: [1080, 1920],
	fps: 60,
	music: "ambient",
	words: "promo-short",
	shots: [
		{
			id: "dive",
			swap: { en: { shot: "dive-ny" } },
			secs: 8.5,
			soft: 0.12,
			keys: [
				{ at: 0, view: "2.9/24/150", time: "2026-12-31T23:00:00Z" },
				{ at: 6.6, view: "15.5/35.6586/139.7454/30t/0r", time: "2026-12-31T23:40:00Z", soft: 0.12 },
				{ at: 8.5, view: "16.3/35.6586/139.7454/62t/40r", time: "2026-12-31T23:50:00Z", soft: 0.35 },
			],
			lines: [{ id: "dive.1", at: 0.4, until: 7.4 }],
		},
		{
			id: "tower",
			swap: { en: { shot: "tower-ny" } },
			secs: 4.5,
			soft: 0.08,
			keys: [
				{ at: 0, view: "17.3/35.6592/139.7454/68t/-10r", time: "2027-01-01T00:30:00Z" },
				{ at: 4.5, view: "17.55/35.6592/139.7454/70t/25r", time: "2027-01-01T00:50:00Z" },
			],
			lines: [{ id: "tower.1", at: 0.1, until: 4.4 }],
		},
		{
			id: "equal",
			secs: 5.5,
			query: { light: "0" },
			soft: 0.05,
			grid: { order: 2, from: -3, alpha: 0.75 },
			keys: [
				{ at: 0, view: "2.95/16/130" },
				{ at: 5.5, view: "3/24/80" },
			],
			lines: [{ id: "equal.1", at: 0.2, until: 5.4 }],
		},
		{
			id: "fuji",
			secs: 3,
			soft: 0,
			query: light,
			keys: [
				{ at: 0, view: "12.5/35.3610/138.7270/68t/-28r", time: "2026-12-31T22:20:00Z" },
				{ at: 3, view: "12.65/35.3610/138.7270/68t/-8r", time: "2026-12-31T23:00:00Z" },
			],
			lines: [{ id: "sky.1", at: 0.2, until: 5.8 }],
		},
		{
			id: "saturn",
			secs: 3,
			body: "saturn",
			soft: 0.05,
			keys: [
				{ at: 0, view: "-0.75/12/-56", time: "2027-01-01T02:34:00Z" },
				{ at: 3, view: "-0.6/16/-44", time: "2027-01-01T02:34:00Z" },
			],
		},
		{
			id: "end",
			secs: 5.5,
			soft: 0.1,
			query: light,
			keys: [
				{ at: 0, view: "2.75/22/154", time: "2026-12-31T21:20:00Z" },
				{ at: 5.5, view: "2.5/18/160", time: "2026-12-31T20:40:00Z" },
			],
			lockup: { at: 0.3, until: 5.5, url: "www.ortho-earth.com" },
			lines: [{ id: "end.1", at: 0.8, until: 5.2 }],
			credits: { at: 1, until: 5.5 },
		},
	],
	more: [
		{
			id: "dive-ny",
			secs: 8.5,
			soft: 0.12,
			keys: [
				{ at: 0, view: "2.9/24/-64", time: "2027-01-01T13:15:00Z" },
				{ at: 6.6, view: "15.5/40.7080/-74.0118/30t/0r", time: "2027-01-01T14:00:00Z", soft: 0.12 },
				{ at: 8.5, view: "16.3/40.7080/-74.0118/62t/8r", time: "2027-01-01T14:10:00Z", soft: 0.35 },
			],
		},
		{
			id: "tower-ny",
			secs: 4.5,
			soft: 0.08,
			keys: [
				{ at: 0, view: "16.61/40.7480/-73.9857/68t/-10r", time: "2026-10-10T20:00:00Z" },
				{ at: 4.5, view: "16.67/40.7480/-73.9857/70t/25r", time: "2026-10-10T20:15:00Z" },
			],
		},
	],
};
