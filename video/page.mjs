// 画面ごと撮る（使い方ビデオ）：頁の時計を 1 コマずつ進め、絵が揃うのを待ってから写す。だから、遅い機械でも動きは滑らかで、何度撮っても同じになる。
// 撮る物は shot.steps（台本）。マウスの印と押したキーの札は、ここで頁の上に描く。字幕は入れない。
//
// shot = { id, secs, start: "?…#…"（{noon}＝今、昼の真ん中の経度）, now?: "2027-01-01T03:00Z"（"live"＝撮る時の時刻）, steps: [{ at, …どれか 1 つ }] }
//   at＝このカットの中の秒。for＝掛ける秒
//   { at, to, for }            マウスを動かす
//   { at, click: 所 }          押す（印がそこに居なければ、0.5 秒前から動いておく事）
//   { at, drag: [所, …], for, button?: "right" }   つかんで動かす
//   { at, wheel: 量, for }     ホイール（負＝寄る）
//   { at, key: "Escape", cap?: "Esc" }             キー
//   { at, type: 字の id, for } words の typed[id] を 1 字ずつ打つ
//   { at, eye: 枠か null, for } 画面のどこを大きく写すか
//   { at, until: 式 }          式が真になるまで、時計を止めて待つ（通信の待ちは映らない）
//   { at, run: 式 }            手では見せない準備
//   { at, set: [所の選択子, 値] }  日付や選択の欄を、その値にする（開いた一覧は写らない）
//   { at, carry: "名前" }      ファイルをつまんだ絵を、印に付ける
//   { at, files: [パス] }      印の居る所に、ファイルを落とす（パスは作品のフォルダから）
//   所＝[x, y]（1600×900 の画面の px）、CSS の選択子、"=設定の英語の名前"、"time:18:30"（時刻のつまみのその位置）、"lonlat:138.7,35.3"
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename } from "node:path";

const W = 1600,
	H = 900,
	EASE = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);

/** その時刻に太陽が真南に居る経度 */
const noon = (t) =>
	(
		(((((12 - ((t / 36e5) % 24)) * 15 + 180) % 360) + 360) % 360) -
		180
	).toFixed(1);
