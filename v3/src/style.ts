// 地図の見た目。色と太さは unmap-equaltiles（v2 の packages/hpxmap/src/style.ts）から。数はここだけで変える。
// zoom は camera.ts の目盛り。[z, 値] の並びは間を線形につなぐ。
export type Stops = readonly (readonly [number, number])[];
export const at = (s: Stops, z: number): number => {
	if (z <= s[0][0]) return s[0][1];
	for (let i = 1; i < s.length; i++)
		if (z <= s[i][0]) return s[i - 1][1] + ((s[i][1] - s[i - 1][1]) * (z - s[i - 1][0])) / (s[i][0] - s[i - 1][0]);
	return s[s.length - 1][1];
};

export const LAND = "#f2efe8",
	WATER = "#b2cad9",
	RIVER = "#9dbbd0";
export const GREEN: Record<string, string> = {
	park: "#d6e6c8",
	forest: "#d9e6cf",
	grass: "#e6ecd6",
	golf_course: "#e6ecd6",
	cemetery: "#e6ecd6",
};
/** 緑が現れる所。束が森を持つのは段 6 から（公園・草地は 8 から）＝それより粗いタイルには緑が無い。
 *  だから緑の濃さは画素ごとの zoom で決め、粗いタイルが画面に出なくなる zoom（tiles.ts の lastZoom）から fade の幅で濃くする＝段の境に緑の線が出ない。
 *  公園と草地は色が薄いので、絵の段ごとに少しずつ濃くするだけ（small＝段 8 から） */
export const GREENS = { order: 6, fade: 1.2, smallOrder: 8, small: [0.45, 0.75, 1] as const };
export const BUILDING = [0.863, 0.839, 0.804] as const;
/** 選んだ建物 */
export const CHOSEN = "#5c9ef5";

/** 標高の色 [m, 色]。寄るほど低地は地の色へ戻す（NEAR） */
export const RAMP: readonly (readonly [number, string])[] = [
	[0, "#cfe2bd"],
	[150, "#dfe6c0"],
	[400, "#ebe5bd"],
	[800, "#e8d6ae"],
	[1500, "#dcc29f"],
	[2500, "#cdb39c"],
	[3500, "#d6ccc4"],
	[5000, "#f4f1ee"],
];
export const RAMP_NEAR: typeof RAMP = [
	[0, LAND],
	[80, LAND],
	[250, "#e4e9c6"],
	[500, "#ebe5bd"],
	[900, "#e8d6ae"],
	[1500, "#dcc29f"],
	[2500, "#cdb39c"],
	[3500, "#d6ccc4"],
	[5000, "#f4f1ee"],
];
export const SEA_RAMP: typeof RAMP = [
	[-8000, "#5f86ad"],
	[-6000, "#6c92b7"],
	[-4500, "#7a9fc1"],
	[-3000, "#8aadca"],
	[-1500, "#99b9d1"],
	[-200, "#a8c4d6"],
	[0, WATER],
];
/** 色の濃さと、低地を地の色へ戻す境 */
export const TINT: Stops = [
		[11, 0.55],
		[13, 0],
	],
	TINT_NEAR_ZOOM = 6.5;
/** 海の深さの色の濃さ */
export const SEA_TINT: Stops = [
	[5, 1],
	[8, 0],
];
/** 陰影の濃さ・光の来る方角（度・北から時計回り）・色 [r, g, b, 濃さ]。unmap-equaltiles と同じ値 */
export const SHADE = 0.45,
	SHADE_FROM = 335,
	SHADE_COLORS = { shadow: [74, 66, 56, 0.7], light: [255, 255, 255, 0.4], accent: [58, 52, 44, 0.7] } as const;
/** 勾配の強調（引くほど山がなだらかになる分を補う）。標高の束は段 9 まで＝zoom 12 から先は変えない */
export const SHADE_SLOPE: Stops = [
	[2, 14],
	[6, 6.5],
	[10, 2.8],
	[12, 2],
];
/** 他の星の勾配の強調 */
export const RELIEF_SLOPE: Stops = [
	[2, 14],
	[6, 6],
	[10, 2.2],
	[13, 1.4],
];

