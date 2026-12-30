// 高さの升目の上の計算：太陽の位置、日影の時間、見える範囲、見通し線。太陽の式と色は v2（packages/globe/src/sunshadow-core.ts）と同じ。
// 升目は size × size・行 0 が北・画素の中心で測る。高さは標高（m）で、地球の丸みは、要る計算だけが引く。
const D = Math.PI / 180,
	R = 6371000;
/** 大気の屈折：遠くの物は、地球の丸みで d²/2R 下がる分の、この割合だけ持ち上がって見える */
const BEND = 0.13;
const DROP = (1 - BEND) / (2 * R);
export interface Field {
	size: number;
	/** 升の一辺（m） */ cell: number;
	/** 地形の標高 */ ground: Float32Array;
	/** 地形と建物の上の標高 */ top: Float32Array;
}

/** 太陽の高さと、北から時計回りの方位（ラジアン）。decl＝赤緯（度）・hour＝真太陽時（12＝南中） */
export function sunAt(lat: number, decl: number, hour: number): { alt: number; az: number } {
	const p = lat * D,
		d = decl * D,
		h = (hour - 12) * 15 * D,
		s = Math.sin(p) * Math.sin(d) + Math.cos(p) * Math.cos(d) * Math.cos(h);
	return {
		alt: Math.asin(Math.max(-1, Math.min(1, s))),
		az: Math.atan2(Math.sin(h), Math.cos(h) * Math.sin(p) - Math.tan(d) * Math.cos(p)) + Math.PI,
	};
}
/** その日の赤緯（度）と均時差（時） */
export function declOf(t: Date): { decl: number; eot: number } {
	const y = t.getUTCFullYear(),
		n = Math.floor((Date.UTC(y, t.getUTCMonth(), t.getUTCDate()) - Date.UTC(y, 0, 0)) / 864e5),
		b = (2 * Math.PI * (n - 81)) / 364;
	return {
		decl: 23.44 * Math.sin((2 * Math.PI * (284 + n)) / 365),
		eot: (9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b)) / 60,
	};
}
export type Sun = { alt: number; az: number };
/** 時計の時刻の太陽。地平線の下なら null */
export function sunNow(at: [number, number], t: Date): Sun | null {
	const { decl, eot } = declOf(t),
		s = sunAt(at[1], decl, t.getUTCHours() + t.getUTCMinutes() / 60 + at[0] / 15 + eot);
	return s.alt > 0.5 * D ? s : null;
}
/** 冬至の 8〜16 時（真太陽時）を step 時間ずつに分けた、それぞれの真ん中の太陽。南半球の冬至は 6 月 */
export function solstice(lat: number, step = 0.25): Sun[] {
	const l: Sun[] = [];
	for (let h = 8 + step / 2; h < 16; h += step) {
		const s = sunAt(lat, lat < 0 ? 23.44 : -23.44, h);
		if (s.alt > 0.5 * D) l.push(s);
	}
	return l;
}

/** 地面から plane m の所が日影になる升に、1 を足す。太陽の側の端から線ごとに影の高さを運ぶ＝どの升も 1 度しか見ない */
export function addShade(f: Field, plane: number, sun: Sun, count: Uint16Array): void {
	const { size: n, cell, ground, top } = f,
		dx = -Math.sin(sun.az),
		dy = Math.cos(sun.az),
		wide = Math.abs(dx) > Math.abs(dy),
		major = wide ? dx : dy,
		slope = (wide ? dy : dx) / Math.abs(major),
		drop = (cell / Math.abs(major)) * Math.tan(sun.alt),
		high = new Float32Array(3 * n).fill(-1e9);
	for (let k = 0; k < n; k++) {
		const i = major > 0 ? k : n - 1 - k,
			shift = Math.round(slope * k) - n;
		for (let j = 0; j < n; j++) {
			const at = wide ? j * n + i : i * n + j,
				line = j - shift,
				h = high[line] - drop;
			if (h > ground[at] + plane) count[at]++;
			high[line] = Math.max(h, top[at]);
		}
	}
}
/** 建物の中の升か（測る面より高い物が立っている） */
export const inside = (f: Field, plane: number, i: number): boolean => f.top[i] > f.ground[i] + Math.max(plane, 2);

