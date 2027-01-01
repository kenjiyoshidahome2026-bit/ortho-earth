// シーン台本を動画（MP4）に書き出す。画面の収録ではなく、1 コマずつ描いて符号化する：見える物が届くのを待つので、遅い端末でも同じ絵になり、画面より大きくも焼ける。
// 重ねる物（字幕・題の札・紙の札・出典・黒幕・溶け替え）の見た目と、音の入れ方は V2（apps/scene/export-video.ts）と同じ。
import "./play.css";
import type { Globe } from "../src/globe.ts";
import { clamp } from "../src/math.ts";
import { captionKey, captionOf, reel, say } from "./scenes.ts";
import type { Script, Title } from "./scenes.ts";
import { Mp4Muxer } from "./mp4.ts";

export interface FilmOptions {
	/** 出力の画素 */ width: number;
	height: number;
	fps: number;
	lang: string;
	/** 台本の後の、地図の出典 */ credits: string[];
	audio?: Blob | null;
	signal: AbortSignal;
	told(done: number, all: number, left: number): void;
	/** 音を入れられなかった */ mute(): void;
}
/** 1 コマの読み込みを待つ上限（ms）：場面の始めと、動いている間 */
const WAIT = 12000,
	WAIT_MOVING = 4000;
const FADE = 1.2,
	CARD_FADE = 0.8,
	CAP_FADE = 0.45,
	clamp01 = (x: number): number => clamp(x, 0, 1);
