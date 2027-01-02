// 頁の中で動く撮影の係（Vite が /@fs/… で渡す）。globe の絵を 1 コマずつ写し、H.264 にする。H.264 の無いブラウザでは、JPEG を 1 枚ずつ node へ渡す。
import { pose } from "./camera.mjs";

const EQUAL = "/@id/equaltiles";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** EqualTiles の升の枠を、写す絵の上に描く */
async function grid(globe, order, alpha) {
	const { hpxBoundary } = await import(/* @vite-ignore */ EQUAL);
	const n = 12 * 4 ** order,
		cells = Array.from({ length: n }, (_, i) => {
			const ring = hpxBoundary(order, i, Math.max(3, 48 >> order)).map((p) => globe.place([p[0], p[1]], 0));
			return [...ring, ring[0]];
		});
	return (g, t) => {
		const a = alpha(t);
		if (a <= 0) return;
		const { at, tear } = globe.projector();
		g.beginPath();
		for (const ring of cells) {
			let last = null;
			for (const p of ring) {
				const s = at(p);
				if (s && last && Math.abs(s[0] - last[0]) < tear) g.lineTo(s[0], s[1]);
				else if (s) g.moveTo(s[0], s[1]);
				last = s;
			}
		}
		g.strokeStyle = `rgba(255,214,150,${a})`;
		g.lineWidth = 1.3;
		g.stroke();
	};
}
async function codec(width, height, fps, bitrate) {
	if (typeof VideoEncoder === "undefined") return null;
	for (const hw of ["prefer-hardware", "no-preference"])
		for (const c of ["avc1.64002a", "avc1.640033", "avc1.640034"]) {
			const cfg = {
				codec: c,
				width,
				height,
				framerate: fps,
				bitrate,
				hardwareAcceleration: hw,
				avc: { format: "avc" },
				latencyMode: "quality",
			};
			try {
				if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg;
			} catch {
				/* 次へ */
			}
		}
	return null;
}
/** 場面 1 つを写す。stills＝動画の代わりに、その秒の絵だけ。戻り値＝{ frames, late, credit } */
export async function shoot(shot, { width, height, fps, stills }) {
	const { globe, __frame, __file } = window,
		say = (...a) => console.info("[shoot]", shot.id, ...a);
	if (shot.setup) await new Function("globe", "sleep", `return (${shot.setup})(globe, sleep)`)(globe, sleep);
	const snap = Object.getPrototypeOf(globe).snapshot.bind(globe),
		each = shot.each ? new Function(`return (${shot.each})`)() : null,
		lines = shot.grid
			? await grid(globe, shot.grid.order, (t) => shot.grid.alpha * Math.min(1, Math.max(0, (t - shot.grid.from) / 1.5)))
			: null;
	let now = 0;
	const off = lines && globe.stamp((g) => lines(g, now));
	const body = shot.body ?? "earth",
		first = pose(shot.keys, 0, shot.soft);
	if (first.time !== null) globe.setTime(first.time);
	globe.jumpTo(first.view, body);
	await sleep(300);
	const cfg = stills ? null : await codec(width, height, fps, shot.bitrate ?? 40e6),
		total = stills ? stills.length : Math.round(shot.secs * fps);
	let mux = null,
		encoder = null,
		bad = null,
		late = 0;
	if (cfg) {
		const { Mp4Muxer } = await import("/drop/mp4.ts");
		mux = new Mp4Muxer({ width, height, fps }, null);
		encoder = new VideoEncoder({ output: (c, m) => mux.addVideo(c, m), error: (e) => (bad = e) });
		encoder.configure(cfg);
	}
	say(cfg ? cfg.codec : "jpeg", total, "frames");
	const t0 = performance.now();
	const one = async (i, take) => {
		const t = (now = stills ? stills[i] : i / fps),
			p = pose(shot.keys, t, shot.soft),
			wait = i === 0 || stills ? 40000 : (shot.wait ?? 6000),
			s = performance.now();
		if (p.time !== null) globe.setTime(p.time);
		if (each) each(globe, t, p);
		const c = await take(p.view, wait);
		if (performance.now() - s >= wait) late++;
		if (encoder) {
			if (bad) throw bad;
			const v = new VideoFrame(c, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
			encoder.encode(v, { keyFrame: i % fps === 0 });
			v.close();
			while (encoder.encodeQueueSize > 6) await sleep(3);
		} else {
			const url = c.toDataURL("image/jpeg", 0.95);
			await __frame(i, url.slice(url.indexOf(",") + 1));
		}
		if (i % 60 === 0) say(i, "/", total, Math.round(performance.now() - t0), "ms", "late", late);
	};
	globe.snapshot = (o = {}) => snap({ ...o, labels: !!shot.labels });
	try {
		const all = async (take) => {
			for (let i = 0; i < total; i++) await one(i, take);
		};
		// 平らな世界地図は studio では写せないので、画面の大きさのまま写す
		if (shot.direct)
			await all((v, wait) => {
				globe.jumpTo(v, body);
				return globe.snapshot({ wait });
			});
		else {
			const w = width < height ? 720 : 1280;
			await globe.studio({ w, h: (w * height) / width, ratio: width / w }, all);
		}
	} finally {
		delete globe.snapshot;
		if (off) off();
	}
	if (encoder) {
		await encoder.flush();
		if (bad) throw bad;
		const b = new Uint8Array(await mux.finalize().arrayBuffer());
		for (let o = 0; o < b.length; o += 3e6) {
			let s = "";
			const part = b.subarray(o, o + 3e6);
			for (let k = 0; k < part.length; k += 32768) s += String.fromCharCode(...part.subarray(k, k + 32768));
			await __file(btoa(s));
		}
	}
	return { frames: total, late, mp4: !!cfg, credit: globe.attribution.map((c) => c.text) };
}