export interface Road {
	kinds: readonly string[];
	/** kind_detail で絞る */ detail?: readonly string[];
	from: number;
	/** ここから zoom 1 つ分で消える */ to?: number;
	/** from の手前の、細く現れる区間（既定 1） */ soft?: number;
	color: string;
	width: Stops;
	casing?: { from: number; color: string; add: Stops };
}
/** トンネル：点線（太さの倍数で、線と間）と濃さ。入口と出口の間が short（m）より短く、shallow（m）より浅い所は、地面の上に描く。他は地中の直線で、steep＝視線の下向き（cos）がこの間で消える（傾けると山の中＝見えない） */
export const TUNNEL = { on: 1, off: 1.6, from: 13, strength: 0.6, short: 300, shallow: 8, steep: [0.5, 0.82] as const };
/** 下から順に描く */
export const ROADS: readonly Road[] = [
	// 引いた時の線（Sources.world）。zoom 2 より引けば出さない
	{
		kinds: ["ne_river"],
		from: 3,
		to: 6,
		color: "#8fb3cc",
		width: [
			[3, 0.5],
			[6, 1],
		],
	},
	{
		kinds: ["admin1"],
		from: 4,
		to: 7,
		soft: 0.5,
		color: "#c9bfcb",
		width: [
			[4, 0.5],
			[7, 0.8],
		],
	},
	{
		kinds: ["maritime"],
		from: 4,
		to: 6,
		soft: 0.5,
		color: "#8fa9bb",
		width: [
			[4, 0.5],
			[6, 0.6],
		],
	},
	{
		kinds: ["disputed"],
		from: 2.5,
		to: 7,
		soft: 0.5,
		color: "#8a5f80",
		width: [
			[3, 0.7],
			[7, 1.2],
		],
	},
	{
		kinds: ["border"],
		from: 2.5,
		to: 7,
		soft: 0.5,
		color: "#a08fab",
		width: [
			[3, 0.7],
			[7, 1.3],
		],
	},
	{
		kinds: ["path"],
		from: 16,
		color: "#ddd6cb",
		width: [
			[15, 0.5],
			[18, 1.6],
			[21, 4],
		],
	},
	{
		kinds: ["minor_road"],
		detail: ["service", "pedestrian"],
		from: 15,
		color: "#d8d0c3",
		width: [
			[14, 0.8],
			[16, 1.6],
			[18, 4],
			[21, 7],
		],
	},
	{
		kinds: ["minor_road"],
		from: 14,
		color: "#d8d0c3",
		width: [
			[14, 0.8],
			[16, 1.8],
			[18, 4],
			[21, 7],
		],
	},
	{
		kinds: ["rail"],
		from: 9,
		color: "#a9a2ae",
		width: [
			[9, 0.4],
			[13, 0.9],
			[16, 1.4],
			[18, 2.2],
			[21, 5],
		],
	},
	{
		kinds: ["major_road"],
		from: 8,
		color: "#d4c4a6",
		width: [
			[8, 0.4],
			[12, 1],
			[14, 1.8],
			[16, 3.2],
			[18, 7],
			[21, 11],
		],
		casing: {
			from: 14,
			color: "#bfae8e",
			add: [
				[14, 1],
				[18, 2],
				[21, 2.5],
			],
		},
	},
	{
		kinds: ["highway"],
		from: 6,
		color: "#e0a66f",
		width: [
			[6, 0.5],
			[8, 0.8],
			[11, 1.4],
			[14, 2.6],
			[16, 4.2],
			[18, 9],
			[21, 14],
		],
		casing: {
			from: 12,
			color: "#c98c55",
			add: [
				[12, 1.2],
				[18, 2],
				[21, 3],
			],
		},
	},
	{
		kinds: ["aerialway"],
		from: 11,
		color: "#6f6a78",
		width: [
			[11, 0.6],
			[14, 1.1],
			[17, 1.8],
			[20, 3],
		],
	}, // 索道（ロープウェイ・リフト）。送電線と同じ束（Sources.power）
];
export const RIVERS: Record<string, { from: number; width: Stops }> = {
	river: {
		from: 10,
		width: [
			[10, 0.6],
			[13, 1.2],
			[16, 2.4],
		],
	},
	canal: {
		from: 13,
		width: [
			[13, 0.8],
			[16, 1.8],
		],
	},
	stream: {
		from: 15,
		width: [
			[15, 0.8],
			[18, 2],
		],
	},
};

