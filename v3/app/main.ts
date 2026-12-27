// 頁：地球儀を開き、URL・ボタン・縮尺・出典をつなぐ。
// ?src=<URL>＝手元の束（map/ dem/ places/ buildings/ を並べたフォルダ）・?src=public＝公開の束・?lang=<言語>・#zoom/lat/lon/45t/30r
import { DEFAULT, NoWebGPU, PUBLIC, buildHash, createGlobe, folder, parseHash } from "../src/globe.ts";
import { metersPerPixel } from "../src/camera.ts";

const $ = (id: string): HTMLElement => document.getElementById(id)!, q = new URLSearchParams(location.search), src = q.get("src");
const say = (text: string): void => { $("message").textContent = text; $("message").hidden = !text; };
try {
	const globe = await createGlobe({ target: $("globe"), view: parseHash(location.hash) ?? {}, sources: src === "public" ? PUBLIC : src ? folder(src) : DEFAULT, lang: q.get("lang") ?? undefined });
	const onView = (): void => {
		const v = globe.view, arrow = $("north").querySelector("svg")!, m = metersPerPixel(v.zoom);
		arrow.style.transform = `rotate(${-v.bearing}deg)`; $("tilt").textContent = v.pitch > 5 ? "2D" : "3D";
		const step = 10 ** Math.floor(Math.log10(m * 110)), len = [5, 2, 1].map(k => k * step).find(d => d <= m * 110)!;
		$("scale").style.width = len / m + "px"; $("scale").textContent = len >= 1000 ? `${len / 1000} km` : `${len} m`;
	};
	globe.on("move", onView); onView();
	globe.on("idle", v => history.replaceState(null, "", buildHash(v)));   // 止まってから書く（動く間に書くと Android で引っ掛かる）
	globe.on("error", e => { console.warn(e); if (/device|GPU/i.test(e)) say("The GPU stopped. Please reload the page."); });
	addEventListener("hashchange", () => { const v = parseHash(location.hash); if (v) globe.jumpTo(v); });
	$("credit").textContent = globe.attribution.join(" · ");
	$("north").onclick = () => void globe.flyTo({ bearing: 0 });
	$("tilt").onclick = () => void globe.flyTo({ pitch: globe.view.pitch > 5 ? 0 : 55 });
	$("here").onclick = () => navigator.geolocation.getCurrentPosition(
		p => { say(""); void globe.flyTo({ lon: p.coords.longitude, lat: p.coords.latitude, zoom: Math.max(globe.view.zoom, 15) }); },
		() => say("Your location is not available."), { enableHighAccuracy: true, timeout: 10000 });
	(window as unknown as { globe: unknown }).globe = globe;   // コンソールから触る
} catch (e) {
	console.error(e);
	say(e instanceof NoWebGPU ? "This map needs WebGPU. Please open it in a recent version of Chrome, Edge, Safari or Firefox." : `The map could not be opened: ${(e as Error).message}`);
}