export const cardSecs = (t: Title | null): number => (t && (t.title || t.sub || t.by) ? 2 * CARD_FADE + (t.hold ?? 3.5) : 0);
/** 出したい物が替わる時に、前の物を消してから出す（字幕と紙の札の濃さ） */
export class Fader {
	at = -1;
	alpha = 0;
	private secs: number;
	constructor(secs: number) {
		this.secs = secs;
	}
	step(want: number, dt: number): void {
		const d = dt / this.secs;
		if (want === this.at) this.alpha = Math.min(1, this.alpha + (want < 0 ? 0 : d));
		else if (this.alpha > 0) {
			this.alpha = Math.max(0, this.alpha - d);
			if (!this.alpha) this.at = want;
		} else {
			this.at = want;
			this.alpha = want < 0 ? 0 : Math.min(1, d);
		}
	}
}
/** H.264 の設定（解像度に足りる水準から順に・ハードウェア優先） */
async function pickCodec(width: number, height: number, fps: number, bitrate: number): Promise<VideoEncoderConfig> {
	const px = width * height * fps;
	const levels =
		px <= 1920 * 1088 * 30
			? ["avc1.640028", "avc1.64002a", "avc1.640032"]
			: px <= 2560 * 1440 * 60
				? ["avc1.640032", "avc1.640033"]
				: ["avc1.640033", "avc1.640034"];
	for (const hw of ["prefer-hardware", "no-preference"] as const)
		for (const codec of [...levels, "avc1.4d0033", "avc1.42003e"]) {
			const cfg: VideoEncoderConfig = {
				codec,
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
	throw new Error("H.264 encoding is not supported in this browser");
}

/** 絵の上の層を 2D で描く（cqh＝H/100・quiet-mono の #scene-titles と同じ寸法） */
class Painter {
	private ctx: OffscreenCanvasRenderingContext2D;
	private W: number;
	private H: number;
	private font: string;
	constructor(ctx: OffscreenCanvasRenderingContext2D, W: number, H: number, font: string) {
		this.ctx = ctx;
		this.W = W;
		this.H = H;
		this.font = font;
	}
	private q(n: number) {
		return (n * this.H) / 100;
	}
	private text(
		s: string,
		x: number,
		y: number,
		size: number,
		weight: number,
		{
			align = "left",
			spacing = 0,
			shadow = true,
			color = "#fff",
			maxW = this.W * 0.9,
		}: { align?: CanvasTextAlign; spacing?: number; shadow?: boolean; color?: string; maxW?: number } = {},
	) {
		const c = this.ctx;
		c.font = `${weight} ${size}px ${this.font}`;
		c.textAlign = align;
		c.textBaseline = "alphabetic";
		(c as unknown as { letterSpacing: string }).letterSpacing = `${spacing * size}px`;
		c.fillStyle = color;
		if (shadow) {
			c.shadowColor = "rgba(0,0,0,.85)";
			c.shadowBlur = size * 0.25;
			c.shadowOffsetY = size * 0.04;
		}
		c.fillText(s, x, y, maxW);
		c.shadowColor = "transparent";
		c.shadowBlur = 0;
		c.shadowOffsetY = 0;
		(c as unknown as { letterSpacing: string }).letterSpacing = "0px";
	}
	private measure(s: string, size: number, weight: number, spacing = 0) {
		const c = this.ctx;
		c.font = `${weight} ${size}px ${this.font}`;
		(c as unknown as { letterSpacing: string }).letterSpacing = `${spacing * size}px`;
		const w = c.measureText(s).width;
		(c as unknown as { letterSpacing: string }).letterSpacing = "0px";
		return w;
	}
	caption(look: string, title: string, sub: string, a: number) {
		if (!(a > 0) || !title) return;
		const c = this.ctx,
			{ W, H } = this,
			q = (n: number) => this.q(n);
		c.save();
		c.globalAlpha = a;
		const rise = (1 - a) * q(1.5);
		if (look === "lower") {
			const g = c.createLinearGradient(0, H, 0, H - q(30));
			g.addColorStop(0, "rgba(0,0,0,.55)");
			g.addColorStop(0.55, "rgba(0,0,0,.28)");
			g.addColorStop(1, "rgba(0,0,0,0)");
			c.fillStyle = g;
			c.fillRect(0, H - q(30), W, q(30));
			const x0 = W * 0.06,
				tSize = q(5.4),
				sSize = q(2.7);
			const bottom = H - q(7.5) + rise,
				subH = sub ? sSize * 1.35 + q(0.6) : 0,
				top = bottom - subH - tSize * 1.25 - q(0.8);
			c.fillStyle = "#4b90ff";
			c.fillRect(x0, top, q(0.55), bottom - top);
			const tx = x0 + q(0.55) + q(2.2);
			this.text(title, tx, top + q(0.4) + tSize, tSize, 700, { spacing: 0.03, maxW: W * 0.7 });
			if (sub) this.text(sub, tx, bottom - q(0.4) - sSize * 0.25, sSize, 500, { spacing: 0.05, maxW: W * 0.7 });
		} else if (look === "center") {
			const g = c.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, Math.max(W * 0.4, H * 0.24));
			g.addColorStop(0, "rgba(0,0,0,.14)");
			g.addColorStop(1, "rgba(0,0,0,0)");
			c.fillStyle = g;
			c.fillRect(0, 0, W, H);
			const tSize = q(8.6),
				sSize = q(3);
			const y = H / 2 + (sub ? -q(1.2) : tSize * 0.35) + rise;
			this.text(title, W / 2, y, tSize, 700, { align: "center", spacing: 0.08, maxW: W * 0.84 });
			if (sub) this.text(sub, W / 2, y + q(1.4) + sSize * 1.2, sSize, 500, { align: "center", spacing: 0.14, maxW: W * 0.84 });
		} else if (look === "pin") {
			const cx = W / 2,
				cy = H / 2 + rise * 0.6;
			c.fillStyle = "rgba(255,255,255,.85)";
			c.fillRect(cx - 1, cy - q(0.8) - q(13), 2, q(13));
			c.beginPath();
			c.arc(cx, cy, q(0.8) + q(0.45), 0, Math.PI * 2);
			c.fillStyle = "rgba(75,144,255,.85)";
			c.fill();
			c.beginPath();
			c.arc(cx, cy, q(0.8), 0, Math.PI * 2);
			c.fillStyle = "#fff";
			c.fill();
			const tSize = q(3.6),
				sSize = q(2.1),
				padX = q(2.4),
				padY = q(1.1);
			const w = Math.max(this.measure(title, tSize, 700), sub ? this.measure(sub, sSize, 500) : 0) + padX * 2;
			const h = tSize * 1.25 + (sub ? sSize * 1.35 + q(0.3) : 0) + padY * 2;
			const bx = cx - w / 2,
				by = cy - q(13.8) - h;
			c.beginPath();
			c.roundRect(bx, by, w, h, q(1.2));
			c.fillStyle = "rgba(16,24,36,.78)";
			c.fill();
			c.strokeStyle = "rgba(255,255,255,.22)";
			c.lineWidth = Math.max(1, H / 1080);
			c.stroke();
			this.text(title, cx, by + padY + tSize * 1.0, tSize, 700, { align: "center", shadow: false });
			if (sub) this.text(sub, cx, by + padY + tSize * 1.25 + q(0.3) + sSize, sSize, 500, { align: "center", shadow: false });
		} else {
			// top（従来の上部字幕＝#demo-caption の発表画面の大きさを画角比へ）
			const tSize = q(4.2);
			this.text(title, W / 2, q(5.5) + tSize, tSize, 600, { align: "center", spacing: 0.04 });
			if (sub) this.text(sub, W / 2, q(5.5) + tSize * 1.25 + tSize * 0.55, tSize * 0.5, 500, { align: "center", spacing: 0.06 });
		}
		c.restore();
	}
	credit(s: string) {
		if (!s) return;
		const c = this.ctx,
			q = (n: number) => this.q(n),
			size = q(1.75);
		const w = Math.min(this.measure(s, size, 500, 0.03), this.W * 0.8) + q(2.2);
		c.beginPath();
		c.roundRect(q(2.2), this.H - q(1.8) - size * 1.3 - q(0.7), w, size * 1.3 + q(0.7), q(0.7));
		c.fillStyle = "rgba(10,14,22,.42)";
		c.fill();
		this.text(s, q(2.2) + q(1.1), this.H - q(1.8) - q(0.35) - size * 0.28, size, 500, {
			spacing: 0.03,
			shadow: false,
			color: "rgba(255,255,255,.92)",
			maxW: this.W * 0.8,
		});
	}
	slide(text: string | null, img: ImageBitmap | null, a: number) {
		if (!(a > 0)) return;
		const c = this.ctx,
			{ W, H } = this,
			q = (n: number) => this.q(n);
		c.save();
		c.globalAlpha = a;
		c.fillStyle = "rgba(10,16,33,.55)";
		c.fillRect(0, 0, W, H);
		if (img) {
			const k = Math.min((W * 0.88) / img.width, (H * 0.84) / img.height),
				w = img.width * k,
				h = img.height * k;
			c.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
		} else if (text) {
			const lines = text.split("\n"),
				size = q(4),
				lh = size * 1.75;
			const w = Math.min(W * 0.78, Math.max(...lines.map((l) => this.measure(l, size, 500, 0.06))) + q(14)),
				h = lines.length * lh + q(10);
			c.beginPath();
			c.roundRect((W - w) / 2, (H - h) / 2, w, h, q(1));
			c.fillStyle = "#f4f2ec";
			c.fill();
			lines.forEach((l, k) =>
				this.text(l, W / 2, (H - h) / 2 + q(5) + lh * k + size * 1.1, size, 500, {
					align: "center",
					spacing: 0.06,
					shadow: false,
					color: "#222",
					maxW: w - q(8),
				}),
			);
		}
		c.restore();
	}
	card(cd: Title, lang: string, a: number, u: number) {
		const c = this.ctx,
			{ W, H } = this,
			q = (n: number) => this.q(n);
		c.save();
		c.globalAlpha = a;
		const g = c.createRadialGradient(W / 2, H * 0.46, 0, W / 2, H * 0.46, Math.hypot(W, H) * 0.5);
		g.addColorStop(0, "#101a2c");
		g.addColorStop(0.7, "#000");
		c.fillStyle = g;
		c.fillRect(0, 0, W, H);
		const title = say(cd.title, lang),
			sub = say(cd.sub, lang),
			by = say(cd.by, lang);
		const tS = q(8),
			sS = q(3.2),
			bS = q(2.4),
			logo = q(7);
		const blockH = logo + q(3.2) + (title ? tS * 1.2 : 0) + (sub ? q(1.8) + sS * 1.3 : 0) + (by ? q(3.6) + 2 + q(2.4) + bS * 1.3 : 0);
		let y = (H - blockH) / 2;
		// 球儀の一筆書き
		c.save();
		c.translate(W / 2 - logo / 2, y);
		c.scale(logo / 100, logo / 100);
		c.strokeStyle = "rgba(255,255,255,.85)";
		c.lineWidth = 6;
		c.beginPath();
		c.ellipse(50, 50, 45, 45, 0, 0, Math.PI * 2);
		c.stroke();
		c.beginPath();
		c.ellipse(50, 50, 25, 45, 0, 0, Math.PI * 2);
		c.stroke();
		c.stroke(new Path2D("M11 28H88 M11 72H88M50 5V95M5 50 H95"));
		c.restore();
		y += logo + q(3.2);
		const rise = (1 - clamp01(u / 1.2)) * q(1.6),
			ra = clamp01(u / 1.2);
		c.globalAlpha = a * ra;
		if (title) {
			this.text(title, W / 2, y + tS * 0.95 + rise, tS, 700, {
				align: "center",
				spacing: 0.06 + 0.08 * (1 - ra),
				shadow: false,
				maxW: W * 0.86,
			});
			y += tS * 1.2;
		}
		if (sub) {
			y += q(1.8);
			this.text(sub, W / 2, y + sS * 1.0 + rise, sS, 500, {
				align: "center",
				spacing: 0.12,
				shadow: false,
				color: "rgba(255,255,255,.82)",
				maxW: W * 0.86,
			});
			y += sS * 1.3;
		}
		c.globalAlpha = a;
		if (by) {
			y += q(3.6);
			c.fillStyle = "#4b90ff";
			c.fillRect(W / 2 - q(4.5), y, q(9), Math.max(2, H / 540));
			y += 2 + q(2.4);
			this.text(by, W / 2, y + bS, bS, 400, {
				align: "center",
				spacing: 0.1,
				shadow: false,
				color: "rgba(255,255,255,.75)",
				maxW: W * 0.86,
			});
		}
		c.restore();
	}
}

/** BGM を総尺の PCM（48kHz・ステレオ）へ：切る・頭 0.5 秒の溶明・尻 2.5 秒の溶暗（OfflineAudioContext＝再標本化もここで） */
async function bgmPcm(file: Blob, seconds: number): Promise<AudioBuffer> {
	const rate = 48000,
		frames = Math.ceil(seconds * rate);
	const src = await new OfflineAudioContext(2, 1, rate).decodeAudioData(await file.arrayBuffer());
	const ctx = new OfflineAudioContext(2, frames, rate);
	const node = ctx.createBufferSource();
	node.buffer = src;
	node.loop = src.duration < seconds; // 短い曲は繰り返す
	const g = ctx.createGain();
	g.gain.setValueAtTime(0, 0);
	g.gain.linearRampToValueAtTime(1, Math.min(0.5, seconds / 4));
	const outAt = Math.max(0.6, seconds - 2.5);
	g.gain.setValueAtTime(1, outAt);
	g.gain.linearRampToValueAtTime(0, seconds);
	node.connect(g).connect(ctx.destination);
	node.start(0);
	return ctx.startRendering();
}
/** AAC の符号化（1024 標本ずつ AudioData に切って渡す） */
async function encodeAac(pcm: AudioBuffer, mux: Mp4Muxer): Promise<void> {
	let err: unknown = null;
	const ae = new AudioEncoder({
		output: (ch, meta) => mux.addAudio(ch, meta),
		error: (e) => {
			err = e;
		},
	});
	ae.configure({ codec: "mp4a.40.2", sampleRate: pcm.sampleRate, numberOfChannels: 2, bitrate: 192000 });
	const L = pcm.getChannelData(0),
		R = pcm.numberOfChannels > 1 ? pcm.getChannelData(1) : L,
		step = 1024;
	for (let o = 0; o < pcm.length; o += step) {
		const n = Math.min(step, pcm.length - o),
			buf = new Float32Array(n * 2);
		buf.set(L.subarray(o, o + n), 0);
		buf.set(R.subarray(o, o + n), n); // f32-planar＝左の n 標本→右の n 標本
		const ad = new AudioData({
			format: "f32-planar",
			sampleRate: pcm.sampleRate,
			numberOfFrames: n,
			numberOfChannels: 2,
			timestamp: Math.round((o * 1e6) / pcm.sampleRate),
			data: buf,
		});
		ae.encode(ad);
		ad.close();
		if (err) throw err;
	}
	await ae.flush();
	ae.close();
	if (err) throw err;
}

const isImage = (s: string): boolean => /^data:image\//i.test(s) || /^https:\/\//i.test(s);
export async function film(globe: Globe, script: Script, o: FilmOptions): Promise<Blob> {
	if (typeof VideoEncoder === "undefined") throw new Error("WebCodecs (VideoEncoder) is not available in this browser");
	const { width, height, fps, lang } = o,
		ratio = height / 720,
		w = width / ratio,
		h = 720,
		r = reel(script, w, h),
		open = cardSecs(script.opening),
		end = cardSecs(script.ending),
		all = Math.ceil((open + r.secs + FADE + end + 0.2) * fps);
	const cfg = await pickCodec(width, height, fps, Math.max(8e6, Math.round(width * height * fps * 0.12))),
		images = new Map<number, ImageBitmap | null>();
	await Promise.all(
		script.steps.map(async (s, i) => {
			if (s.slide && isImage(s.slide))
				images.set(
					i,
					await fetch(s.slide, { credentials: "omit", referrerPolicy: "no-referrer" })
						.then((a) => a.blob())
						.then(createImageBitmap)
						.catch(() => null),
				);
		}),
	);
	let pcm: AudioBuffer | null = null;
	if (o.audio) {
		const can =
			typeof AudioEncoder !== "undefined" &&
			(await AudioEncoder.isConfigSupported({ codec: "mp4a.40.2", sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 }).then(
				(a) => !!a.supported,
				() => false,
			));
		if (can) pcm = await bgmPcm(o.audio, all / fps).catch(() => null);
		if (!pcm) o.mute();
	}
	const canvas = (): [OffscreenCanvas, OffscreenCanvasRenderingContext2D] => {
			const c = new OffscreenCanvas(width, height);
			return [c, c.getContext("2d")!];
		},
		[out, g] = canvas(),
		[base, under] = canvas(),
		[still, held] = canvas(),
		paint = new Painter(g, width, height, "system-ui, sans-serif");
	const mux = new Mp4Muxer({ width, height, fps }, pcm ? { sampleRate: pcm.sampleRate, channels: 2 } : null);
	let bad: unknown = null;
	const encoder = new VideoEncoder({
		output: (c, meta) => mux.addVideo(c, meta),
		error: (e) => {
			bad = e;
		},
	});
	encoder.configure(cfg);
	const credit = say(script.credit, lang),
		before = globe.live ? null : globe.time,
		t0 = performance.now(),
		words = new Fader(CAP_FADE),
		slide = new Fader(0.4);
	let key = "",
		row = -1,
		melt = -1;
	try {
		return await globe.studio({ w, h, ratio }, async (frame) => {
			for (let f = 0; f < all; f++) {
				if (o.signal.aborted) throw new DOMException("aborted", "AbortError");
				if (bad) throw bad;
				const t = f / fps,
					s = t - open;
				g.globalAlpha = 1;
				g.fillStyle = "#000";
				g.fillRect(0, 0, width, height);
				if (s < 0) paint.card(script.opening!, lang, clamp01(Math.min(t, open - t) / CARD_FADE), t);
				else if (s <= r.secs + FADE) {
					const at = Math.min(s, r.secs),
						q = r.at(at),
						m = r.marks[q.step],
						step = script.steps[q.step],
						now = [...Object.values(q.view), q.time].join();
					if (now !== key) {
						// 絵が動いた時だけ描き直す
						if (q.step !== row && step.how === "dissolve" && row >= 0) {
							held.drawImage(base, 0, 0);
							melt = q.step;
						}
						if (q.time !== null) globe.setTime(q.time);
						under.drawImage(await frame(q.view, q.step !== row ? WAIT : WAIT_MOVING), 0, 0, width, height);
						key = now;
						row = q.step;
					}
					g.drawImage(base, 0, 0);
					if (melt === q.step) {
						const a = clamp01(1 - (at - m.from - 0.3) / Math.max(0.1, m.land - m.from - 0.3));
						if (a > 0) {
							g.globalAlpha = a;
							g.drawImage(still, 0, 0);
							g.globalAlpha = 1;
						}
					}
					slide.step(q.slide && s <= r.secs ? q.step : -1, 1 / fps);
					if (slide.alpha > 0) {
						const im = images.get(slide.at),
							text = script.steps[slide.at].slide!;
						paint.slide(isImage(text) ? null : text, im ?? null, slide.alpha);
					}
					const said = q.words ? captionKey(step, lang) : "";
					words.step(
						!said ? -1 : words.at >= 0 && captionKey(script.steps[words.at], lang) === said ? words.at : q.step,
						1 / fps,
					);
					if (words.alpha > 0) {
						const l = script.steps[words.at];
						paint.caption(l.look, captionOf(l, lang), say(l.sub, lang), words.alpha);
					}
					paint.credit([credit, ...o.credits].filter(Boolean).join(" · "));
					const dark = Math.max(q.cover, 1 - s / FADE, (s - r.secs) / FADE);
					if (dark > 0) {
						g.globalAlpha = clamp01(dark);
						g.fillStyle = "#000";
						g.fillRect(0, 0, width, height);
						g.globalAlpha = 1;
					}
				} else if (end) {
					const u = s - r.secs - FADE;
					paint.card(script.ending!, lang, clamp01(Math.min(u, end - u) / CARD_FADE), u);
				}
				const v = new VideoFrame(out, { timestamp: Math.round((f * 1e6) / fps), duration: Math.round(1e6 / fps) });
				encoder.encode(v, { keyFrame: f % (fps * 2) === 0 });
				v.close();
				while (encoder.encodeQueueSize > 6) await new Promise((a) => setTimeout(a, 5));
				if (f % 5 === 0 || f === all - 1) {
					o.told(f + 1, all, ((performance.now() - t0) / 1000 / (f + 1)) * (all - f - 1));
					await new Promise((a) => setTimeout(a));
				} // 棒の数字と「やめる」のために、頁へ手を返す
			}
			await encoder.flush();
			if (bad) throw bad;
			if (pcm) await encodeAac(pcm, mux);
			return mux.finalize();
		});
	} finally {
		if (encoder.state !== "closed") encoder.close();
		globe.setTime(before);
		for (const i of images.values()) i?.close();
	}
}