/** 引いた時の湖を絵に入れるのは、この zoom の絵まで */
export const LAKES_TO = 7;

/** 建物ごとの細かい形：出す zoom・注視点からの距離（m）・同時に出す棟、バイト、三角形の上限（v2 と同じ） */
export const MODELS3 = { from: 17, range: 800, max: 24, bytes: 48e6, triangles: 1.5e6 };
/** 建物：立つ前の足形も出す zoom（feet。それより引いた所は、立つ棟だけを、軽い束から読んで GPU に置く）・立ち始めに立つ棟の高さ（tall m）・遠くまで出す範囲（注視点までの距離の倍）・高さの無い建物の高さ（m） */
export const BUILDINGS = {
	feet: 16,
	tall: 150,
	range: 5,
	maxTiles: 60,
	/** 目からこれより遠い（m）タイルは、軽い箱の束（Sources.far）から読む */ near: 2000,
	/** 一番高い棟（m）＝選ぶ時に、どのタイルを調べるか */ highest: 900,
	defaultHeight: 10,
	/** 高さの無い建物のうち、足形がこれ（m²）より狭い物の高さ（m） */ small: 50,
	smallHeight: 3,
	/** 立つ前の足形を、何 m 手前の物として地面と比べるか */ lift: 3,
};

/** 建物を立てる区間（zoom）：from で BUILDINGS.tall より高い棟だけが立ち、寄るほど下限が下がって all で全部立つ。下がり方は bend 乗（usual は z16 で 50 m）。usual の all は、本当の高さ（5 m ほど）で入っている家が、高さの無い建物の箱（10 m）と同じ所で立つように決めた。lite＝低スペックモード */
export const RISE = {
	usual: { from: 15, all: 16.6, bend: Math.log(3) / Math.log(1.6 / 0.6) },
	lite: { from: 16, all: 17, bend: 2 },
} as const;
export const riseFrom = (lite: boolean): number => (lite ? RISE.lite : RISE.usual).from;
/** この zoom で立つ、一番低い棟の高さ（m）。この 0.8 倍から伸び始める */
export const leastTall = (zoom: number, lite: boolean): number => {
	const { from, all, bend } = lite ? RISE.lite : RISE.usual;
	return BUILDINGS.tall * Math.min(1, Math.max(0, (all - zoom) / (all - from))) ** bend;
};
/** 描く側と選ぶ側に渡す、立つ棟の下限（m）。負＝立たない棟の足形は出さない */
export const standing = (zoom: number, lite: boolean): number => leastTall(zoom, lite) * (zoom < BUILDINGS.feet ? -1 : 1);
/** 引いた所で GPU に置く棟の高さ（m）＝足形を出す zoom までに伸び始める棟 */
export const TALL_ONLY = 0.8 * leastTall(BUILDINGS.feet, false);

/** 網の作り方（足し合わせる）：遠い建物用の軽い箱から・引いた所で立つ高い棟だけ。三角形の番号は、作り方ごとに違う */
export const FAR = 1,
	TALL = 2;

