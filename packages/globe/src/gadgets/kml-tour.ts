// KML の Tour（2.3＝kml:Tour・2.2＝gx:Tour）→ 共有シーン台本（type:"scenes"・apps/japan-map/demo/scene-format.md）（2026-12・KML 2.3）。
// Tour はカメラの巡回＝地物でない（geopbf は読まない）。ドロップした .kml に Tour があれば、地物を載せてからこの台本で上映する（dropFile）。
//   FlyTo（flyToMode＝bounce・既定）→ view 行（球面フライト・尺は自動）
//   FlyTo（flyToMode＝smooth）     → 続く smooth は via（通過点・travel＝duration）で 1 本のドリー、区切りの最後は glide（travel＝duration）
//   Wait（duration）               → 直前の行の hold に足す
//   AnimatedUpdate・TourControl・SoundCue は読まない（台本に当たる物が無い）
//   視点：LookAt＝注視点・range（m）・heading・tilt。Camera＝カメラの位置・高さ・heading・tilt → 視線が地面に当たる点を注視点に（平らな地面で近似）。
//   range（m）→ zoom は画面の大きさで決まる（permalink と同じ）＝今の画面の (zoom, 注視点までの距離) から比で出す（zoomOfDist）。
// 純関数（DOM・地図に触らない）＝tests/kml-tour.mjs で検定。

/** 台本の 1 行（scene-format.md §2 の一部） */
export interface TourRow { view?: string; glide?: string; via?: string; travel?: number; hold?: number; title?: string }
export interface TourScenes { type: "scenes"; title?: string; hold: number; scenes: TourRow[] }

// コメントを外す（閉じていない "<!--" は文書の終わりまで＝残りを捨てる）・kml: / gx: の接頭辞を外す
const dropComments = (src: string): string => {   // indexOf で一回なめるだけ（正規表現の後戻りで "<!--" の繰り返しが二乗にならない）
	let out = "", at = 0;
	for (let i = src.indexOf("<!--"); i >= 0; i = src.indexOf("<!--", at)) {
		out += src.slice(at, i);
		const e = src.indexOf("-->", i + 4);
		if (e < 0) return out;
		at = e + 3;
	}
	return out + src.slice(at);
};
const strip = (s: string): string => dropComments(s).replace(/<(\/?)(?:kml|gx):/g, "<$1");
const inner = (src: string, tag: string): string | null => { const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`).exec(src); return m ? m[1] : null; };
const num = (src: string | null, tag: string): number | null => { if (src == null) return null; const s = inner(src, tag); if (s == null || s.trim() === "") return null; const v = +s.trim(); return Number.isFinite(v) ? v : null; };
const txt = (src: string | null, tag: string): string | null => { const s = src == null ? null : inner(src, tag); return s == null ? null : s.trim().replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&"); };
const R = 6371008.8, D2R = Math.PI / 180;

/** 視点（注視点・距離 m・方位・チルト 度） */
export interface TourView { lon: number; lat: number; dist: number; heading: number; tilt: number }

/** LookAt / Camera → 視点。読めなければ null */
export function viewOf(body: string): TourView | null {
	const la = inner(body, "LookAt");
	if (la != null) {
		const lon = num(la, "longitude"), lat = num(la, "latitude");
		if (lon == null || lat == null) return null;
		return { lon, lat, dist: Math.max(1, num(la, "range") ?? 1000), heading: num(la, "heading") ?? 0, tilt: Math.min(89, Math.max(0, num(la, "tilt") ?? 0)) };
	}
	const ca = inner(body, "Camera");
	if (ca != null) {
		const lon = num(ca, "longitude"), lat = num(ca, "latitude");
		if (lon == null || lat == null) return null;
		const h = Math.max(1, num(ca, "altitude") ?? 1000), heading = num(ca, "heading") ?? 0, tilt = Math.min(80, Math.max(0, num(ca, "tilt") ?? 0));
		// 視線が地面に当たる点＝カメラから heading の向きへ h·tan(tilt)・距離 h/cos(tilt)（平らな地面の近似・80° で頭打ち）
		const d = h * Math.tan(tilt * D2R), hr = heading * D2R;
		const dLat = d * Math.cos(hr) / R / D2R, dLon = d * Math.sin(hr) / (R * Math.max(0.01, Math.cos(lat * D2R))) / D2R;
		return { lon: lon + dLon, lat: lat + dLat, dist: h / Math.cos(tilt * D2R), heading, tilt };
	}
	return null;
}

/** 視点 → permalink（#z/lat/lon/Nt/Nr）。zoomOfDist＝注視点までの距離 m → zoom */
export const hashOf = (v: TourView, zoomOfDist: (m: number) => number): string => {
	const z = Math.max(0, Math.min(22, zoomOfDist(v.dist)));
	const lon = ((v.lon + 180) % 360 + 360) % 360 - 180;
	const parts = [z.toFixed(2), v.lat.toFixed(5), lon.toFixed(5)];
	if (v.tilt > 0.5) parts.push(Math.round(v.tilt) + "t");
	const b = ((Math.round(v.heading) % 360) + 540) % 360 - 180;   // -180..180
	if (b !== 0) parts.push(b + "r");
	return "#" + parts.join("/");
};

/** KML の文字列 → 最初の Tour の台本。Tour が無い・視点が 1 つも無ければ null */
export function kmlTourToScenes(kml: string, zoomOfDist: (m: number) => number): TourScenes | null {
	const src = strip(kml);
	const tour = inner(src, "Tour");
	if (tour == null) return null;
	const title = txt(tour.replace(/<Playlist\b[\s\S]*$/, ""), "name") ?? undefined;
	const list = inner(tour, "Playlist") ?? tour;
	const rows: TourRow[] = [];
	let smoothRun = false;   // 直前が smooth の FlyTo（via の連なりの途中）
	for (const m of list.matchAll(/<(FlyTo|Wait)\b[^>]*>([\s\S]*?)<\/\1>/g)) {
		const [, kind, body] = m;
		const dur = Math.max(0, num(body, "duration") ?? 0);
		if (kind === "Wait") {
			if (rows.length) { const last = rows[rows.length - 1]; if (last.via != null) { last.glide = last.via; delete last.via; } last.hold = (last.hold ?? 0) + dur; }
			smoothRun = false;
			continue;
		}
		const v = viewOf(body);
		if (!v) continue;
		const hash = hashOf(v, zoomOfDist);
		const smooth = txt(body, "flyToMode") === "smooth";
		if (rows.length === 0) rows.push({ view: hash, hold: 0 });   // 先頭＝その視点で即開始（scene-format §2）
		else if (smooth) { rows.push({ via: hash, travel: dur || undefined }); smoothRun = true; }
		else {
			// bounce＝球面フライト。直前の smooth の連なりは glide で着地させる（via で終わる台本は作らない）
			const last = rows[rows.length - 1];
			if (smoothRun && last.via != null) { last.glide = last.via; delete last.via; last.hold = last.hold ?? 0; }
			rows.push({ view: hash, hold: 0 });
			smoothRun = false;
		}
	}
	if (!rows.length) return null;
	const last = rows[rows.length - 1];
	if (last.via != null) { last.glide = last.via; delete last.via; }
	for (const r of rows) { if (r.via == null && r.hold == null) r.hold = 0; if (r.travel === undefined) delete r.travel; }
	return { type: "scenes", ...(title ? { title } : {}), hold: 0, scenes: rows };
}
