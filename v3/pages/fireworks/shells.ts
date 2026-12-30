// 打ち上げ花火の玉と星の動き（描く所は sparks.ts）。決まりは v2（apps/fireworks/fireworks-gl.js）と同じ：
//   実寸＝発射地点からの東・北・上（m）。号数ごとに、開く直径と高さが決まる（10 号＝高さ約 330 m・直径約 320 m）
//   上昇＝重力だけ。頂点で開く。星＝球状に均一に飛び、減衰（1/s）と重力で垂れ、寿命で消える
//   菊＝尾を引く・牡丹＝尾なし・柳＝金色で長く垂れる・変化＝途中で色が変わる
type RGB = [number, number, number];
interface Kind {
	key: string;
	name: string;
	trail: boolean;
	life: [number, number];
	gravity: number;
	damp: number;
	gold?: boolean;
	change?: boolean;
}
export const SHELLS = [
		{ go: 3, diam: 60, apex: 120, stars: 120 },
		{ go: 5, diam: 150, apex: 190, stars: 200 },
		{ go: 10, diam: 320, apex: 330, stars: 360 },
		{ go: 20, diam: 480, apex: 500, stars: 520 },
		{ go: 40, diam: 750, apex: 800, stars: 720 },
	],
	COLORS: RGB[] = [
		[1, 0.35, 0.25],
		[1, 0.8, 0.3],
		[0.4, 0.9, 0.5],
		[0.4, 0.7, 1],
		[0.95, 0.5, 0.95],
		[1, 1, 0.9],
	],
	KINDS: Kind[] = [
		{ key: "kiku", name: "Chrysanthemum", trail: true, life: [2.8, 4.2], gravity: 1, damp: 1 },
		{ key: "botan", name: "Peony", trail: false, life: [2.4, 3.6], gravity: 1, damp: 1 },
		{ key: "yanagi", name: "Willow", trail: true, life: [5, 7], gravity: 2.2, damp: 0.7, gold: true },
		{ key: "henka", name: "Colour change", trail: false, life: [2.8, 4], gravity: 1, damp: 1, change: true },
	];
const GOLD: RGB = [1, 0.78, 0.35],
	EMBER: RGB = [1, 0.6, 0.2],
	G = 9.8,
	{ random, exp, sqrt, max } = Math;

/** 上昇：頂点の高さ → 初速と、着くまでの秒 */
export const riseOf = (apex: number): { speed: number; time: number } => {
	const speed = sqrt(2 * G * apex);
	return { speed, time: speed / G };
};
/** 開いてから t 秒の星の、開いた所からのずれ（減衰と重力の解） */
export function starAt(v: RGB, t: number, damp = 1, gravity = 1): RGB {
	const f = (1 - exp(-damp * t)) / damp;
	return [v[0] * f, v[1] * f, v[2] * f - (G * gravity * (t - f)) / damp];
}
interface Shell {
	t: number;
	x: number;
	y: number;
	diam: number;
	stars: number;
	speed: number;
	time: number;
	kind: Kind;
	color: RGB;
	next: RGB;
	/** 次の火の粉の時刻 */ tail: number;
}
interface Star {
	t: number;
	at: RGB;
	v: RGB;
	life: number;
	size: number;
	kind: Kind;
	color: RGB;
	next: RGB;
	tail: number;
}
/** 粒 1 つ＝東・北・上（m）・直径（m）・赤・緑・青・明るさ */
export const FLOATS = 8;
export const MOST = 65536;

