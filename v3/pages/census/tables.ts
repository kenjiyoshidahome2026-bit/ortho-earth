// 国勢調査の表（tools/make-census.mjs が 1 つにまとめた物）と、bucket に在る大きい表の読み口。drill.ts を import() する時に、一緒に読む。
import { load } from "../../japan/data.ts";
import { asset } from "../../src/home.ts";

export const API = "https://api.ortho-earth.com";
export interface Place {
	code: string;
	pref: string;
	prefName: string;
	name: string;
	pop: number;
	male: number;
	female: number;
	hh: number;
	area: number;
	density: number;
}
/** pop＝[総数, 男, 女] */
export interface CensusPop2025 {
	pop: number[];
	pop2020: number;
	popChange: number;
	hh: number;
	hh2020: number;
}
interface Stats {
	pop?: number[];
	hh?: number;
	ind?: number[];
	occ?: number[];
	eco?: number[];
}
export interface CensusStats2015 extends Stats {
	pop: number[];
	hh: number;
}
interface Household {
	fam?: number[];
	own?: number[];
	dwell?: number[];
}
type Table<T> = Record<string, T>;
interface All {
	manifest: Place[];
	pop2025: Table<CensusPop2025>;
	pop2020: Table<number[]>;
	stats2020: Table<Stats>;
	stats2015: Table<CensusStats2015>;
	ages2020: Table<number[]>;
	ages2015: Table<number[]>;
	household2020: Table<Household>;
	household2015: Table<Household>;
	kana: Table<string>;
	diff: Table<number[]>;
	/** [YYYYMMDD, コード, 説明] */ history: [number, string, string][];
	/** 町丁目の境が在る市区町村 */ towns: { code: string; name: string }[];
	wiki: Table<string>;
	shicho: Table<string>;
	gun: Table<string>;
	farms: string[];
	shared: Table<string>;
}
const utf8 = (b: Uint8Array): string => new TextDecoder().decode(b),
	all = JSON.parse(utf8(await load(asset("pages/census.json.gz")))) as All;
export const {
	manifest: CENSUS_MANIFEST,
	pop2025: CENSUS_2025_POP,
	pop2020: CENSUS_2020_POP,
	stats2020: CENSUS_2020_STATS,
	stats2015: CENSUS_2015_STATS,
	ages2020: CENSUS_2020_AGES,
	ages2015: CENSUS_2015_AGES,
	household2020: CENSUS_2020_HOUSEHOLD,
	household2015: CENSUS_2015_HOUSEHOLD,
	kana: CENSUS_KANA,
	diff: SMALL_AREA_DIFF,
	history: CITY_HISTORY,
	towns: ESTAT_MANIFEST,
	wiki: WIKI,
	farms: FARMS,
	shicho: CENSUS_SHICHO,
	gun: CENSUS_GUN,
} = all;
/** 小地域の人口・長い推移・郵便番号 */
export const fetchShared = async (name: string): Promise<string> => utf8(await load(`${API}/bucket/${all.shared[name]}`));