/** 頁の時計（performance.now・Date・requestAnimationFrame・CSS の動き）を、こちらで進める */
function clock(now) {
	const real = performance.now.bind(performance),
		raf = new Map(),
		moving = new Map(),
		RealDate = Date,
		home = real();
	let t = home,
		id = 0,
		running = true;
	const at = () => (running ? real() : t),
		stamp = () => now + at() - home;
	performance.now = () => at() + (window.__film?.late ?? 0);
	window.Date = class extends RealDate {
		constructor(...a) {
			a.length ? super(...a) : super(stamp());
		}
		static now() {
			return stamp();
		}
	};
	const realRaf = window.requestAnimationFrame.bind(window),
		realCancel = window.cancelAnimationFrame.bind(window);
	window.requestAnimationFrame = (f) => {
		const k = ++id;
		raf.set(k, f);
		if (running)
			realRaf(() => {
				if (running && raf.delete(k)) f(at());
			});
		return k;
	};
	window.cancelAnimationFrame = (k) =>
		raf.delete(k) ? undefined : realCancel(k);
	window.__film = {
		late: 0,
		globes: [],
		/** 作られた地図を覚える（2 枚の比較では、もう 1 つできる） */
		async keep(made, el) {
			const g = await made;
			window.__film.globes.push([g, el]);
			return g;
		},
		/** ここから先は、step() でだけ進む */ hold() {
			t = real();
			running = false;
		},
		step(ms) {
			t += ms;
			for (const k of window.__film.globes) k[2] ||= !!k[0].raf; // 描き直しを頼んでいた＝絵が変わる
			for (const a of document.getAnimations()) {
				if (a.playState === "finished") continue;
				a.pause();
				const c = (moving.get(a) ?? 0) + ms,
					end = a.effect?.getComputedTiming().endTime ?? 0;
				moving.set(a, c);
				if (c >= end) a.finish();
				else a.currentTime = c;
			}
			const due = [...raf.values()];
			raf.clear();
			for (const f of due) f(t);
		},
	};
}
/** 地図の絵・マウスの印・キーの札 */
function dress() {
	const css = document.createElement("style");
	css.textContent = `#globe > canvas:not(#under, .trace, .edit-shapes, .ge-overlay), .beside > canvas:not(.under) { opacity: 0 }
		#under, .under { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none }
		#hand, #keycap { position: fixed; inset: auto; margin: 0; padding: 0; border: 0; background: none; overflow: visible; pointer-events: none }
		#hand svg { display: block; width: 30px; height: 30px; filter: drop-shadow(0 2px 3px #0009) }
		#hand i { position: absolute; left: -17px; top: -17px; width: 42px; height: 42px; border-radius: 50%; border: 3px solid #ffc46b; opacity: 0 }
		#hand b { position: absolute; left: 22px; top: 22px; font: 600 15px system-ui; white-space: nowrap; color: #fff; background: #3f7fd6; border-radius: 6px; padding: 7px 11px; box-shadow: 0 3px 8px #0007 }
		#keycap { left: 50%; top: 68%; transform: translate(-50%, -50%); font: 600 34px system-ui; color: #fff; background: #10182ae6; border: 2px solid #ffffff59; border-bottom-width: 5px; border-radius: 12px; padding: 12px 26px }
		#settings { caret-color: transparent }`;
	document.head.append(css);
	const hand = Object.assign(document.createElement("div"), {
			id: "hand",
			popover: "manual",
			innerHTML: `<i></i><b hidden></b><svg viewBox="0 0 24 24"><path d="M4 2l15 11.5-6.6.9L16 21.6l-3 1.4-3.5-7.3L4 20z" fill="#fff" stroke="#111" stroke-width="1.3" stroke-linejoin="round"/></svg>`,
		}),
		cap = Object.assign(document.createElement("div"), {
			id: "keycap",
			popover: "manual",
		});
	document.documentElement.append(hand, cap);
	let drawn = null,
		asked = null;
	const beside = new Map(); // 2 枚の比較の、左の地図の絵
	Object.assign(window.__film, {
		/** 印を一番上に出し直す（設定の画面は、後から開いた物ほど上に来る） */
		show({ x, y, down, ring, key, carry }) {
			for (const e of [hand, cap])
				if (e.matches(":popover-open")) e.hidePopover();
			hand.style.left = x - 4 + "px";
			hand.style.top = y - 2 + "px";
			const i = hand.firstElementChild;
			i.style.opacity = down ? 0.9 : ring;
			i.style.transform = `scale(${down ? 0.8 : 1.35 - ring * 0.5})`;
			const file = hand.querySelector("b");
			file.hidden = !carry;
			file.textContent = carry;
			hand.showPopover();
			if (key) {
				cap.textContent = key;
				cap.showPopover();
			}
		},
		/** 地図を描き直す。変わる物が無ければ、前の絵のまま */
		async map(patience) {
			for (const k of window.__film.globes) {
				const [g, el, stale] = k;
				if (el.id === "globe" || !el.isConnected) continue;
				const was = beside.get(g),
					key = JSON.stringify([g.view, g.time, g.mercator?.name]);
				if (was?.key === key && !g.raf && !stale) continue;
				k[2] = false;
				const c = await g.snapshot({ wait: patience });
				c.className = "under";
				was?.c.remove();
				el.prepend(c);
				beside.set(g, { key, c });
			}
			const g = window.globe,
				key = JSON.stringify([
					g.view,
					g.live ? Math.round(g.time / 6e4) : g.time,
					g.body,
					g.shown,
					g.theme,
					g.light,
					g.flat,
					g.clouds,
					g.windows,
					g.figures,
					g.satellite,
					g.ridges,
					innerWidth,
				]);
			const own = window.__film.globes.find((k) => k[0] === g);
			if (drawn && key === asked && !g.raf && !own?.[2]) return false;
			if (own) own[2] = false;
			asked = key;
			window.__film.late = 0;
			const stop = setTimeout(() => (window.__film.late = 1e7), patience);
			let c;
			try {
				c = await g.snapshot({ wait: patience });
			} finally {
				clearTimeout(stop);
			}
			const late = window.__film.late > 0;
			if (late)
				console.warn(
					"late:",
					JSON.stringify({
						tiles: g.picked.missing,
						wording: g.wording,
						loading: g.stats.loading,
						models: !!g.models?.busy,
						sewing: g.gpu.sewing,
						molding: g.gpu.molding,
						clouds: g.awaited,
					}),
				);
			window.__film.late = 0;
			c.id = "under";
			drawn?.remove();
			document.getElementById("globe").prepend((drawn = c));
			if (late) asked = null; // 揃っていない絵は、次のコマで描き直す
			return late ? "late" : true;
		},
	});
}
/** 所 → 画面の px */
const place = (page, to) =>
	page.evaluate(async (to) => {
		if (Array.isArray(to)) return to;
		if (to.startsWith("lonlat:"))
			return [
				...window.globe.project(to.slice(7).split(",").map(Number)),
			].slice(0, 2);
		if (to.startsWith("time:")) {
			const r = document
					.querySelector("#options input[type=range]")
					.getBoundingClientRect(),
				[h, m] = to.slice(5).split(":").map(Number);
			return [
				r.left + 8 + ((r.width - 16) * (h * 60 + m)) / 1435,
				r.top + r.height / 2,
			];
		}
		let el;
		if (to[0] === "=") {
			const name = to.slice(1),
				lang = document.documentElement.lang,
				get = (window.__film.words ??= Promise.all([
					fetch("sky/ui.json")
						.then((r) => r.json())
						.then((u) => u[lang] ?? {}),
					lang === "en"
						? {}
						: fetch(`words/${lang}.json`).then((r) => r.json()),
				])),
				names = [name, ...(await get).map((w) => w[name])].filter(
					Boolean,
				);
			el = [
				...document.querySelectorAll(
					"#settings button, #settings label.row, #settings summary",
				),
			].find((e) => {
				const s = (
					e.matches("label")
						? e.firstElementChild.firstChild?.nodeValue
						: e.textContent
				)?.trim();
				return names.includes(s) && e.offsetParent;
			});
			el = el?.querySelector("input") ?? el;
		} else el = document.querySelector(to);
		if (!el) throw new Error(`no such thing on the page: ${to}`);
		el.scrollIntoView({ block: "nearest" });
		const r = el.getBoundingClientRect();
		return [r.left + r.width / 2, r.top + r.height / 2];
	}, to);

