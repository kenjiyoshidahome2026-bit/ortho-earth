// 水星・金星・火星の地名（IAU 採択名・USGS Gazetteer of Planetary Nomenclature・パブリックドメイン）：public/sky/<星>-names.json と <星>-names/ja.json
// 使い方：node tools/make-planet-names.mjs <dir>。<dir> に https://asc-planetarynames-data.s3.us-west-2.amazonaws.com/<MARS など>_nomenclature_center_pts.kmz を展開した .kml を置く。
// 形は月の地名（make-sky.mjs）と同じ：[英名, 記号, 直径 km, 経度, 緯度, 番号]。明暗だけの模様（AL）は入れない。日本語は、通りのよい名前だけをここに書く（無い物は IAU の名前のまま）
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const OUT = new URL("../public/sky/", import.meta.url),
	round = (v, n) => Math.round(v * n) / n;
const JA = {
	mars: `Olympus Mons=オリンポス山|Alba Mons=アルバ山|Arsia Mons=アルシア山|Pavonis Mons=パヴォニス山|Ascraeus Mons=アスクレウス山|Elysium Mons=エリシウム山|Tharsis Montes=タルシス三山|Aeolis Mons=アイオリス山|Valles Marineris=マリネリス峡谷|Kasei Valles=カセイ峡谷|Ares Vallis=アレス峡谷|Mangala Valles=マンガラ峡谷|Ma'adim Vallis=マアディム峡谷|Noctis Labyrinthus=ノクティス迷宮|Candor Chasma=カンドル谷|Coprates Chasma=コプラテス谷|Ius Chasma=イウス谷|Melas Chasma=メラス谷|Ophir Chasma=オフィル谷|Eos Chasma=エオス谷|Hellas Planitia=ヘラス平原|Argyre Planitia=アルギル平原|Isidis Planitia=イシディス平原|Elysium Planitia=エリシウム平原|Amazonis Planitia=アマゾニス平原|Utopia Planitia=ユートピア平原|Acidalia Planitia=アキダリア平原|Chryse Planitia=クリュセ平原|Arcadia Planitia=アルカディア平原|Meridiani Planum=メリディアニ平原|Planum Boreum=北極高原|Planum Australe=南極高原|Syria Planum=シリア高原|Solis Planum=ソリス高原|Sinai Planum=シナイ高原|Hesperia Planum=ヘスペリア高原|Lunae Planum=ルナ高原|Syrtis Major Planum=大シルチス高原|Arabia Terra=アラビア大陸|Noachis Terra=ノアキス大陸|Terra Sabaea=サバエア大陸|Terra Cimmeria=キンメリア大陸|Terra Sirenum=シレヌム大陸|Aonia Terra=アオニア大陸|Tempe Terra=テンペ大陸|Xanthe Terra=クサンテ大陸|Tyrrhena Terra=ティレナ大陸|Margaritifer Terra=マルガリティファー大陸|Gale=ゲール|Jezero=ジェゼロ|Gusev=グセフ|Schiaparelli=スキャパレリ|Huygens=ホイヘンス|Cassini=カッシーニ|Newton=ニュートン|Copernicus=コペルニクス|Kepler=ケプラー|Galle=ガレ|Holden=ホールデン|Lowell=ローウェル|Korolev=コロリョフ|Endeavour=エンデバー|Victoria=ヴィクトリア`,
	mercury: `Caloris Planitia=カロリス平原|Caloris Montes=カロリス山地|Borealis Planitia=ボレアリス平原|Suisei Planitia=スイセイ平原|Odin Planitia=オーディン平原|Tir Planitia=ティル平原|Sobkou Planitia=ソブコウ平原|Discovery Rupes=ディスカバリー断崖|Beagle Rupes=ビーグル断崖|Enterprise Rupes=エンタープライズ断崖|Rembrandt=レンブラント|Beethoven=ベートーヴェン|Tolstoj=トルストイ|Shakespeare=シェイクスピア|Rachmaninoff=ラフマニノフ|Raditladi=ラディトラディ|Raphael=ラファエロ|Homer=ホメロス|Goethe=ゲーテ|Mozart=モーツァルト|Bach=バッハ|Vivaldi=ヴィヴァルディ|Haydn=ハイドン|Verdi=ヴェルディ|Debussy=ドビュッシー|Michelangelo=ミケランジェロ|Dostoevskij=ドストエフスキー|Kuiper=カイパー|Renoir=ルノワール|Monet=モネ|Picasso=ピカソ|Dali=ダリ|Dürer=デューラー|Matisse=マティス|Cervantes=セルバンテス|Dickens=ディケンズ|Mark Twain=マーク・トウェイン|Hokusai=北斎|Bashō=芭蕉|Murasaki=紫式部|Hiroshige=広重|Sōtatsu=宗達|Sōseki=漱石|Zeami=世阿弥|Futabatei=二葉亭|Harunobu=春信|Kenkō=兼好|Saikaku=西鶴|Kyōsai=暁斎`,
	venus: `Aphrodite Terra=アフロディーテ大陸|Ishtar Terra=イシュタル大陸|Lada Terra=ラダ大陸|Maxwell Montes=マクスウェル山|Akna Montes=アクナ山地|Freyja Montes=フレイヤ山地|Danu Montes=ダヌ山地|Lakshmi Planum=ラクシュミ高原|Maat Mons=マアト山|Ozza Mons=オッザ山|Sapas Mons=サパス山|Gula Mons=グラ山|Sif Mons=シフ山|Rhea Mons=レア山|Theia Mons=テイア山|Idunn Mons=イドゥン山|Alpha Regio=アルファ地域|Beta Regio=ベータ地域|Atla Regio=アトラ地域|Ovda Regio=オヴダ地域|Thetis Regio=テティス地域|Phoebe Regio=フェーベ地域|Themis Regio=テミス地域|Eistla Regio=エイストラ地域|Guinevere Planitia=グィネヴィア平原|Sedna Planitia=セドナ平原|Atalanta Planitia=アタランタ平原|Lavinia Planitia=ラヴィニア平原|Niobe Planitia=ニオベ平原|Rusalka Planitia=ルサルカ平原|Aino Planitia=アイノ平原|Helen Planitia=ヘレン平原|Leda Planitia=レダ平原|Diana Chasma=ディアナ谷|Dali Chasma=ダリ谷|Devana Chasma=デヴァナ谷|Artemis Chasma=アルテミス谷|Baltis Vallis=バルティス峡谷|Mead=ミード|Cleopatra=クレオパトラ`,
};
const plain = (s) =>
	s
		.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
		.replace(/&apos;/g, "'")
		.replace(/&quot;/g, '"')
		.replace(/&amp;/g, "&")
		.replace(/’/g, "'")
		.trim();
