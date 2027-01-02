// 撮影のカメラ：場面の keys（何秒の時に、どこから見るか）を、何秒目の視点と時刻に直す。頁の中でも動くよう、何も読み込まない。

const wrap = (d) => ((((d + 180) % 360) + 360) % 360) - 180;
/** 始めと終わりの soft（0〜0.5）の間だけ緩める。真ん中は同じ速さ */
export const ease = (t, soft) => {
	if (soft <= 0) return t;
	const v = 1 / (1 - soft),
		a = (x) => (v * x * x) / (2 * soft);
	return t < soft ? a(t) : t > 1 - soft ? 1 - a(1 - t) : a(soft) + v * (t - soft);
};
/** "16.3/35.66/139.75/65t/30r" → 視点（v3 の URL の # の後ろと同じ書き方） */
export const viewOf = (s) => {
	const [zoom, lat, lon, ...rest] = s.split("/"),
		pick = (c) => Number(rest.find((r) => r.endsWith(c))?.slice(0, -1) ?? 0);
	return { zoom: +zoom, lat: +lat, lon: +lon, pitch: pick("t"), bearing: pick("r") };
};
/** 2 つの視点の間。寄る・引く時は、画面の上で同じ速さに見えるように場所を動かす */
export const between = (a, b, t) => {
	const dz = b.zoom - a.zoom,
		u = Math.abs(dz) > 0.05 ? (2 ** -(dz * t) - 1) / (2 ** -dz - 1) : t;
	return {
		zoom: a.zoom + dz * t,
		lat: a.lat + (b.lat - a.lat) * u,
		lon: wrap(a.lon + (b.long ? b.lon - a.lon : wrap(b.lon - a.lon)) * u),
		pitch: a.pitch + (b.pitch - a.pitch) * t,
		bearing: wrap(a.bearing + (b.bearing - a.bearing) * t), // 回す向きは書いたまま（0r → 200r は 200 度回る）
	};
};
/** keys＝[{ at: 秒, view: "…", time?: ISO }]。t 秒目の { view, time } */
export const pose = (keys, t, soft = 0.2) => {
	let i = 0;
	while (i < keys.length - 2 && t >= keys[i + 1].at) i++;
	const a = keys[i],
		b = keys[i + 1] ?? a,
		x = b === a ? 0 : Math.min(1, Math.max(0, (t - a.at) / (b.at - a.at))),
		k = ease(x, b.soft ?? soft),
		va = viewOf(a.view),
		vb = { ...viewOf(b.view), long: b.long };
	const ta = a.time ? Date.parse(a.time) : null,
		tb = b.time ? Date.parse(b.time) : ta;
	return { view: between(va, vb, k), time: ta === null ? null : ta + (tb - ta) * x };
};
