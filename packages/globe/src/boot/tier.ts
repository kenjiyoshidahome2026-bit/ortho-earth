// 起動時の裁き＝navigator と location だけで決まる純関数の集まり。app.js から動作を変えずに移した（2026-09-17）＝Node で検定できる（tests/t-tier.mjs）。
//   lowMem(nav)            … 低メモリ端末（≤4GB のスマホ帯・iOS はタッチで一律）
//   androidLowGpu({…})     … 遅い Android × WebGPU × EqualTiles＝md を点け・gndhold 500 を既定に
//   classifyTier({…})      … 非力デスクトップ（MID_TIER）／ハイスペック（HI_TIER）／スマホ・タブレット（MOBILE_UA）
//   probeGL()              … WebGL2 の生存確認＋GPU 素性の文字列（判定用の使い捨てコンテキスト）
//   fatalOverlay(mapEl, …) … 起動できない環境を白画面でなく言葉で受け止める案内
//   deadMap()              … 起動不能時に呼び側へ返す「何もしない地図」（どんな連鎖も無害に空転する Proxy）
//   ellipsoidMode({…})     … 表示の世界の形（#43）＝楕円体か球か（URL › opts.ellipsoid › 自動＝通常・HI のデスクトップだけ楕円体）
//   renderFx({…})          … 描画の質の旗（#46）＝atmosphere／pbr／ao の実効値（?pbr=1 等の URL × opts.render・既定は 0）
// ノブを変えたら台帳（docs/design/fallback-ladder.md）も更新の規律。
import { glAttrs } from "@ortho-earth/core/gpupower";   // 既定＝速い GPU（high-performance）
import { escHtml } from "../html-safe.ts";

// 低メモリ端末判定：deviceMemory は Chrome系のみ（≤4GB＝スマホ帯）。iOS/iPadOS Safari は非対応だが
// タブ1枚あたり ~1-1.5GB でOSが強制終了（落ちて自動リロード）するため、タッチ端末は一律低メモリ扱い。
// 誤検知側の被害は「同時2区・キャッシュ縮小」だけ＝安全側に倒す。
/** 判定が読む navigator の分（deviceMemory は Chrome 系だけ・userAgentData も同じ） */
export interface TierNavigator { deviceMemory?: number; maxTouchPoints: number; hardwareConcurrency?: number; userAgentData?: { mobile?: boolean } }
export const lowMem = (nav: TierNavigator): boolean => nav.deviceMemory ? nav.deviceMemory <= 4 : nav.maxTouchPoints > 1;

// 遅い Android × WebGPU × EqualTiles の既定（2026-12-23）：md（タイル常駐プール）を点け、地面アトラスの焼き直しを 500 ms 空ける（?md=1&gndhold=500 と同じ）。
// 根拠＝Galaxy Tab A9+（SM-X230・Mali-G615）で 10 分ずつ 2 回：描き直しがアルプス z12 60° 9.3/10.2 → 14.3/19.0 回/秒・東京 z15.5 60° 14.4/19.4 → 25.4/26.8 回/秒。
// 落ち・描画の喪失 0。静止の絵は 0.3% の画素が最大 29 階調違う（道と線路の縁）。地図の GPU バッファは +160〜200 MB（台帳の上限 600 MB の内側）。
// iPhone（WebKit は WebGL バッファがタブ予算に直乗り＝md OFF の理由）・WebGL2・デスクトップ・EqualTiles でない頁は従来どおり。URL の ?nomd=1・?gndhold= が勝つ
export const androidLowGpu = (o: { ua: string; lowMem: boolean; gpu: boolean; equalTiles: boolean }): boolean => o.lowMem && o.gpu && o.equalTiles && /Android/.test(o.ua);