/** 低スペックモード：画面の上でこの高さ（CSS px）に満たない建物は描かない・木の細かい形を使う高さと、これより小さく見える所から間引く高さ（px。木は tree m と見る）・間引いても残す割合・影の絵の画素のこの倍に満たない建物は影を落とさない・届いた建物の影を足す間隔（ms）・影の絵の範囲の余り（倍。広いほど、動く間に描き直す回数が減る）・地面の格子を 1 つおきにする段と起伏（タイルの幅に対する割合）・注視点より遠い地面のタイルを粗くする強さ（0＝しない）・道を地面の絵に描き込む時（ground.ts の pave）：絵の目安の zoom がこれ以上のタイルだけ・絵だけに描く種類（残り＝高速道路と境は、遠くで線に替わる）・縮めた絵も描き直す段の数・線で描く時より太くする倍（絵は画面で 0.6〜1.2 倍に縮む）・細い道（from が 14 以上）が現れるのを遅らせる zoom・これ（m）より深いトンネルは線のまま・注視点より遠い道を細くし、細い種類から消す強さ */
export const LITE = {
	building: 11,
	tree: 8,
	fine: 45,
	thin: 16,
	least: 0.25,
	cast: 3,
	every: 1500,
	spare: 1.7,
	flat: [10, 0.05],
	far: 0.7,
	pave: {
		from: 11.5,
		kinds: ["path", "minor_road", "major_road", "rail"] as readonly string[],
		levels: 4,
		bold: 1.15,
		late: 0.6,
		deep: 60,
	},
	slim: 2,
};

/** 開いたファイルの、地面に立てた面：出し始める zoom・建物の束が無い時のタイルの段。広い面と模型は、いつも出す */
export const SOLIDS = { from: 14, order: 13 } as const;

/** 影（色は air.ts の shadeTone）：太陽の高さがこの間（度）で現れる（日の入りの側では、同じ割合で日なたも影の色へ沈む＝影が消えた時には全部が日陰）・傾けた時に遠くの 1 枚が延びる割合（注視点までの距離の倍）・範囲の余り（倍）・範囲に見込む起伏の割合・影の絵の 1 辺（力の足りない端末）・届いた建物の影を足す間隔（ms）。力のある端末では：影の絵の 1 辺 fine・太陽の見かけの半径 disc（度）・ぼかす円の半径の上限 blur（影の絵の画素）・落とす物を探す点の数 block・ならす点の数 soft */
export const SHADOW = {
	low: [0.3, 5] as const,
	reach: 1.8,
	spare: 1.2,
	relief: 0.35,
	size: 2048,
	small: 1024,
	every: 120,
	fine: 4096,
	disc: 0.267,
	blur: 6,
	block: 12,
	soft: 24,
};

/** 山の影（ridge.ts）：現れる zoom の区間・格子の升の数（1 辺）と、元の標高の格子・遠くの格子の広さ（倍）・手前の格子の半分の幅の下限と、一番広い格子が届く所（m）・作り直す太陽の動き（度）・影の縁のぼかし（1 升で光が下る高さに対する割合） */
export const RIDGE = { show: [9.5, 11] as const, size: 512, base: 768, step: 4, least: 8192, reach: 120000, turn: 0.25, soft: 0.35 };

/** 木：育つ zoom の区間（真上からは出さない）・色（薄めに）・道と水の線の半分の幅（m・ここへは立てない） */
export const TREES = {
	grow: [17.6, 18.2] as const,
	conifer: [0.82, 0.89, 0.79],
	broadleaf: [0.86, 0.92, 0.82],
	clear: { highway: 7, major_road: 5, minor_road: 3.5, path: 1.5, rail: 3, river: 6, canal: 4, stream: 2, ditch: 1, drain: 1 } as Record<
		string,
		number
	>,
};
/** 鉄塔と電線：鉄塔が立つ区間・電線が現れる区間・色・たるみ（径間に対する割合）・電線の太さ（CSS px）・電線の間隔 gap m が fade px より細かく見える遠くでは消す */
export const WIRES = {
	from: 16,
	rise: [16, 16.5] as const,
	show: [16.5, 17] as const,
	pylon: [0.64, 0.65, 0.67],
	wire: "#b0b2b6",
	sag: 0.035,
	width: 1.2,
	gap: 8,
	fade: [2.5, 9] as const,
};

