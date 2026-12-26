// アプリ自体を端末に置く（unmap の M4 と同じ・2026-12-04 に写した＝アプリは他のアプリの src を読めない）：通信なしでも頁が開く＝地図は OPFS（保存したセル）・アプリとエンジンはここ。
// 共有の Service Worker（public/sw.js）を登録し、このビルドの全ファイル（offline.json の目録）を Cache "oj-pack-unmap-equaltiles" に詰める。
// SW は名前が oj-pack で始まる置き場にある URL を通信なしで返す（ナビは ?query を無視して頁を返す）＝?tiles= などを付けて開いても同じ頁。
// 詰めるのは通信のある起動で黙って：版（offline.json の build）が変わった時だけ、無いファイルを足して古いファイルを掃く。
// 端末の HTTP 頁（localhost 以外）では SW が動かない＝何もしない。?nosw=1＝登録しない（切り分け用）。
import { culturalUrl } from "@ortho-earth/core/worldcontent";

export const PACK = "oj-pack-unmap-equaltiles";
const REC_KEY = "unmap-eqt.app-pack";
interface Manifest { build: string; base: string; files: string[] }
export interface AppPackState { state: "saved" | "saving" | "unsupported" | "error" | "none"; build?: string; done?: number; total?: number; message?: string }

const canPack = () => typeof caches !== "undefined" && "serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1") && !/[?&]nosw=1/.test(location.search);
const readRec = (): string | null => { try { return localStorage.getItem(REC_KEY); } catch { return null; } };
const writeRec = (b: string) => { try { localStorage.setItem(REC_KEY, b); } catch { /* 覚えられない端末＝毎回確かめるだけ */ } };
const swNotify = () => { try { navigator.serviceWorker?.controller?.postMessage({ type: "oj-pack" }); } catch { /* SW 無し */ } };

const PACK_AFTER_MS = 15000;
/** SW を登録して、版が変わっていればアプリを詰める。onState＝札の表示 */
export async function setupAppPack(onState: (s: AppPackState) => void): Promise<void> {
	if (!canPack()) { onState({ state: "unsupported" }); return; }
	try { await navigator.serviceWorker.register(import.meta.env.BASE_URL + "sw.js", { updateViaCache: "none" }); }
	catch (e) { onState({ state: "error", message: `service worker: ${(e as Error).message}` }); return; }
	const have = readRec(), packed = have && await caches.has(PACK).catch(() => false);
	if (packed) onState({ state: "saved", build: have! });
	if (navigator.onLine === false) { if (!packed) onState({ state: "none" }); return; }
	let man: Manifest | null = null;
	try { const r = await fetch(import.meta.env.BASE_URL + "offline.json", { cache: "no-cache" }); man = r.ok ? await r.json() : null; } catch { /* 通信なし */ }
	if (!man) { if (!packed) onState({ state: "none", message: "dev server (no offline.json)" }); return; }
	setTimeout(() => void packWorld(), 20000);   // 標準の地球のデータ（起動して 20 秒＝低倍率の描画が取りに行った後）
	setTimeout(() => void packWorld(), 120000);  // 寄った時に読む分（国境・都市の細部 ne-cultural-detail ほか）も拾う
	if (packed && man.build === have) return;
	// 詰めるのは最初の画面が出てから（2026-12-18）：開いてすぐ始めると、全部の部品（約 390 本）の取り寄せが、起動に要る部品とタイルの worker の読み込みに割り込んだ
	await new Promise(ok => setTimeout(ok, PACK_AFTER_MS));
	try { await packApp(man, (done, total) => onState({ state: "saving", done, total })); writeRec(man.build); swNotify(); onState({ state: "saved", build: man.build }); }
	catch (e) { onState({ state: "error", message: (e as Error).message }); }
}