// --- 非力デスクトップ・ティア（MID_TIER）：メモリ天井の低い機体を見抜いて PLATEAU の山を半分にする ---
// 2026-08-03 実測：Windows10 / i7 / 16GB / 内蔵HD Graphics / HDD が、コールド（キャッシュ無し）の PLATEAU 表示で
// タブごと落ちた。既定値（同時4区・常駐1.2GB・worker4本・worker内cache 2区/本）は Apple の 16GB ユニファイド機で
// 調律したもので、コールド時のピークは 16GB 機で renderer 12.3GB という自前実測がある（mesh/manager.js の bldCap のコメント）。
// なぜ deviceMemory で見抜けないか：Chrome の deviceMemory は 8 が上限＝16GB機も64GB機も 8 を返す。
// LOW_MEM（≤4GB＝スマホ帯）は素通りし、非力な 8〜16GB デスクトップだけが素の既定値を浴びる。
// 代わりの signal＝GPU の素性：内蔵GPU（Apple 以外）は VRAM がシステムRAMの取り分＝PLATEAU の常駐・過渡と
// 同じ財布を食う（Apple のユニファイドは同じ物理RAMでも OS がまとめて面倒を見る＝別枠扱いしない）。
// 不明（文字列マスク環境）は現状維持側＝回帰を出さない。?mid=1 / ?mid=0 で手動上書き（実機A/Bの戻し口）。
// もう一つの穴＝**RAM の多いスマホ**：LOW_MEM は deviceMemory ≤4 だけなので、8GB の Android（入門機でも
// 「8GB+仮想4GB」を謳う機種が普通にある）は LOW_MEM を素通りして**デスクトップ扱い**になっていた
// （4区・1.2GB・worker4本）。タブ予算はデスクトップより遥かに小さい＝最低でも非力機ティアへ落とす。
// 判定は coarse ポインタ×タッチ＝スマホ/タブレット（タッチ対応ノートPCは主ポインタが fine ＝巻き込まない）。
// ハイスペック判定（初の「上へ伸ばす」側のtier）：deviceMemory は 8 が上限＝16GB機も64GB機も同じ顔（上のコメント）
// なので、コア数≥12 を物差しにする。効くのは PLATEAU のロード並行度だけ（fast枠3区・タイル並行16）＝描画系は不変。
// ?hi=0 が逃げ道・?hi=1 で強制（弱い機でのA/B用）。
//   search … location.search／nav … navigator／coarse() … matchMedia("(pointer: coarse)").matches（userAgentData.mobile が真なら呼ばれない＝元の短絡のまま）
export function classifyTier({ LOW_MEM, gpuRenderer = "", search = "", nav, coarse }: { LOW_MEM: boolean; gpuRenderer?: string; search?: string; nav: TierNavigator; coarse: () => boolean }): { MOBILE_UA: boolean; MID_TIER: boolean; HI_TIER: boolean } {
	const MOBILE_UA = nav.userAgentData?.mobile === true || (coarse() && nav.maxTouchPoints > 1);
	const MID_TIER = /[?&]mid=1/.test(search) || (!/[?&]mid=0/.test(search) && !LOW_MEM && (
		MOBILE_UA ||                                                            // RAM の多いスマホ/タブレット（LOW_MEM を素通りする層）
		(nav.hardwareConcurrency || 8) <= 4 ||                                  // 4コア以下＝worker4本を養えない
		(/\bintel\b/i.test(gpuRenderer) && !/\barc\b/i.test(gpuRenderer)) ||    // Intel HD/UHD/Iris/Xe＝内蔵（Arc は独立GPU＝対象外）
		/\bvega\b|radeon\(tm\) graphics/i.test(gpuRenderer) ||                  // AMD APU の内蔵GPU
		/swiftshader|llvmpipe|basic render/i.test(gpuRenderer)));               // ソフトウェアラスタ＝論外に非力
	const HI_TIER = /[?&]hi=1/.test(search) || (!/[?&]hi=0/.test(search) && !LOW_MEM && !MID_TIER && (nav.hardwareConcurrency || 0) >= 12);
	return { MOBILE_UA, MID_TIER, HI_TIER };
}

