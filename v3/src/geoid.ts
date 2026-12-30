// ジオイド高（EGM96・30 分の格子）：楕円体から測った高さ − 標高。地図の地面は標高なので、楕円体の高さで書かれた 3D Tiles・I3S から引く。
// 格子は V2 と同じ物（361 行 × 720 列・cm の int16・行ごとの差分・gzip。元は NGA の EGM96＝パブリックドメイン）で、要る時だけ読む。
const ROWS = 361,
	COLS = 720;
export type Geoid = (lon: number, lat: number) => number;
export async function geoidOf(gz: BlobPart): Promise<Geoid> {
	const d = new Int16Array(await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()),
		g = new Float32Array(ROWS * COLS);
	for (let r = 0; r < ROWS; r++) {
		let v = 0;
		for (let c = 0; c < COLS; c++) {
			v += d[r * COLS + c];
			g[r * COLS + c] = v / 100;
		}
	}
	return (lon, lat) => {
		const y = Math.min(ROWS - 1, Math.max(0, (90 - lat) * 2)),
			x = ((((lon + 180) % 360) + 360) % 360) * 2,
			r = Math.min(ROWS - 2, Math.floor(y)),
			c = Math.floor(x) % COLS,
			n = (c + 1) % COLS,
			v = y - r,
			u = x - Math.floor(x),
			at = (i: number, j: number) => g[i * COLS + j];
		return (at(r, c) * (1 - u) + at(r, n) * u) * (1 - v) + (at(r + 1, c) * (1 - u) + at(r + 1, n) * u) * v;
	};
}
