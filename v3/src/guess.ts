// 高さの記録が無い建物の高さを、周りの建物から決める（2027-01-02）。
// 測った値（欧州の LoD2・約 3 万棟を 1 棟ずつ伏せて当てた）：外れの平均は、一律 10 m で 4.5 m・この決め方で 1.6 m。4 m より高すぎる棟は 45% → 2%。
/** 高さの分かる 1 棟：中心（m）・足形の広さ（m²）・屋根の平均の高さ（m） */
export interface Known {
	x: number;
	y: number;
	area: number;
	high: number;
}
/** 見る範囲（m）と、数える棟の数 */
const REACH = 100,
	LIKE = 5,
	ANY = 10,
	FEW = 3; // 手本がこれより少なければ決めない（小屋 1 棟に合わせて、広い棟がつぶれる）
/** これ以上の広さ（m²）の棟は、広さの近い手本だけに合わせる（工場や駅を、隣の小さな家に合わせない） */
const LARGE = 300;
/** これより狭い棟（m²）は物置や車庫なので、手本にしない */
const LEAST = 50;

/** メッシュの足形の広さ（m²）と、屋根の平均の高さ（m）。side＝座標 1 の長さ（m） */
export function roofOf(xy: ArrayLike<number>, z: ArrayLike<number>, tris: ArrayLike<number>, side: number): { area: number; high: number } {
	let area = 0,
		sum = 0;
	for (let i = 0; i < tris.length; i += 3) {
		const a = tris[i],
			b = tris[i + 1],
			c = tris[i + 2],
			mid = (z[a] + z[b] + z[c]) / 3;
		if (mid < 0.5) continue; // 床
		const s =
			Math.abs(
				(xy[2 * b] - xy[2 * a]) * (xy[2 * c + 1] - xy[2 * a + 1]) - (xy[2 * c] - xy[2 * a]) * (xy[2 * b + 1] - xy[2 * a + 1]),
			) / 2;
		area += s;
		sum += s * mid;
	}
	return { area: area * side * side, high: area > 0 ? sum / area : 0 };
}

const median = (a: number[]): number => a.sort((p, q) => p - q)[a.length >> 1];

/** 高さの分かる棟の一覧 → 「この場所・この広さの棟の高さ（m）」を答える物。手本が足りなければ 0 */
export function neighbours(all: Known[]): (x: number, y: number, area: number) => number {
	const grid = new Map<string, Known[]>(),
		key = (x: number, y: number) => `${x},${y}`;
	for (const k of all) {
		if (!(k.high > 0) || k.area < LEAST) continue;
		const at = key(Math.floor(k.x / REACH), Math.floor(k.y / REACH)),
			cell = grid.get(at);
		if (cell) cell.push(k);
		else grid.set(at, [k]);
	}
	return (x, y, area) => {
		const near: { far: number; k: Known }[] = [],
			cx = Math.floor(x / REACH),
			cy = Math.floor(y / REACH);
		for (let i = cx - 1; i <= cx + 1; i++)
			for (let j = cy - 1; j <= cy + 1; j++)
				for (const k of grid.get(key(i, j)) ?? []) {
					const far = Math.hypot(k.x - x, k.y - y);
					if (far < REACH) near.push({ far, k });
				}
		near.sort((p, q) => p.far - q.far);
		// 広さの近い棟（半分〜2 倍）を先に見る。足りなければ、近い順に広さを問わず
		const like = near.filter(({ k }) => k.area > area / 2 && k.area < area * 2).slice(0, LIKE),
			use = like.length >= FEW || area >= LARGE ? like : near.slice(0, ANY);
		return use.length >= FEW ? median(use.map(({ k }) => k.high)) : 0;
	};
}
