// 頁：地球儀を開き、URL・ボタン・縮尺・出典をつなぐ。
// ?src=<URL>＝手元の束（map/ dem/ places/ buildings/ を並べたフォルダ）・?src=public＝公開の束・?lang=<言語>・#zoom/lat/lon/45t/30r
import { DEFAULT, NoWebGPU, PUBLIC, buildHash, createGlobe, folder, parseHash } from "../src/globe.ts";
import { metersPerPixel } from "../src/camera.ts";
import { showCredit, showScale } from "./hud.ts";

const $ = (id: string): HTMLElement => document.getElementById(id)!, q = new URLSearchParams(location.search), src = q.get("src");
const say = (text: string): void => { $("message").textContent = text; $("message").hidden = !text; };
try {
	const globe = await createGlobe({ target: $("globe"), view: parseHash(location.hash) ?? {}, sources: src === "public" ? PUBLIC : src ? { ...folder(src), world: "world/" } : DEFAULT, lang: q.get("lang") ?? undefined });
	const onView = (): void => {
		const v = globe.view, arrow = $("north").querySelector("svg")!;
		arrow.style.transform = `perspective(60px) rotateX(${v.pitch}deg) rotate(${-v.bearing}deg)`;   // 針も地面と一緒に寝る
		showScale($("scale"), metersPerPixel(v.zoom));
	};
	globe.on("move", onView); onView();
	globe.on("idle", v => history.replaceState(null, "", buildHash(v)));   // 止まってから書く（動く間に書くと Android で引っ掛かる）
	globe.on("error", e => { console.warn(e); if (/device|GPU/i.test(e)) say("The GPU stopped. Please reload the page."); });
	addEventListener("hashchange", () => { const v = parseHash(location.hash); if (v) globe.jumpTo(v); });
	showCredit($("credit"), globe.attribution, (q.get("lang") ?? navigator.language).startsWith("ja"));
	$("north").onclick = () => void globe.flyTo({ bearing: 0, pitch: 0 });   // 平面と立体は傾きで連続＝切り替えは置かず、ここで平面へ戻す
	$("here").onclick = () => navigator.geolocation.getCurrentPosition(
		p => { say(""); void globe.flyTo({ lon: p.coords.longitude, lat: p.coords.latitude, zoom: Math.max(globe.view.zoom, 15) }); },
		() => say("Your location is not available."), { enableHighAccuracy: true, timeout: 10000 });
	// キーは地球儀が持つ＝開いた時と、ボタンを押した後に戻す
	$("globe").focus({ preventScroll: true }); $("tools").addEventListener("click", () => $("globe").focus({ preventScroll: true }));
	(window as unknown as { globe: unknown }).globe = globe;   // コンソールから触る
} catch (e) {
	console.error(e);
	say(e instanceof NoWebGPU ? "This map needs WebGPU. Please open it in a recent version of Chrome, Edge, Safari or Firefox." : `The map could not be opened: ${(e as Error).message}`);
}