for (const [body, text] of Object.entries(JA)) {
	const kml = readFileSync(`${process.argv[2]}/${body.toUpperCase()}_nomenclature_center_pts.kml`, "utf8"),
		list = [];
	for (const p of kml.split("<Placemark").slice(1)) {
		const get = (k) => plain(new RegExp(`<SimpleData name="${k}">([^<]*)<`).exec(p)?.[1] ?? ""),
			code = get("code");
		if (code === "AL") continue;
		const lon = +get("center_lon");
		list.push([
			plain(/<name>([^<]*)</.exec(p)[1]),
			code,
			round(+get("diameter"), 100),
			round(lon > 180 ? lon - 360 : lon, 1e4),
			round(+get("center_lat"), 1e4),
			+get("link").split("/").pop(),
		]);
	}
	list.sort((a, b) => a[5] - b[5]);
	const ja = {},
		missing = [];
	for (const [en, name] of text.split("|").map((s) => s.split("="))) {
		const f = list.find((f) => f[0] === en);
		if (f) ja[f[5]] = name;
		else missing.push(en);
	}
	mkdirSync(new URL(`${body}-names/`, OUT), { recursive: true });
	writeFileSync(new URL(`${body}-names.json`, OUT), JSON.stringify(list) + "\n");
	writeFileSync(new URL(`${body}-names/ja.json`, OUT), JSON.stringify(ja) + "\n");
	console.log(
		body,
		list.length,
		"names",
		Object.keys(ja).length,
		"in Japanese",
		missing.length ? "not found: " + missing.join(", ") : "",
	);
}
