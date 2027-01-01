// 高さの記録が無い建物の高さの決め（描く側 buildings.ts と、押した時に探す側 healpix-query.ts が同じ値を使う・2027-01-02）
/** 物置・車庫とみなす足形の広さ（m²・未満）と、その高さ（m）。LoD2 で測った建物（ドイツ・フィンランド・スロベニアほか約 1,100 万棟・2027-01-02）の高さの中央値＝50 m² 未満は 3.4〜4.9 m・60〜100 m² は 8〜9 m */
export const SMALL_BUILDING = { smallArea: 50, smallHeight: 3 } as const;
/** 高さの記録が無い棟の高さ（m）。area＝足形の広さ（m²） */
export const assumedHeight = (B: { defaultHeight?: number | null; smallArea?: number | null; smallHeight?: number | null }, area: () => number): number => B.smallArea && B.smallHeight && area() < B.smallArea ? B.smallHeight : B.defaultHeight || 10;