const band = (h: number): number => Math.min(5, Math.floor(h + 1e-6));
export const SHADES = [
	[120, 180, 255, 90],
	[80, 140, 240, 120],
	[60, 90, 220, 145],
	[120, 60, 200, 165],
	[200, 40, 120, 185],
] as const;
export interface Painted {
	rgba: Uint8Array<ArrayBuffer>;
	/** 色を塗る面の標高 */ level: Float32Array<ArrayBuffer>;
}
/** 日影の色：1〜5 時間の段と、2 時間からは境の線。hours＝1 回が何時間か（0＝その時刻の影 1 つ）。half の外の余りの升は塗らない */
export function paintShade(f: Field, count: Uint16Array, hours: number, plane: number, half: number): Painted & { most: number } {
	const { size: n, cell } = f,
		rgba = new Uint8Array(n * n * 4),
		edge = Math.max(1, Math.round(n / 2 - half / cell)),
		b = new Uint8Array(n * n);
	let most = 0;
	for (let i = 0; i < n * n; i++) b[i] = inside(f, plane, i) ? 255 : hours ? band(count[i] * hours) : +!!count[i];
	for (let y = edge; y < n - edge; y++)
		for (let x = edge; x < n - edge; x++) {
			const i = y * n + x,
				v = b[i];
			if (v === 255) continue;
			most = Math.max(most, count[i] * hours);
			if (!v) continue;
			const line = hours && v >= 2 && [b[i - 1], b[i + 1], b[i - n], b[i + n]].some((q) => q < v);
			rgba.set(line ? [30, 20, 60, 235] : hours ? SHADES[v - 1] : [20, 24, 60, 150], i * 4);
		}
	return { rgba, level: f.ground as Float32Array<ArrayBuffer>, most };
}

/** 真ん中の升から、半径 radius m の中の見える所。目は、その場所の上（建物の中を押したら屋根）から eye m。share＝見える升の割合 */
export function viewshed(f: Field, eye: number, radius: number): Painted & { share: number } {
	const { size: n, cell, top } = f,
		c = n / 2,
		mid = Math.floor(c) * n + Math.floor(c),
		z = top[mid] + eye,
		seen = new Uint8Array(n * n),
		far = radius / cell;
	seen[mid] = 1;
	const ray = (tx: number, ty: number): void => {
		const l = Math.hypot(tx - c, ty - c),
			k = Math.ceil(Math.max(Math.abs(tx - c), Math.abs(ty - c))),
			sx = (tx - c) / k,
			sy = (ty - c) / k;
		let worst = -Infinity;
		for (let q = 1; q <= k; q++) {
			const x = Math.floor(c + sx * q),
				y = Math.floor(c + sy * q);
			if (x < 0 || y < 0 || x >= n || y >= n) break;
			const i = y * n + x;
			if (i === mid) continue;
			const d = (l * q) / k;
			if (d > far + 1) break;
			const m = d * cell,
				s = (top[i] - m * m * DROP - z) / m;
			if (s >= worst) {
				seen[i] = 1;
				worst = s;
			}
		}
	};
	for (let i = 0; i < n; i++) {
		ray(i + 0.5, 0.5);
		ray(i + 0.5, n - 0.5);
		ray(0.5, i + 0.5);
		ray(n - 0.5, i + 0.5);
	}
	const rgba = new Uint8Array(n * n * 4);
	let all = 0,
		yes = 0;
	for (let y = 0; y < n; y++)
		for (let x = 0; x < n; x++) {
			if (Math.hypot(x + 0.5 - c, y + 0.5 - c) > far) continue;
			const i = y * n + x;
			all++;
			yes += seen[i];
			rgba.set(seen[i] ? [40, 200, 110, 120] : [60, 40, 70, 90], i * 4);
		}
	return { rgba, level: top as Float32Array<ArrayBuffer>, share: all ? yes / all : 0 };
}
/** 道のり s（m）に並ぶ上の高さ top の、最初と最後の間が見通せるか。遮られるなら、最初に遮る点の番号。端のすぐ近く（建物の縁）は見ない */
export function sightline(s: ArrayLike<number>, top: ArrayLike<number>, eye: number, target: number): number | null {
	const n = s.length - 1,
		z0 = top[0] + eye,
		l = s[n],
		z1 = top[n] + target - l * l * DROP;
	for (let i = 1; i < n; i++) if (top[i] - s[i] * s[i] * DROP > z0 + ((z1 - z0) * s[i]) / l + 1e-3) return i;
	return null;
}