// --- 表示の世界の形（#43・2026-09-28 本人裁定）：通常・HI のデスクトップは WGS84 楕円体、LOW_MEM と MID_TIER（非力なデスクトップ・
// RAM の多いスマホ/タブレット＝MOBILE_UA）は球。計測は常に WGS84（段階A）＝ここは表示だけ。純関数（t-tier で検定）。
// 優先＝URL（?ell=1 で楕円体・?ell=0 で球＝逃げ道）→ opts.ellipsoid（true/false）→ "auto"（上の方針）。
// 戻り＝{ ell, why }（why＝起動ログ "[geo] world=…" に添える理由）。
export function ellipsoidMode({ opt = "auto", search = "", LOW_MEM = false, MID_TIER = false }: { opt?: boolean | string; search?: string; LOW_MEM?: boolean; MID_TIER?: boolean } = {}): { ell: boolean; why: string } {
	const m = search.match(/[?&]ell=([01])(?![0-9])/);
	if (m) return { ell: m[1] === "1", why: `url ?ell=${m[1]}` };
	if (opt === true || opt === false) return { ell: opt, why: `opts.ellipsoid=${opt}` };
	const ell = !LOW_MEM && !MID_TIER;
	return { ell, why: ell ? "auto: desktop" : LOW_MEM ? "auto: low-memory device" : "auto: mid-tier device" };
}

// --- 描画の質の旗（#46・2026-09-26）：?pbr=1／?ao=1／?atmosphere=1 で点ける純関数（t-tier で検定）。ell と同じ作法＝既定は全端末で 0（本人裁定 2026-09-26）。
// URL が勝つ（?pbr=0 は opts より強い）。opts.render.<name>:true＝組み込みで点ける口（既定 false）。WebGL2 は実装を持たない＝旗が立っても絵は変わらない。
const FX_NAMES = ["atmosphere", "pbr", "ao"];
export function renderFx({ render = null, search = "" }: { render?: Partial<Record<string, unknown>> | null; search?: string } = {}): Record<string, boolean> {
	const fx: Record<string, boolean> = {};
	for (const n of FX_NAMES) { const m = search.match(new RegExp(`[?&]${n}=([01])`)); fx[n] = m ? m[1] === "1" : render?.[n] === true; }
	return fx;
}

// 対応判定用の使い捨て WebGL2 コンテキスト：生存（ok）と GPU 素性（renderer＝拡張が無ければ null）。専用コンテキストは新設せず
// この 1 枚に相乗りし、即返却（スロットを食い潰さない）。
export function probeGL(): { ok: boolean; renderer: string | null } {
	const g = document.createElement("canvas").getContext("webgl2", glAttrs());
	const dbg = g?.getExtension("WEBGL_debug_renderer_info");
	const renderer = dbg ? (g!.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "") as string : null;
	g?.getExtension("WEBGL_lose_context")?.loseContext();
	return { ok: !!g, renderer };
}

// --- 初見が死なない：起動できない環境・壊れた環境を白画面でなく言葉で受け止める ---
// reloadLabel（文字列）で「再読み込み」ボタン付き（null＝無し）。fatal は紙色の全面＝地図の世界観のまま静かに伝える。
// 文言は文字として出す（detail には描画 worker の例外文が入りうる＝CodeQL・2026-10-16）。訳文に & < > " は無い＝見た目は前と同じ
export function fatalOverlay(mapEl: HTMLElement, title: string, detail: string, reloadLabel?: string | null): HTMLDivElement {
	const d = document.createElement("div");
	d.id = "fatal";   // スタイルは style.css（#fatal）。最後に起きる事件＝最後の append＝DOM順で最上面
	d.innerHTML = `<div class="fatal-box">
		<div class="fatal-title">${escHtml(title)}</div>
		<div class="fatal-detail">${escHtml(detail)}</div>
		${reloadLabel ? `<button class="fatal-reload" onclick="location.reload()">${escHtml(reloadLabel)}</button>` : ""}</div>`;
	mapEl.appendChild(d);
	return d;
}
// 起動不能時の静かな退場：案内オーバーレイを出した後、呼び側（site.js / SDK 埋め込み）には「何もしない地図」を
// 返す。旧・throw は未捕捉例外＝呼び側の then 連鎖ごと死に、site の boot カバーも畳まれない（Chrome の
// ハードウェアアクセラレーション off で「エラーを吐いて落ちる」実測 2026-09-02）。Proxy＝map.gadget.search() の
// ようなどんな連鎖・呼び出しも無害に自分を返して空転する（then だけ undefined＝await が即解決する約束）。
export const deadMap = (): object => {
	const stub: object = new Proxy(function () {}, {
		get: (_, k) => k === "then" ? undefined : (k === Symbol.toPrimitive || k === "toString") ? () => "" : stub,
		apply: () => stub,
		set: () => true,
	});
	return stub;
};
