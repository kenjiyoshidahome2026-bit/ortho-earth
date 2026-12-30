// 一覧の並べ替えと絞り込みの表（v2 の apps/world の model.ts と同じ）。言葉は英語の鍵で、頁の言葉の表が訳す。
export interface Sort {
	label: string;
	member: Stat | "name" | "area";
	/** 小さい方から */ up?: boolean;
	unit?: string;
	/** 表に出す年の数 */ show?: number;
	/** 小数の桁 */ digits?: number;
	/** 長い名前 */ long?: string;
	/** 出所 */ from?: string;
}
export const STATS = ["population", "gdp", "gdppc", "gni", "gnipc", "ppp", "ppppc", "hdi", "gpi", "homicide"] as const;
export type Stat = (typeof STATS)[number];
const UN = "United Nations Population Division",
	WB = "World Bank",
	IMF = "World Bank / IMF";
export const SORTS: Sort[] = [
	{ label: "Name", member: "name", up: true },
	{ label: "Area", member: "area", unit: "km²" },
	{ label: "Population", member: "population", show: 5, from: UN },
	{ label: "GDP", member: "gdp", show: 5, unit: "M US$", from: IMF, long: "Nominal GDP" },
	{ label: "GDP/C", member: "gdppc", show: 5, unit: "US$", from: IMF, long: "GDP per Capita" },
	{ label: "GNI", member: "gni", unit: "M US$", from: WB, long: "Nominal GNI" },
	{ label: "GNI/C", member: "gnipc", unit: "US$", from: WB, long: "GNI per Capita" },
	{ label: "PPP", member: "ppp", unit: "M US$", from: IMF, long: "GDP (PPP)" },
	{ label: "PPP/C", member: "ppppc", unit: "US$", from: IMF, long: "GDP (PPP) per Capita" },
	{ label: "HDI", member: "hdi", digits: 3, from: "Human Development Report, UNDP", long: "Human Development Index" },
	{
		label: "GPI",
		member: "gpi",
		up: true,
		digits: 3,
		from: "Institute for Economics and Peace (via Wikipedia)",
		long: "Global Peace Index",
	},
	{
		label: "Homicide",
		member: "homicide",
		up: true,
		show: 5,
		digits: 2,
		unit: "/100k",
		from: "World Bank (UNODC)",
		long: "Intentional homicide rate",
	},
];
export const REGIONS: [string, string][] = [
	["Whole World", "0"],
	["Asia", "3"],
	["Europe", "1"],
	["Africa", "2"],
	["North America", "4"],
	["South America", "5"],
	["Oceania/Antarctica", "6"],
];
/** 名前・印・国の鍵の並び（無ければ、台帳の欄で決まる） */
export const FILTERS: string[][] = [
	["No filter", ""],
	["UN member states", "un"],
	["UN non-self-governing territories", "NSGT", "EH|VI|AI|VG|KY|SH|TC|BM|FK|MS|GI|AS|GU|TK|NC|PN|PF"],
	["UN permanent members", "UN5", "CN|FR|GB|RU|US"],
	["Overseas territories", "territory"],
	["Disputed / unrecognized states", "conflict"],
	["Olympic members", "ioc"],
	["ISO 3166-1 countries", "iso"],
	["G7", "G7", "CA|DE|FR|GB|IT|JP|US"],
	["G20", "G20", "CA|DE|FR|GB|IT|JP|US|AR|AU|BR|CN|ID|IN|KR|MX|RU|SA|TR|ZA"],
	[
		"G77",
		"G77",
		"AF|DZ|AR|BD|BJ|BO|BR|BF|BI|KH|CM|CF|TD|CL|CO|CG|CD|CR|DO|EC|EG|ER|SV|ET|GA|GH|GT|GN|HT|HN|IN|ID|IR|IQ|JM|JO|KE|KW|LA|LB|LR|LY|MG|MY|ML|MR|MX|MA|MM|NP|NI|NE|NG|PK|PA|PY|PE|PH|RW|SA|SN|SL|SO|LK|SD|SY|TZ|TH|TG|TT|TN|UG|UY|VE|VN|YE|AO|AG|AZ|BS|BH|BB|BZ|BT|BW|BN|CN|CV|KM|CI|CU|DJ|DM|GQ|SZ|FJ|GM|GD|GW|GY|KI|LS|MW|MV|MH|MU|FM|MN|MZ|NA|KP|NR|OM|PS|PG|QA|KN|LC|VC|WS|ST|SC|SG|SB|ZA|SS|SR|TJ|TL|TO|TM|AE|VU|ZM|ZW",
	],
	["EU", "EU", "AT|BE|BG|CY|CZ|DE|DK|EE|ES|FI|FR|GR|HR|HU|IE|IT|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK"],
	["CIS", "CIS", "RU|BY|MD|GE|AM|AZ|KZ|UZ|TM|TJ|KG"],
	[
		"AU",
		"AU",
		"AO|BF|BI|BJ|BW|CD|CF|CG|CI|CM|CV|DJ|DZ|EG|ER|ET|GA|GH|GM|GN|GQ|GW|KE|KM|LR|LS|LY|MA|MG|ML|MR|MU|MW|MZ|NA|NE|NG|RW|SC|SD|SL|SN|SO|SS|ST|SZ|TD|TG|TN|TZ|UG|ZA|ZM|ZW|B28",
	],
	["ASEAN", "ASEAN", "BN|ID|KH|LA|MM|MY|PH|SG|TH|VN"],
	["NAFTA", "NAFTA", "CA|US|MX"],
	["BRICS", "BRICS", "BR|RU|IN|CN|ZA|IR|EG|AE|ET"],
	["MIKTA", "MIKTA", "MX|ID|KR|TR|AU"],
	["NEXT11", "NEXT11", "IR|ID|EG|TR|NG|PK|BD|PH|VN|MX|KR"],
	["CIVETS", "CIVETS", "CO|ID|VN|EG|TR|ZA"],
	["OECD", "OECD", "US|GB|FR|DE|IT|CA|ES|PT|NL|BE|LU|SE|DK|NO|IS|IE|CH|AT|GR|TR|JP|FI|AU|NZ|MX|CZ|HU|PL|KR|SK|CL|SI|IL|EE|LV|LT|CO|CR"],
	["PIF", "PIF", "AU|NZ|PG|FJ|WS|SB|VU|TO|NR|TV|FN|PW|MH|KI|CK|NU|PF|NC"],
	["NATO", "NATO", "AL|BE|BG|CA|CZ|DE|DK|EE|ES|FI|FR|GB|GR|HR|HU|IS|IT|LT|LU|LV|ME|MK|NL|NO|PL|PT|RO|SI|SK|TR|US"],
	["OPEC", "OPEC", "IQ|IR|KW|SA|VE|LY|AE|DZ|NG|GA|GQ|CG"],
	["TPP", "TPP", "BN|SG|NG|CL|CA|JP|MY|MX|PE|VN|AU|GB"],
	["SCO", "SCO", "CN|RU|KZ|KG|TJ|UZ|IN|PK|IR|BY"],
	["QUAD", "QUAD", "JP|US|AU|IN"],
];