export interface PlaceStyle {
	rank: number;
	from: number;
	to: number;
	size: Stops;
	color: string;
	bold?: boolean;
	/** 字をずらす：[自分の幅・高さの倍, 字の大きさの倍] を横・縦に */ shift?: [number, number, number, number];
	/** 点の所の絵（名前は Labels.sprite の）。fit＝字に合わせて伸ばす余白（上右下左 px） */ icon?: {
		name: string;
		scale: Stops;
		at: [number, number, number, number];
		fit?: number[];
		/** 形だけの絵（SDF）の色と、縁取り（px） */ tint?: { color: string; halo: string; wide: number };
	};
	/** 点（色と半径 px・ring＝縁の色。無ければ字の縁取りと同じ）。字は点の右に置く */ dot?: { color: string; r: number; ring?: string };
	/** 字の縁取り（既定＝白） */ halo?: string;
	italic?: boolean;
	/** 地面の高さに合わせて置き直す */ drape?: boolean;
	/** 引いた地球の縁では出さない */ world?: boolean;
	/** この入り切りに従う（頁が足す字） */ group?: "facility" | "landform";
	/** 近くに同じ字が在れば出さない */ once?: boolean;
}
/** 昼の地図の字：真っ黒でも灰でもなく、地の色と陰影（SHADE_COLORS）に合う暖かい濃い茶。大事な名前ほど濃い。縁は地の色より少し明るいだけ */
export const INK = "#575049",
	MID = "#5e5750",
	SOFT = "#665f58",
	HALO = "rgba(250,248,243,.9)";
const MOON_HALO = "rgba(0,0,0,.85)";
export const PLACES: Record<string, PlaceStyle> = {
	// 引いた時の地名（Sources.world）。出始めと字の大きさは 1 件ごとに束が持つ（minzoom・size）
	country: { rank: 0, from: 2, to: 7, size: [[0, 12]], color: INK, bold: true, world: true },
	capital: { rank: 1, from: 2, to: 5.5, size: [[0, 10.5]], color: INK, dot: { color: "#c8443c", r: 3 }, world: true },
	metro: { rank: 2, from: 2, to: 5.5, size: [[0, 10]], color: INK, dot: { color: "#ffffff", r: 2.6, ring: INK }, world: true },
	city: {
		rank: 1,
		from: 5.5,
		to: 16,
		size: [
			[5, 12],
			[8, 13],
			[13, 17],
		],
		color: INK,
		bold: true,
	},
	town: {
		rank: 2,
		from: 9,
		to: 17,
		size: [
			[10, 12],
			[15, 15],
		],
		color: INK,
	},
	village: {
		rank: 3,
		from: 11,
		to: 18,
		size: [
			[13, 11],
			[16, 13],
		],
		color: MID,
	},
	suburb: {
		rank: 3,
		from: 12,
		to: 18,
		size: [
			[13, 11],
			[16, 13],
		],
		color: MID,
	},
	station: {
		rank: 4,
		from: 13,
		to: 21,
		size: [
			[13, 11],
			[18, 13],
		],
		color: SOFT,
	},
	quarter: {
		rank: 5,
		from: 14,
		to: 21,
		size: [
			[14, 11],
			[18, 12],
		],
		color: SOFT,
	},
	neighbourhood: {
		rank: 5,
		from: 14,
		to: 21,
		size: [
			[14, 11],
			[18, 12],
		],
		color: SOFT,
	},
	// 月と惑星の地名（v2 の月の頁と同じ：ティコと惑星の名所が先・海・着陸地点・他。出始めは大きさで決まる＝names.ts）
	tycho: { rank: 0, from: -2, to: 21, size: [[0, 12.5]], color: "#ffffff", halo: MOON_HALO, world: true, drape: true },
	sea: { rank: 1, from: -2, to: 21, size: [[0, 13]], color: "#ebf0fa", halo: MOON_HALO, italic: true, world: true, drape: true },
	site: { rank: 2, from: 3.5, to: 21, size: [[0, 11.5]], color: "#ffd68c", halo: MOON_HALO, world: true, drape: true },
	crater: { rank: 3, from: -2, to: 21, size: [[0, 11]], color: "#d7deeb", halo: MOON_HALO, world: true, drape: true },
	hamlet: {
		rank: 5,
		from: 14,
		to: 21,
		size: [
			[14, 11],
			[18, 12],
		],
		color: SOFT,
	},
};
/** 線に沿う名前（unmap-equaltiles と同じ）：束の層と kind・出し始める zoom・字の大きさと色。先に書いた物ほど優先 */
export const STREETS: readonly { layer: "roads" | "water"; kinds?: readonly string[]; from: number; size: number; color: string }[] = [
	{ layer: "roads", kinds: ["highway"], from: 13, size: 12, color: INK },
	{ layer: "roads", kinds: ["major_road"], from: 13, size: 12, color: INK },
	{ layer: "water", from: 13, size: 12, color: "#5f7f99" },
	{ layer: "roads", kinds: ["rail"], from: 14, size: 11, color: SOFT },
	{ layer: "roads", kinds: ["minor_road"], from: 15, size: 11, color: SOFT },
];
/** 名前を読む束の段 [この zoom から, 段]（無ければ、それより粗い一番近い段）。道の細かさではなく、名前が長くつながる段を選ぶ */
export const STREET_ORDERS = [
	[13, 10],
	[15, 11],
] as const;
/** 建物が立っている時、この傾き（度）の間で文字を消す（深い傾きでは街並みを見せる） */
export const LABEL_TILT_FADE = [40, 50] as const;
/** 建物や山の後ろの字を隠す：これより傾けた時だけ（度）・足元の周りの、隠す物に数えない広さ（m）＝地名（棟の中に在る事が多い）と、線の名前 */
export const SIGHT = { pitch: 12, place: 50, street: 8 } as const;