/** 1 カットを撮って、字幕の無い mp4 を out に書く */
export async function shootPage(
	browser,
	shot,
	{
		lang,
		size = [1920, 1080],
		fps = 30,
		base,
		out,
		typed = {},
		ratio = size[0] / W,
		patience = 20000,
		root,
		stills,
	},
) {
	const [w, h] = size,
		dpr = Math.max(1, ratio),
		now =
			shot.now === "live"
				? Date.now()
				: shot.now
					? Date.parse(shot.now)
					: Math.floor((Date.now() - 3 * 36e5) / 864e5) * 864e5 +
						3 * 36e5, // 無ければ、一番近い日本の正午
		context = await browser.newContext({
			viewport: { width: W, height: H },
			deviceScaleFactor: dpr,
			timezoneId: "Asia/Tokyo",
			locale: lang,
		}),
		page = await context.newPage(),
		cdp = await context.newCDPSession(page);
	page.on("pageerror", (e) => console.warn(`  ${shot.id}: ${e.message}`));
	page.on(
		"console",
		(m) =>
			m.text().startsWith("late:") &&
			console.warn(`  ${shot.id}: ${m.text()}`),
	);
	await page.addInitScript(clock, now);
	// 画面には出さず、写し（snapshot）だけを使う。画面の無い機械でも、本物の GPU でも同じ絵になる
	await page.route("**/app/main.ts*", async (r) => {
		const a = await r.fetch(),
			t = await a.text();
		if (!t.includes("createGlobe({"))
			throw new Error(
				"app/main.ts has changed: createGlobe({ is not there",
			);
		const head = `((o) => window.__film.keep(createGlobe({ present: false, pixelRatio: ${dpr}, ...o }), o.target))({`;
		await r.fulfill({
			response: a,
			body: t.replace("createGlobe({", head),
		});
	});
	// 共有の URL は、公開している頁の物にする（撮る時の localhost では、QR を読んでも開けない）
	await page.route("**/kit/share.ts*", async (r) => {
		const a = await r.fetch(),
			t = await a.text();
		if (!t.includes("new URL(location.href)"))
			throw new Error(
				"kit/share.ts has changed: new URL(location.href) is not there",
			);
		const live = `new URL(location.search + location.hash, "https://www.ortho-earth.com/v3/")`;
		await r.fulfill({
			response: a,
			body: t.replace("new URL(location.href)", live),
		});
	});
	const url = new URL((shot.start ?? "").replace("{noon}", noon(now)), base);
	url.searchParams.set("lang", lang);
	await page.goto(url.href);
	await page.waitForFunction(
		() => window.globe && !document.getElementById("cover"),
		null,
		{ timeout: 120000, polling: 200 },
	);
	await page.evaluate(dress);
	for (const s of shot.steps.filter((s) => s.run && s.at === 0))
		await page.evaluate(s.run);
	await page.evaluate((p) => window.__film.map(p), 60000);
	await page.evaluate(() => window.__film.hold());

	const coder = stills
			? null
			: spawn(
					"ffmpeg",
					[
						"-y",
						"-loglevel",
						"error",
						"-f",
						"image2pipe",
						"-c:v",
						"mjpeg",
						"-framerate",
						`${fps}`,
						"-i",
						"-",
						"-vf",
						`scale=${w}:${h}:in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p`,
						"-colorspace",
						"bt709",
						"-color_primaries",
						"bt709",
						"-color_trc",
						"bt709",
						"-c:v",
						"libx264",
						"-crf",
						"16",
						"-preset",
						"medium",
						"-movflags",
						"+faststart",
						out,
					],
					{ stdio: ["pipe", "inherit", "inherit"] },
				),
		ended =
			coder &&
			new Promise((ok, no) =>
				coder.on("close", (c) =>
					c ? no(new Error(`ffmpeg ${c}`)) : ok(),
				),
			),
		full = [0, 0, W, H],
		state = {
			x: W * 0.62,
			y: H * 0.55,
			down: false,
			ring: 0,
			key: "",
			keyEnd: 0,
			carry: "",
		},
		steps = shot.steps
			.filter((s) => !(s.run && s.at === 0))
			.map((s) => ({ ...s })),
		live = new Set();
	if (shot.hand) [state.x, state.y] = shot.hand;
	let eye = full,
		late = 0,
		drew = 0;
	const frames = Math.round(shot.secs * fps),
		go = async (x, y) => {
			state.x = x;
			state.y = y;
			await page.mouse.move(x, y);
		};
	await go(state.x, state.y);
	for (let n = 0; n < frames; n++) {
		const t = n / fps;
		while (steps.length && steps[0].at <= t + 1e-6) {
			const s = steps.shift();
			if (s.until) {
				const end = Date.now() + 90000;
				while (!(await page.evaluate(s.until))) {
					if (Date.now() > end)
						throw new Error(
							`${shot.id}: waited too long for ${s.until}`,
						);
					await page.evaluate(() => window.__film.step(0));
					await new Promise((r) => setTimeout(r, 100));
				}
			} else if (s.run) await page.evaluate(s.run);
			else if (s.set)
				await page.evaluate(([q, v]) => {
					const e = document.querySelector(q);
					e.value = v;
					for (const k of ["input", "change"])
						e.dispatchEvent(new Event(k, { bubbles: true }));
				}, s.set);
			else if (s.click) {
				await go(...(await place(page, s.click)));
				await page.mouse.down({ button: s.button });
				await page.mouse.up({ button: s.button });
				state.ring = 1;
			} else if (s.key) {
				await page.keyboard.press(s.key);
				if (s.cap !== null) {
					state.key = s.cap ?? s.key;
					state.keyEnd = t + 1.2;
				}
			} else if (s.carry) state.carry = s.carry;
			else if (s.files) {
				state.carry = "";
				await page.evaluate(
					([files, x, y]) => {
						const d = new DataTransfer();
						for (const [name, b64] of files)
							d.items.add(
								new File(
									[
										Uint8Array.from(atob(b64), (c) =>
											c.charCodeAt(0),
										),
									],
									name,
								),
							);
						for (const k of ["dragenter", "dragover", "drop"])
							document
								.getElementById("globe")
								.dispatchEvent(
									new DragEvent(k, {
										bubbles: true,
										cancelable: true,
										dataTransfer: d,
										clientX: x,
										clientY: y,
									}),
								);
					},
					[
						s.files.map((f) => [
							basename(f),
							readFileSync(new URL(f, root)).toString("base64"),
						]),
						state.x,
						state.y,
					],
				);
			} else {
				if (s.to)
					Object.assign(s, {
						from: [state.x, state.y],
						end: await place(page, s.to),
					});
				if (s.drag) {
					s.path = [];
					for (const p of s.drag) s.path.push(await place(page, p));
					await go(...s.path[0]);
					await page.mouse.down({ button: s.button });
					state.down = true;
				}
				if (s.type && typed[s.type] === undefined)
					throw new Error(
						`words: typed.${s.type} is missing (${lang})`,
					);
				if ("eye" in s)
					Object.assign(s, { was: eye, will: s.eye ?? full });
				s.done = 0;
				live.add(s);
			}
		}
		for (const s of live) {
			const p = Math.min(1, (t - s.at) / (s.for || 1e-6)),
				k = EASE(p);
			if (s.to)
				await go(
					s.from[0] + (s.end[0] - s.from[0]) * k,
					s.from[1] + (s.end[1] - s.from[1]) * k,
				);
			if (s.path) {
				const q = k * (s.path.length - 1),
					i = Math.min(s.path.length - 2, Math.floor(q)),
					[a, b] = [s.path[i], s.path[i + 1]];
				await go(
					a[0] + (b[0] - a[0]) * (q - i),
					a[1] + (b[1] - a[1]) * (q - i),
				);
				if (p >= 1 && t >= s.at + s.for + 0.15) {
					await page.mouse.up({ button: s.button });
					state.down = false;
				} else if (p >= 1) continue; // 少し止めてから離す（弾いた事にしない）
			}
			if (s.wheel) {
				const d = s.wheel * k - s.done;
				if (d) await page.mouse.wheel(0, d);
				s.done += d;
			}
			if (s.type) {
				const all = [...typed[s.type]],
					upto = Math.ceil(all.length * p);
				for (; s.done < upto; s.done++)
					await page.keyboard.insertText(all[s.done]);
			}
			if (s.will) eye = s.was.map((v, i) => v + (s.will[i] - v) * k);
			if (p >= 1) live.delete(s);
		}
		await page.evaluate((ms) => window.__film.step(ms), 1000 / fps);
		if (!stills || stills.some((s) => Math.round(s * fps) === n)) {
			const r = await page.evaluate(
				(p) => window.__film.map(p),
				patience,
			);
			if (r) drew++;
			if (r === "late") late++;
		}
		if (t > state.keyEnd) state.key = "";
		await page.evaluate((s) => window.__film.show(s), state);
		state.ring = Math.max(0, state.ring - 2.5 / fps);
		if (stills && !stills.some((s) => Math.round(s * fps) === n)) continue;
		const { data } = await cdp.send("Page.captureScreenshot", {
				format: "jpeg",
				quality: 95,
				clip: {
					x: eye[0],
					y: eye[1],
					width: eye[2],
					height: eye[3],
					scale: w / dpr / eye[2],
				},
			}),
			image = Buffer.from(data, "base64");
		if (stills) {
			const { writeFileSync } = await import("node:fs");
			writeFileSync(out.replace(/\.mp4$/, `-${t.toFixed(1)}.jpg`), image);
		} else if (!coder.stdin.write(image))
			await new Promise((r) => coder.stdin.once("drain", r));
	}
	console.log(`  ${shot.id}: ${frames} frames, the map drawn ${drew} times`);
	if (late)
		console.warn(
			`  ${shot.id}: ${late} frames were taken before every tile had come`,
		);
	coder?.stdin.end();
	await ended;
	await context.close();
}
