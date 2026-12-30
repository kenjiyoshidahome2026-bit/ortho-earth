/** 真上から見た外形（度）：面の組・輪の組（2 つ目からの輪は穴） */
export type Footprint = [number, number][][][];
/** 点が外形の中か（穴は外） */
export const within = (f: Footprint, x: number, y: number): boolean =>
	f.some((rings) =>
		rings.reduce((c, r) => {
			for (let i = 0, j = r.length - 1; i < r.length; j = i++)
				if (r[i][1] > y !== r[j][1] > y && x < ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) c = !c;
			return c;
		}, false),
	);