/** 色の束がまだ読めない星の地の色 */
export const BARE = "#77736e";
/** 衛星の絵（Sources.satellite）：この zoom の間で地図へ溶ける・引いた地球（昼・夜・雲の絵）とはこの間で替わる・海の色（浅い所・深い所）・氷の地面・その上の線の色 */
export const SATELLITE = {
	fade: [6, 7.2] as [number, number],
	ball: [2, 3] as [number, number],
	sea: ["#1d4a70", "#081c3a"],
	ice: "#eef2f6",
	line: "#f3eef8",
	bare: "#5b6044",
} as const;
/** 寄った地図の雲（オプション）：殻の高さ m・濃さが移る zoom・その前と後の濃さ（寄るほど、下の地図が読めるように透ける。殻をくぐると空の雲になる） */
export const CLOUDS = { height: 8000, thin: [6, 10] as [number, number], alpha: [0.9, 0.4], day: "#fbfcfe", night: "#39414f" } as const;
/** 引いた地球：この zoom より引けば昼・夜・雲の絵だけ、寄れば地図だけ（間はなめらかに替わる） */
export const PHOTO: [number, number] = [3, 3.5];
/** 平らな世界地図の外側：宇宙ではなく、無地の台紙 */
export const FLAT_BACK = "#2a313d";
/** 経緯線（v2 のレチクルと同じ線：10 度ごと・白。濃さは v2 の 0.5 より少し薄い。経線は南北 80 度まで、90 度ごとの 4 本だけが極へ届く）：現れる zoom・消える zoom */
export const GRATICULE = { from: [1.7, 2.2] as [number, number], to: [6.5, 7] as [number, number], alpha: 0.35 } as const;
/** 太陽光（v2 の月・惑星の頁と同じ）：昼側の強め（太陽高度 24 度以上で全開）・夜の側の明るさ・月の夜の側の地球光（満地球の時）・陰影の濃さ [zoom, 濃さ] */
/** 地図の夜（地面の暗さは air.ts）：太陽の高さの正弦がこの間（0°〜−12°）で星と空が夜へ・これより低ければ字を夜の色に・灯の絵が消える zoom（絵の細かさは約 20 km＝これより寄るとぼける。6 からは街道の線が引き継ぐ） */
export const NIGHT = { dusk: [-0.2, 0], words: -0.05, lamps: [4.4, 6], text: "#e4e8f2", halo: "rgba(8,12,24,.85)" };
/** 夜の窓明かりの数：その場所の太陽の時刻（時。24 より先は翌日）で、off の間に least 倍まで減り、on の間に元へ戻る */
export const WINDOWS = { off: [19, 25] as [number, number], on: [29, 31] as [number, number], least: 0.5 };
export const LIGHT = {
	gain: 2.5,
	night: 0.02,
	earthshine: 0.09,
	shade: [
		[2, 0.27],
		[5, 0.9],
	] as Stops,
};