/** 目録のファイルを詰める（有る物は飛ばす＝content-hash 名は不変）。頁と目録は最後。古い版のファイルは掃く */
async function packApp(man: Manifest, onProgress: (done: number, total: number) => void): Promise<void> {
	const cache = await caches.open(PACK);
	const abs = (f: string) => new URL(man.base + f, location.origin).href;
	const want = man.files.map(abs), page = new URL(man.base, location.origin).href, mf = abs("offline.json");
	let done = 0, i = 0, failed = 0;
	const worker = async () => {
		while (i < want.length) {
			const u = want[i++];
			try {
				if (!(await cache.match(u))) { const r = await fetch(u, { cache: "no-cache" }); if (r.ok) await cache.put(u, r); else failed++; }
			} catch { failed++; }
			if (++done % 10 === 0 || done === want.length) onProgress(done, want.length);
		}
	};
	await Promise.all(Array.from({ length: 6 }, worker));
	if (failed) throw new Error(`${failed} file(s) could not be saved`);
	// 頁は最後（頁が指す資産が揃ってから差し替える）
	for (const u of [page, mf]) { const r = await fetch(u, { cache: "no-cache" }); if (!r.ok) throw new Error(`HTTP ${r.status} ${u}`); await cache.put(u, r); }
	const keep = new Set([...want, page, mf]);
	for (const k of await cache.keys()) if (!keep.has(k.url)) await cache.delete(k);
}

// ── 標準の地球（低倍率）のデータ ──
// エンジンの標準の地球が取りに行く物のうち、エンジン自身が IDB に置かない物（星空＝HTTP キャッシュ任せ）と、念のため段彩の標高・国境（IDB にも置く）を束に詰める。
// 何を取りに行ったかは頁の資源の記録（performance）から拾う＝エンジンの版が変わっても追従する。?meta= 等の版照会（毎回違う URL）は詰めない
const WORLD_HOSTS = ["https://kenjiyoshidahome2026-bit.github.io/ortho-data/globe/", "https://api.ortho-earth.com/bucket/GIS/", "https://tiles.equaltiles.org/", "https://r2.equaltiles.org/GIS/hpx/"];   // tiles.equaltiles.org＝EqualTiles の束の入口（2026-12-09・中身は bucket/GIS/hpx/ と同じ）
// 束の面（*.pmtiles）は詰めない：頁が Range で読んだ跡が資源の記録に残る＝丸ごと取りに行くと面 1 つで数 GB（2026-12-11・本番で起動 21 秒後に dem-world の面 1＝6.6 GB を Range なしで取りに行っていた）。束は「範囲を保存」（save-worker）が持つ
const isFace = (u: string) => /\.pmtiles(\?|$)/.test(u);
const isWorld = (u: string) => WORLD_HOSTS.some(h => u.startsWith(h)) && !/[?&](meta|_t)=/.test(u) && !isFace(u);
// 版の照会（?meta=1）だけが見える物＝本体はエンジンの IDB から出ていて fetch されていない＝素の URL を取りに行って束にも置く
const isWorldMeta = (u: string) => WORLD_HOSTS.some(h => u.startsWith(h)) && /[?&]meta=/.test(u) && !isFace(u);
// 通信の記録に何も残らない物＝エンジンが IDB から直に出す（版の照会も無い）。低倍率の国境・国名・都市（ne-cultural-base・8.5 MB）
const WORLD_FIXED = [culturalUrl("base")];
async function packWorld(): Promise<void> {
	if (!canPack() || navigator.onLine === false) return;
	try {
		const cache = await caches.open(PACK);
		const names = performance.getEntriesByType("resource").map(e => e.name);
		const seen = [...names.filter(isWorld), ...names.filter(isWorldMeta).map(u => u.replace(/\?.*$/, "")), ...WORLD_FIXED];
		// 版つき（?v=<etag>）の物は素の URL でも置く＝通信なしでは geopbf が版の照会（?meta=）に失敗して素の URL を取りに行く
		const urls = [...new Set(seen.flatMap(u => /[?&]v=/.test(u) ? [u, u.replace(/\?.*$/, "")] : [u]))];
		let added = 0;
		for (const u of urls) {
			if (await cache.match(u)) continue;
			const r = await fetch(u, { mode: "cors" }).catch(() => null);
			if (r?.ok) { await cache.put(u, r); added++; }
		}
		if (added) swNotify();
	} catch { /* 詰められない＝次の起動で */ }
}