/** 時刻は秒 */
export class Show {
	readonly data = new Float32Array(MOST * FLOATS);
	count = 0;
	private shells: Shell[] = [];
	private stars: Star[] = [];
	private sparks: { t: number; at: RGB; fall: number; life: number; color: RGB }[] = [];
	private flashes: { t: number; at: RGB; size: number }[] = [];
	get busy(): boolean {
		return this.shells.length + this.stars.length + this.sparks.length + this.flashes.length > 0;
	}
	/** color＝COLORS の番号（無ければ、おまかせ）。台船の並びの分、少しばらける */
	launch(now: number, go: number, key: string, color = Math.floor(random() * COLORS.length)): void {
		const s = SHELLS.find((q) => q.go === go) ?? SHELLS[2],
			kind = KINDS.find((k) => k.key === key) ?? KINDS[0],
			c = kind.gold ? GOLD : COLORS[color % COLORS.length],
			next = COLORS[(color + 2 + Math.floor(random() * 3)) % COLORS.length];
		this.shells.push({
			t: now,
			x: (random() - 0.5) * 60,
			y: (random() - 0.5) * 30,
			diam: s.diam,
			stars: s.stars,
			...riseOf(s.apex),
			kind,
			color: c,
			next,
			tail: now,
		});
	}
	clear(): void {
		this.shells = [];
		this.stars = [];
		this.sparks = [];
		this.flashes = [];
		this.count = 0;
	}
	/** now まで進めて、描く粒を data に詰める */
	step(now: number): void {
		let n = 0;
		const put = (x: number, y: number, z: number, size: number, [r, g, b]: RGB, light: number): void => {
				if (n < MOST) this.data.set([x, y, z, size, r, g, b, light], FLOATS * n++);
			},
			height = (s: Shell, t: number): number => s.speed * t - (G * t * t) / 2;
		this.shells = this.shells.filter((s) => {
			const t = now - s.t;
			if (t >= s.time) {
				this.open(s);
				return false;
			}
			put(s.x, s.y, height(s, t), 2, [1, 0.85, 0.6], 0.9);
			for (; s.tail < now; s.tail += 0.04)
				this.sparks.push({
					t: s.tail,
					at: [s.x + (random() - 0.5) * 2, s.y + (random() - 0.5) * 2, height(s, s.tail - s.t)],
					fall: random() * 8,
					life: 0.5 + random() * 0.4,
					color: EMBER,
				});
			return true;
		});
		this.flashes = this.flashes.filter((f) => now - f.t < 0.25);
		for (const f of this.flashes) {
			const k = (now - f.t) / 0.25;
			put(...f.at, f.size * (0.6 + k), [1, 0.97, 0.9], 0.9 * (1 - k));
		}
		this.stars = this.stars.filter((s) => now - s.t < s.life);
		for (const s of this.stars) {
			const { kind: K } = s,
				t = now - s.t,
				k = t / s.life,
				light = (k < 0.7 ? 1 : 1 - (k - 0.7) / 0.3) * (0.8 + 0.2 * Math.sin(t * 23 + s.v[0])),
				color = K.change && k > 0.5 ? s.next : s.color,
				size = s.size * (k < 0.25 ? 1.5 : 1),
				at = (t: number): RGB => {
					const p = starAt(s.v, t, K.damp, K.gravity);
					return [s.at[0] + p[0], s.at[1] + p[1], s.at[2] + p[2]];
				};
			// 頭と、直前の 2 点＝動きの筋
			for (let j = 0; j < 3; j++) put(...at(max(0, t - j * 0.06)), size * (j ? 0.7 : 1), color, light * (j ? 0.45 / j : 1));
			if (K.trail)
				for (; s.tail < now && t < s.life * 0.85; s.tail += 0.09)
					this.sparks.push({ t: s.tail, at: at(s.tail - s.t), fall: 2 + random() * 6, life: 0.6 + random() * 0.5, color });
		}
		this.sparks = this.sparks.filter((s) => now - s.t < s.life);
		for (const s of this.sparks) {
			const t = now - s.t;
			put(s.at[0], s.at[1], s.at[2] - s.fall * t, 0.8, s.color, 0.55 * max(0, 1 - t / s.life));
		}
		this.count = n;
	}
	private open(s: Shell): void {
		const { kind: K } = s,
			t = s.t + s.time,
			at: RGB = [s.x, s.y, s.speed ** 2 / (2 * G)],
			speed = (s.diam / 2) * K.damp;
		for (let i = 0; i < s.stars; i++) {
			const u = 2 * random() - 1,
				a = 2 * Math.PI * random(),
				r = sqrt(1 - u * u),
				v = speed * (0.9 + 0.2 * random());
			this.stars.push({
				t,
				at,
				v: [r * Math.cos(a) * v, r * Math.sin(a) * v, u * v],
				life: K.life[0] + random() * (K.life[1] - K.life[0]),
				size: 1.6 + s.diam / 220,
				kind: K,
				color: s.color,
				next: s.next,
				tail: t,
			});
		}
		this.flashes.push({ t, at, size: s.diam * 0.12 });
	}
}
