// 本物の WebGPU（Chromium の SwiftShader）で demo の束を描き、絵の画素を見る。絵は tests/shots/ に残す。
// Playwright は repo の根の物を使う（別のブラウザなら CHROMIUM=<path>）。node tests/gpu.mjs [dpr] [描く場面,…]
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "vite";
import { cloudServer, skies } from "./make-weather.mjs";
import { CITY, FUJI } from "./make-demo-places.mjs";

const MODEL = JSON.parse(readFileSync(new URL("../public/demo/models/index.json", import.meta.url), "utf8")).items[0];
import { chromium } from "playwright";
const dpr = +(process.argv[2] ?? 1),
	out = new URL("./shots/", import.meta.url);
mkdirSync(out, { recursive: true });
const server = await (
	await createServer({ root: new URL("..", import.meta.url).pathname, logLevel: "error", server: { port: 0 } })
).listen();
const browser = await chromium.launch({
	executablePath: process.env.CHROMIUM,
	args: ["--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader"],
});
let failed = 0;
try {
	const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
	page.on("console", (m) => {
		if (m.type() === "error" || m.type() === "warning") console.log("  page:", m.text());
	});
	page.on("pageerror", (e) => {
		failed++;
		console.log("  page error:", e.message);
	});
	await skies(page.context());
	// 記憶の少ない機械（CI の 7 GB など＝deviceMemory 4）では、本体は細かい形（LoD3）を読まない。検定は、機械によらず同じ物を描く
	await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "deviceMemory", { get: () => 8 }));
	await page.goto(server.resolvedUrls.local[0] + "tests/gpu.html");
	await page.waitForFunction(() => window.ready);
	await page.evaluate((d) => window.start(d), dpr);
	const px = (x, y) => page.evaluate(([x, y]) => window.pixel(x, y), [x * dpr, y * dpr]);
	const near = (c, want, tol, what) =>
		assert.ok(
			c.slice(0, 3).every((v, i) => Math.abs(v - want[i]) <= tol),
			`${what}: ${c.slice(0, 3)} is not near ${want}`,
		);
	const [clon, clat] = CITY,
		[flon, flat] = FUJI;
	await page.evaluate(() => window.globe.setTime(Date.UTC(2026, 11, 28, 3))); // 日本の昼・満月の少し後
	// 土星の夜の側の真上から：手前の環に土星の影が落ちる所の明るさ
	const shade = async (name) => {
		await page.evaluate(() => window.shot({ ...window.globe.view, lon: window.globe.view.lon + 180 }));
		writeFileSync(new URL(name + ".png", out), Buffer.from((await page.evaluate(() => last.toDataURL())).split(",")[1], "base64"));
		const c = await px(480, 632);
		return c[0] + c[1] + c[2];
	};
	// 雲の有無で、画面の [上, 下] の間の画素の 5% 以上が明るくなる
	const veiled = async (what, [top, bottom], least) => {
		const part = await page.evaluate(
			async ([a, b, least]) => {
				const read = () => {
						const { width: w, height: h } = last;
						return last.getContext("2d").getImageData(0, Math.round(h * a), w, Math.round(h * (b - a))).data;
					},
					on = read();
				globe.setClouds(false);
				await window.shot(null);
				const off = read();
				let n = 0;
				for (let i = 0; i < on.length; i += 4) if (on[i] - off[i] > least) n++;
				globe.setClouds(true);
				return n / (on.length / 4);
			},
			[top, bottom, least],
		);
		assert.ok(part > 0.05 && part < 0.99, `${what}: ${(part * 100).toFixed(1)}% is brighter`);
	};
	// 太陽光を切った絵と比べて、暗い所が在る。止まっていれば影の絵は描き直さない
	const shaded = async (what) => {
		const part = await page.evaluate(async () => {
			await window.shot(null);
			const read = () => last.getContext("2d").getImageData(0, 0, last.width, last.height).data,
				on = read(),
				{ range } = globe.gpu.sun,
				times = () => String(globe.gpu.sun.drawn.map((d) => d?.at)),
				at = times();
			await window.shot(null);
			const kept = range && globe.gpu.sun.range === range && times() === at;
			globe.setLight(false);
			await window.shot(null);
			const off = read();
			let n = 0;
			for (let i = 0; i < on.length; i += 4) if (off[i] - on[i] > 25) n++;
			globe.setLight(true);
			return [n / (on.length / 4), kept];
		});
		assert.ok(part[0] > 0.03 && part[0] < 0.9, `${what}: ${(part[0] * 100).toFixed(1)}% is in shadow`);
		assert.ok(part[1], "the shadow map is reused");
	};
	const only = process.argv[3]?.split(","),
		cases = {
			globe: [
				{ lon: 137, lat: 30, zoom: 2.3, pitch: 0, bearing: 0 },
				async () => {
					const c = await px(8, 8);
					assert.ok(c[2] < 80, `space is dark: ${c}`);
					const s = await px(600, 330);
					assert.ok(s[2] > s[0] + 20, `the Pacific is blue: ${s}`);
				},
			],
			lakes: [
				{ lon: -87, lat: 44, zoom: 4.2, pitch: 0, bearing: 0 },
				async () => {
					const p = await page.evaluate(() => window.globe.project([-87, 43.3])),
						c = await px(Math.round(p[0]), Math.round(p[1]));
					assert.ok(c[2] > c[0] + 15, `Lake Michigan is water: ${c}`);
				},
			],
			japan: [{ lon: 138.5, lat: 36.5, zoom: 5.6, pitch: 0, bearing: 0 }],
			fuji: [
				{ lon: flon, lat: flat, zoom: 11.3, pitch: 68, bearing: 20 },
				async () => {
					const h = await page.evaluate((p) => window.globe.heightAt(p), FUJI);
					assert.ok(h > 3000 && h < 5500, `the summit is ${h} m`);
					const c = await px(480, 8);
					assert.ok(c[2] >= c[0], `sky above: ${c}`);
				},
			],
			// 山腹から見上げる：目よりずっと高い頂上も、途切れない
			lookup: [
				{ lon: flon, lat: flat - 0.03, zoom: 15.8, pitch: 75, bearing: 0 },
				async () => {
					const p = await page.evaluate((p) => window.globe.project(p, window.globe.heightAt(p)), FUJI);
					assert.ok(p && p[1] > 4 && p[1] < 320, `the summit is in view: ${p}`);
					const above = await px(Math.round(p[0]), Math.max(1, Math.round(p[1]) - 25)),
						c = await px(Math.round(p[0]), Math.round(p[1]) + 12);
					assert.ok(above[2] > above[0] + 20, `sky above the summit: ${above}`);
					assert.ok(c[2] < c[0] + 10, `the summit is ground, not sky: ${c}`);
				},
			],
			streets: [{ lon: clon, lat: clat, zoom: 15.8, pitch: 35, bearing: 25 }],
			town: [{ lon: clon, lat: clat, zoom: 14.6, pitch: 0, bearing: 0 }, () => green("the park is green")],
			city: [{ lon: clon, lat: clat, zoom: 16.4, pitch: 58, bearing: 30 }],
			// 低スペックモード：描く量が減り、手前の街は残る（立ち方が同じになる zoom 17 で比べる）
			lite: [
				{ lon: clon, lat: clat, zoom: 17, pitch: 58, bearing: 30 },
				async () => {
					const r = await page.evaluate(async () => {
						const g = window.globe,
							read = () => last.getContext("2d").getImageData(0, last.height * 0.5, last.width, last.height * 0.5).data;
						g.setLite(false);
						await window.shot(null);
						const full = g.gpu.load,
							a = read();
						g.setLite(true);
						await window.shot(null);
						const less = g.gpu.load,
							b = read();
						g.setLite(false);
						let n = 0;
						for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) > 40) n++;
						return [less / full, n / (a.length / 4)];
					});
					assert.ok(r[0] < 0.7, `it draws ${(r[0] * 100).toFixed(0)}%`);
					assert.ok(r[1] < 0.05, `${(r[1] * 100).toFixed(1)}% of the near half differs`);
				},
			],
			street: [{ lon: clon + 0.002, lat: clat, zoom: 18.6, pitch: 35, bearing: -20 }],
			avenue: [
				{ lon: clon - 480 / 90400, lat: clat + 300 / 111000, zoom: 19, pitch: 62, bearing: 8 },
				async () => {
					const p = await page.evaluate(
						([lon, lat]) => window.globe.project([lon, lat], 9),
						[clon - 471 / 90400, clat + 308 / 111000],
					);
					assert.ok(p, "a tree is in view");
				},
			],
			pylons: [{ lon: clon - 400 / 90400, lat: clat + 1150 / 111000, zoom: 18, pitch: 70, bearing: 60 }],
			ropeway: [
				{ lon: clon - 700 / 90400, lat: clat + 700 / 111000, zoom: 15.4, pitch: 0, bearing: 0 },
				async () => {
					const c = await px(480, 320);
					assert.ok(c[0] < 175 && Math.abs(c[0] - c[1]) < 25, `the ropeway crosses the middle: ${c}`);
				},
			],
			model: [
				{ ...MODEL, zoom: 17.3, pitch: 60, bearing: 25 },
				async () => {
					// 細かい形：タイルの棟と入れ替わり、押すと色が変わる
					const at = await page.evaluate((m) => window.globe.project([m.lon, m.lat], m.ground + m.height * 0.9), MODEL),
						[x, y] = at.map(Math.round),
						roof = await px(x, y);
					assert.ok(roof[0] > roof[2] + 60, `the red roof is there: ${roof}`);
					assert.deepEqual(
						await page.evaluate(() => {
							const s = window.globe.compose().scene;
							return [s.models.length, [...s.holes.values()].map((h) => h.length)];
						}),
						[1, [1]],
					);
					assert.ok(
						await page.evaluate(() => window.globe.attribution.some((c) => c.text === "test model")),
						"its source is credited",
					);
					const wall = await page.evaluate((m) => window.globe.project([m.lon, m.lat], m.ground + m.height * 0.4), MODEL);
					assert.ok(await page.evaluate(([x, y]) => window.globe.pick(x, y), wall), "it can be picked");
					await page.evaluate(() => window.shot());
					const c = await px(x, y);
					assert.ok(c[2] > c[0], `the chosen building is blue: ${c}`);
					await page.evaluate(() => window.globe.unpick());
					await page.evaluate((v) => window.shot(v), { ...MODEL, zoom: 16.5, pitch: 60, bearing: 25 });
					assert.equal(
						await page.evaluate(() => window.globe.compose().scene.models.length),
						0,
						"zoomed out, the plain building is back",
					);
				},
			],
			// 経緯線：東経 150 度・北緯 30 度の交わりは、まわりの海より明るい。zoom 7 からは無い
			graticule: [
				{ lon: 150, lat: 30, zoom: 4, pitch: 0, bearing: 0 },
				async () => {
					const lift = async (v) => {
						await page.evaluate((v) => window.shot(v, { labels: false }), v);
						const row = await page.evaluate(() => {
								const y = Math.round(last.height / 2 + 40),
									d = last.getContext("2d").getImageData(0, y, last.width, 1).data;
								return Array.from({ length: last.width }, (_, x) => d[x * 4]);
							}),
							m = row.length / 2;
						return Math.max(...row.slice(m - 2, m + 3)) - row[m - 12];
					};
					const v = { lon: 150, lat: 30, pitch: 0, bearing: 0 },
						seen = await lift({ ...v, zoom: 4 }),
						gone = await lift({ ...v, zoom: 7.1 });
					assert.ok(seen > 15, `the 150E meridian is ${seen} brighter`);
					assert.ok(gone < 8, `at zoom 7.1 it is gone: ${gone}`);
				},
			],
			// 寄った地図の雲：引くと海の上に白く、夜は灰色。くぐると空の雲
			clouds: [{ lon: 137, lat: 36, zoom: 4.2, pitch: 0, bearing: 0 }, () => veiled("clouds", [0, 1], 40), { clouds: true }],
			// 写真の地球と重なる間：写真の球が雲を隠さない（隠すと、球の面ごとの丸い模様になる）
			cloudsfar: [
				{ lon: 137, lat: 20, zoom: 3.4, pitch: 0, bearing: 0 },
				() => veiled("clouds over the photo", [0, 1], 25),
				{ clouds: true },
			],
			cloudsnight: [{ lon: 137, lat: 36, zoom: 4.2, pitch: 0, bearing: 0 }, null, { clouds: true, hour: 12 }],
			// 傾けて寄ると、雲に高低差が付く：低スペックモード（1 枚の殻）とは違う絵になる
			cloudstall: [
				{ lon: 152, lat: 38, zoom: 7.6, pitch: 60, bearing: 0 },
				async () => {
					const part = await page.evaluate(async () => {
						const read = () => last.getContext("2d").getImageData(0, 0, last.width, last.height).data,
							tall = read();
						globe.setLite(true);
						await window.shot(null);
						const flat = read();
						globe.setLite(false);
						let n = 0;
						for (let i = 0; i < tall.length; i += 4) if (Math.abs(tall[i] - flat[i]) > 12) n++;
						return n / (tall.length / 4);
					});
					assert.ok(part > 0.05, `${(part * 100).toFixed(1)}% differs from the flat shell`);
				},
				{ clouds: true },
			],
			cloudsclose: [
				{ lon: 152, lat: 38, zoom: 9.5, pitch: 50, bearing: 0 },
				() => veiled("clouds up close", [0, 1], 12),
				{ clouds: true },
			],
			cloudsky: [
				{ lon: 152, lat: 38, zoom: 13.5, pitch: 80, bearing: 60 },
				() => veiled("clouds in the sky", [0, 0.25], 8),
				{ clouds: true },
			],
			// 夜の窓明かりと、そのにじみ：入れると街に明るい画素が増え、にじみでまわりも明るくなる。昼は何も変わらず、にじみの絵も挟まない
			windows: [
				{ lon: clon, lat: clat, zoom: 17.2, pitch: 62, bearing: 10 },
				async () => {
					const r = await page.evaluate(async () => {
						const g = window.globe,
							k = await import("/kit/finish.ts"),
							read = async () => {
								await window.shot(null, { labels: false });
								return last.getContext("2d").getImageData(0, 0, last.width, last.height).data.slice();
							},
							lum = (d, i) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2],
							sum = (d, f) => {
								let n = 0;
								for (let i = 0; i < d.length; i += 4) n += f(i);
								return n / (d.length / 4);
							};
						const dark = await read();
						g.setWindows(true);
						const lit = await read();
						g.setTime(Date.UTC(2026, 11, 28, 9));
						const early = await read();
						g.setTime(Date.UTC(2026, 11, 28, 16, 30));
						const late = await read();
						g.setTime(Date.UTC(2026, 11, 28, 12));
						g.setFinish(k.finish(k.NIGHT_GLOW));
						const glow = await read();
						const between = !!g.gpu.mid;
						g.setTime(Date.UTC(2026, 11, 28, 3));
						const day = await read(),
							dayMid = !!g.gpu.mid;
						g.setWindows(false);
						g.setFinish(null);
						const plain = await read();
						g.setTime(Date.UTC(2026, 11, 28, 12));
						g.setWindows(true);
						g.setFinish(k.finish(k.NIGHT_GLOW));
						await read();
						const out = {
							early: sum(early, (i) => +(lum(early, i) > lum(dark, i) + 40)),
							late: sum(late, (i) => +(lum(late, i) > lum(dark, i) + 40)),
							relit: sum(late, (i) => +(lum(late, i) > lum(early, i) + 40)),
							bright: sum(lit, (i) => +(lum(lit, i) > lum(dark, i) + 40)),
							spread: sum(glow, (i) => +(lum(glow, i) > lum(lit, i) + 4)),
							dimmer: sum(glow, (i) => +(lum(glow, i) < lum(lit, i) - 4)),
							between,
							dayMid,
							day: sum(day, (i) => +(Math.abs(lum(day, i) - lum(plain, i)) > 2)),
						};
						return out;
					});
					writeFileSync(
						new URL("windows.png", out),
						Buffer.from((await page.evaluate(() => window.last.toDataURL())).split(",")[1], "base64"),
					);
					await page.evaluate(() => {
						window.globe.setWindows(false);
						window.globe.setFinish(null);
					});
					console.log(JSON.stringify(r));
					assert.ok(r.bright > 0.004 && r.bright < 0.4, "windows are lit");
					assert.ok(r.late > r.early * 0.25 && r.late < r.early * 0.65, "half of them are out in the small hours");
					assert.ok(r.relit < r.early * 0.02, "windows only go out");
					assert.ok(r.spread > 0.01, "the light spreads");
					assert.ok(r.dimmer < 0.001, "nothing gets darker");
					assert.ok(r.between && !r.dayMid, "the extra picture is only used at night");
					assert.ok(r.day < 0.001, "the day is as it was");
				},
				{ hour: 12 },
			],
			// 仕上げの全部：縁の均し・調子・四隅の暗さ・色の表（赤と青を入れ替える表）
			finish: [
				{ lon: clon, lat: clat, zoom: 17.2, pitch: 50, bearing: 10 },
				async () => {
					const r = await page.evaluate(async () => {
						const g = window.globe,
							k = await import("/kit/finish.ts"),
							read = async () => {
								await window.shot(null, { labels: false });
								const c = last.getContext("2d"),
									at = (x, y) =>
										[...c.getImageData(x, y, 24, 24).data]
											.reduce((s, v, i) => ((s[i % 4] += v / 576), s), [0, 0, 0, 0])
											.slice(0, 3);
								return [at(0, 0), at(last.width / 2, last.height / 2)];
							};
						const plain = await read();
						g.setFinish(k.finish({ vignette: true }));
						const dim = await read();
						g.setFinish(k.finish({ fxaa: true }));
						const even = await read();
						let cube = "LUT_3D_SIZE 2\n";
						for (let b = 0; b < 2; b++) for (let y = 0; y < 2; y++) for (let r = 0; r < 2; r++) cube += `${b} ${y} ${r}\n`;
						const come = new Promise((ok) =>
							g.setFinish(k.finish({ lut: { url: URL.createObjectURL(new Blob([cube], { type: "text/plain" })) } }, ok)),
						);
						await come;
						const swapped = await read();
						g.setFinish(k.finish({ tonemap: { mode: "aces", exposure: 0.4 } }));
						const toned = await read();
						g.setFinish(k.finish({ bloom: true, vignette: true, fxaa: true, tonemap: true }));
						await read();
						return { plain, dim, even, swapped, toned };
					});
					writeFileSync(
						new URL("finish.png", out),
						Buffer.from((await page.evaluate(() => window.last.toDataURL())).split(",")[1], "base64"),
					);
					await page.evaluate(() => window.globe.setFinish(null));
					const sum = (c) => c[0] + c[1] + c[2],
						near = (a, b, e) => a.every((v, i) => Math.abs(v - b[i]) < e);
					console.log(JSON.stringify(r, (_, v) => (typeof v === "number" ? Math.round(v) : v)));
					assert.ok(
						sum(r.dim[0]) < sum(r.plain[0]) * 0.8 && near(r.dim[1], r.plain[1], 3),
						"the corners get darker, the middle does not",
					);
					assert.ok(near(r.even[1], r.plain[1], 8), "smoothing keeps the colours");
					assert.ok(
						[0, 1].every((i) => near(r.swapped[i], [...r.plain[i]].reverse(), 4)),
						"the table swaps red and blue",
					);
					assert.ok(sum(r.toned[1]) < sum(r.plain[1]), "the tone curve darkens");
				},
			],
			// 影：冬至の頃の朝・昼・夕（日本時間 10・12・14 時）。向きが時刻で変わる
			shadowam: [{ lon: clon, lat: clat, zoom: 17.2, pitch: 50, bearing: 10 }, () => shaded("morning"), { hour: 1 }],
			shadownoon: [{ lon: clon, lat: clat, zoom: 17.2, pitch: 50, bearing: 10 }, () => shaded("noon"), { hour: 3 }],
			shadowpm: [{ lon: clon, lat: clat, zoom: 17.2, pitch: 50, bearing: 10 }, () => shaded("afternoon"), { hour: 5 }],
			shadowplan: [{ lon: clon, lat: clat, zoom: 16.8, pitch: 0, bearing: 0 }, () => shaded("from above"), { hour: 5 }],
			// 力のある端末の影：影の絵が細かくなり、影の広さは変わらない（や抜けが無い）
			shadowrich: [
				{ lon: clon, lat: clat, zoom: 17.2, pitch: 50, bearing: 10 },
				async () => {
					const r = await page.evaluate(async () => {
						const read = async () => {
								await window.shot(null, { labels: false });
								return last.getContext("2d").getImageData(0, 0, last.width, last.height).data;
							},
							size = () => globe.gpu.sun.size;
						globe.rich = false;
						const plain = await read(),
							a = size();
						globe.rich = true;
						const fine = await read(),
							b = size();
						globe.setLight(false);
						const off = await read();
						globe.setLight(true);
						const dark = (px) => {
							let n = 0;
							for (let i = 0; i < px.length; i += 4) if (off[i] - px[i] > 25) n++;
							return n / (px.length / 4);
						};
						return { a, b, plain: dark(plain), fine: dark(fine) };
					});
					assert.deepEqual([r.a, r.b], [2048, 4096]);
					assert.ok(r.fine > 0.03 && Math.abs(r.fine - r.plain) < 0.02, `as much shadow as before: ${JSON.stringify(r)}`);
				},
				{ hour: 3 },
			],
			// 山の影：冬の朝の富士山は、北西の側に影を落とし、南東の側には落とさない。低スペックモードでは無い
			ridge: [
				{ lon: flon, lat: flat, zoom: 11.3, pitch: 0, bearing: 0 },
				async () => {
					const r = await page.evaluate(
						async ([lon, lat]) => {
							const spots = [globe.project([lon - 0.09, lat + 0.05, 0]), globe.project([lon + 0.09, lat - 0.05, 0])];
							const read = async () => {
								await window.shot(null, { labels: false });
								const g = last.getContext("2d"),
									k = last.width / 960;
								return spots.map(([x, y]) => g.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data[0]);
							};
							await window.shot(null);
							const on = await read();
							globe.setLite(true);
							const off = await read();
							globe.setLite(false);
							globe.setRidges(false);
							const cut = await read();
							globe.setRidges(true);
							return { on, off, cut, any: globe.gpu.ridge?.any };
						},
						[flon, flat],
					);
					assert.ok(r.any && r.off[0] - r.on[0] > 12, `a shadow to the north-west: ${JSON.stringify(r)}`);
					assert.ok(r.cut[0] - r.on[0] > 12, `the switch takes it away: ${JSON.stringify(r)}`);
					assert.ok(Math.abs(r.off[1] - r.on[1]) < 6, `none to the south-east: ${JSON.stringify(r)}`);
				},
				{ hour: 23 },
			],
			// 日の入りから夜まで：ひと続きに暗くなる（影が消えた後に、明るい時間が挟まらない）
			sunset: [
				{ lon: clon, lat: clat, zoom: 17.2, pitch: 50, bearing: 10 },
				async () => {
					const l = await page.evaluate(async () => {
						const out = [];
						for (const t of ["15:30", "15:50", "16:05", "16:15", "16:25", "16:35", "16:50", "17:05", "17:20", "17:40"]) {
							globe.setTime(Date.parse(`2026-12-28T${t}:00+09:00`));
							await window.shot(null, { labels: false });
							const d = last.getContext("2d").getImageData(0, 0, last.width, last.height).data;
							let s = 0;
							for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2];
							out.push(s / (d.length / 4) / 3);
						}
						return out;
					});
					console.log("  ", l.map((v) => v.toFixed(0)).join(" "));
					l.forEach((v, i) =>
						assert.ok(!i || (v < l[i - 1] + 1.5 && v > l[i - 1] - 45), `darker step by step: ${l.map((v) => v.toFixed(0))}`),
					);
				},
			],
			// 日の入りの空：太陽の側の地平線は赤く（赤 > 緑 > 青）、反対の側は赤くならない
			redsky: [
				{ lon: clon, lat: clat, zoom: 13.2, pitch: 84, bearing: 242 },
				async () => {
					const [west, east] = await page.evaluate(async () => {
						globe.setTime(Date.parse("2026-12-28T16:32:00+09:00"));
						const at = async (bearing) => {
							globe.jumpTo({ ...globe.view, bearing });
							await window.shot(null, { labels: false });
							return window.pixel(480, 100);
						};
						return [await at(242), await at(62)];
					});
					assert.ok(west[0] - west[1] > 65 && west[1] - west[2] > 25, `the sky at sunset is red: ${west}`);
					assert.ok(east[0] - east[2] < 30, `the other side is not: ${east}`);
				},
			],
			plan: [{ lon: clon - 400 / 90400, lat: clat + 1150 / 111000, zoom: 17.6, pitch: 0, bearing: 0 }],
			// 地図の夜（日本の 21 時）。読める明るさは残す
			nightcity: [
				{ lon: clon, lat: clat, zoom: 16.4, pitch: 58, bearing: 30 },
				async () => {
					const c = await px(480, 600);
					assert.ok(c[0] + c[1] + c[2] < 420, `the city is dark: ${c}`);
				},
				{ hour: 12 },
			],
			nighttown: [{ lon: clon, lat: clat, zoom: 14.6, pitch: 0, bearing: 0 }, null, { hour: 12 }],
			nightfuji: [
				{ lon: flon, lat: flat, zoom: 11.3, pitch: 72, bearing: 20 },
				async () => {
					const c = await px(480, 8);
					assert.ok(c[0] + c[1] + c[2] < 120, `the sky is dark: ${c}`);
				},
				{ hour: 12 },
			],
			nightjapan: [{ lon: 138.5, lat: 36.5, zoom: 5, pitch: 0, bearing: 0 }, null, { hour: 12 }],
			figures: [{ lon: 137, lat: -10, zoom: 1, pitch: 0, bearing: 0 }, null, { figures: true, hour: 15 }],
			messier: [{ lon: 48, lat: -14, zoom: 1, pitch: 0, bearing: 0 }, null, { figures: true, hour: 15 }],
			andromeda: [{ lon: -128, lat: -24, zoom: 1, pitch: 0, bearing: 0 }, null, { figures: true, hour: 15 }],
			nightsky: [{ lon: flon, lat: flat, zoom: 12, pitch: 82, bearing: 150 }, null, { figures: true, hour: 13 }],
			dawn: [{ lon: 100, lat: 25, zoom: 3.8, pitch: 0, bearing: 0 }, null, { hour: 0 }],
			nightoff: [
				{ lon: clon, lat: clat, zoom: 14.6, pitch: 0, bearing: 0 },
				() => green("evenly lit when the sunlight is off"),
				{ hour: 12, light: false },
			],
			// 宇宙：時刻を止めて描く。引いた地球（昼・夜・雲）・太陽系・月の全体と地面・土星・火星
			space: [
				{ lon: 137, lat: 20, zoom: 0.8, pitch: 0, bearing: 0 },
				async () => {
					const a = await px(480, 320),
						b = await px(5, 5);
					assert.ok(b[0] + b[1] + b[2] < 60, `space is dark: ${b}`);
					assert.ok(a[0] + a[1] + a[2] > 40, `the Earth is there: ${a}`);
				},
			],
			night: [{ lon: -60, lat: 20, zoom: 0.8, pitch: 0, bearing: 0 }],
			mix: [{ lon: 100, lat: 20, zoom: 3.25, pitch: 0, bearing: 0 }],
			dusk: [
				{ lon: 40, lat: 20, zoom: 2.95, pitch: 0, bearing: 0 },
				async () => {
					const night = await px(330, 330),
						day = await px(640, 330);
					assert.ok(night[0] + night[1] + night[2] < 150 && day[0] + day[1] + day[2] > 200, `night ${night}, day ${day}`);
				},
			],
			inner: [{ lon: 137, lat: 60, zoom: -11.5, pitch: 0, bearing: 0 }],
			outer: [{ lon: 137, lat: 60, zoom: -16, pitch: 0, bearing: 0 }],
			moon: [
				"moon",
				{},
				async () => {
					const c = await px(480, 320);
					assert.ok(c[0] > 40 && Math.abs(c[0] - c[2]) < 30, `the Moon is grey and lit: ${c}`);
				},
			],
			mooneven: ["moon", {}, null, { light: false }],
			crater: [
				"moon",
				{ lon: 5, lat: 5, zoom: 7.9, pitch: 60 },
				async () => {
					const h = await page.evaluate(() => window.globe.heightAt([5, 5]));
					assert.ok(h !== null && h !== 0 && Math.abs(h) < 12000, `height ${h}`);
				},
			],
			saturn: [
				"saturn",
				{ lat: 25 },
				async () => {
					const c = await shade("saturnshade");
					assert.ok(c < 40, `Saturn shades its ring: ${c}`);
				},
			],
			saturneven: [
				"saturn",
				{ lat: 25 },
				async () => {
					const c = await shade("saturnnoshade");
					assert.ok(c > 100, `without sunlight the ring has no shadow: ${c}`);
				},
				{ light: false },
			],
			mars: ["mars", {}],
			pole: [{ lon: 0, lat: 89.9, zoom: 3.5, pitch: 0, bearing: 0 }],
		};
	const green = async (name, view, o) => {
		if (view) await page.evaluate(([v, o]) => window.shot(v, o), [view, o]);
		const p = await page.evaluate(([lon, lat]) => window.globe.project([lon - 800 / 90400, lat + 550 / 111000]), CITY);
		near(await px(Math.round(p[0]), Math.round(p[1])), [0xd6, 0xe6, 0xc8], 14, name);
	};
	// 平らな世界地図：開くと、地球の裏側も 1 枚に見える。畳むと元の地球儀。寄る所へ飛べば、ひとりでに地球儀へ戻る
	if (!only || only.includes("flat"))
		try {
			await page.evaluate(() => {
				globe.setTime(Date.UTC(2026, 11, 28, 3));
				globe.jumpTo({ lon: 139, lat: 10, zoom: 2.2, pitch: 0, bearing: 0 }, "earth");
			});
			await page.evaluate(() => globe.setFlat(true));
			await page.evaluate(() => window.shot(null));
			writeFileSync(new URL("flat.png", out), Buffer.from((await page.evaluate(() => last.toDataURL())).split(",")[1], "base64"));
			const rio = await page.evaluate(() => globe.project([-75, -5])),
				land = await px(Math.round(rio[0]), Math.round(rio[1])),
				sea = await px(560, 330),
				out_ = await px(5, 5);
			assert.ok(rio[0] > 850 && rio[0] < 959 && land[0] + land[1] + land[2] > 60, `South America is on the map: ${rio} ${land}`);
			assert.ok(sea[2] > sea[0] + 20, `the Pacific is blue: ${sea}`);
			near(out_, [0x2a, 0x31, 0x3d], 1, "plain outside the map");
			// 宇宙は無い：星座を入れても、地図の外は無地のまま
			await page.evaluate(() => globe.setFigures(true));
			await page.evaluate(() => window.shot(null, { labels: false }));
			const strewn = await page.evaluate(() => {
				const d = last.getContext("2d").getImageData(0, 0, last.width, 30).data;
				let n = 0;
				for (let i = 0; i < d.length; i += 4)
					if (Math.abs(d[i] - d[0]) + Math.abs(d[i + 1] - d[1]) + Math.abs(d[i + 2] - d[2]) > 3) n++;
				return n;
			});
			await page.evaluate(() => globe.setFigures(false));
			assert.equal(strewn, 0, "no stars or constellations behind the flat map");
			// つまんだ所は指に付き、ホイールはその所を動かさずに寄る
			await page.evaluate(() => globe.jumpTo({ zoom: 4, lon: 0, lat: 0 }));
			const held = await page.evaluate(() => globe.unproject(600, 200));
			await page.mouse.move(600, 200);
			await page.mouse.down();
			await page.mouse.move(400, 330, { steps: 4 });
			await page.waitForTimeout(250);
			await page.mouse.up();
			const at = () => page.evaluate((p) => globe.project([p[0], p[1]]), held),
				a = await at();
			assert.ok(Math.hypot(a[0] - 400, a[1] - 330) < 1, `the point follows the pointer: ${a}`);
			await page.mouse.wheel(0, -300);
			await page.waitForTimeout(900);
			const b = await at();
			assert.ok(
				Math.hypot(b[0] - 400, b[1] - 330) < 1 && (await page.evaluate(() => globe.view.zoom > 4.4)),
				`the wheel keeps the point: ${b}`,
			);
			await page.evaluate(() => globe.jumpTo({ zoom: 2.2, lon: 139, lat: 10 }));
			await page.evaluate(() => globe.setFlat(false));
			assert.deepEqual(await page.evaluate(() => [globe.flat, globe.cam.flat, globe.project([-75, -5])?.[0] > 850]), [
				false,
				0,
				false,
			]);
			await page.evaluate(async () => {
				await globe.setFlat(true, true);
				await globe.flyTo({ lon: 139.7, lat: 35.7, zoom: 11 });
			});
			assert.deepEqual(await page.evaluate(() => [globe.flat, Math.round(globe.view.zoom)]), [false, 11]);
			console.log("flat     ok");
		} catch (e) {
			failed++;
			console.log("flat     FAILED", e.message);
		}
	// 建物の後ろの字は出ない。真上からは調べもしない。答えが出たら、描くのをやめる
	try {
		const see = (pitch) =>
			page.evaluate(
				async (v) => {
					await shot(v);
					const k = [...globe.sight.known.values()];
					await new Promise((r) => setTimeout(r, 600));
					const n = globe.stats.frames;
					await new Promise((r) => setTimeout(r, 400));
					return { all: k.length, hidden: k.filter(Boolean).length, more: globe.stats.frames - n, errors: [...errors] };
				},
				{ lon: clon, lat: clat, zoom: 17, pitch, bearing: 30 },
			);
		const down = await see(0),
			tilted = await see(30);
		assert.equal(down.all, 0, "nothing is asked from above");
		assert.ok(tilted.hidden > 5 && tilted.hidden < tilted.all * 0.6, `some names are behind buildings: ${JSON.stringify(tilted)}`);
		assert.equal(tilted.more, 0, "it comes to rest");
		assert.deepEqual(tilted.errors, []);
		console.log("sight    ok");
	} catch (e) {
		failed++;
		console.log("sight    FAILED", e.message);
	}
	// 引いた直後（何も届かない間）も、描いてあった街が残る
	try {
		await page.evaluate((v) => window.shot(v), { ...cases.town[0], zoom: 15.2 });
		await page.evaluate(() => {
			const p = window.globe.tiles.pool;
			p.free = () => false;
		});
		await green("the park stays while zooming out", { ...cases.town[0], zoom: 13.4 }, { wait: 0 });
		console.log("out      ok");
	} catch (e) {
		failed++;
		console.log("out      FAILED", e.message);
	} finally {
		await page.evaluate(() => {
			delete window.globe.tiles.pool.free;
		});
	}
	// 近くのタイルが 1 枚まだの間も（祖先を下に敷いても）、建物の足元は変わらない
	if (!only)
		try {
			const n = await page.evaluate(
				async (v) => {
					const px = () => last.getContext("2d").getImageData(0, 0, last.width, last.height).data,
						g = window.globe,
						wait = (ms) => new Promise((r) => setTimeout(r, ms));
					await window.shot(v, { labels: false });
					for (let i = 0; i < 200 && !g.picked.ground.some((t) => t.parent?.mesh); i++) {
						g.compose();
						await wait(50);
					}
					await window.shot(null, { labels: false });
					const a = px(),
						t = g.picked.ground.find((t) => t.parent?.mesh),
						mesh = t.mesh,
						pool = g.tiles.pool;
					pool.free = () => false;
					t.mesh = null;
					try {
						await window.shot(null, { labels: false, wait: 0 });
					} finally {
						t.mesh = mesh;
						delete pool.free;
					}
					if (!g.picked.backs.length) return -1;
					const b = px();
					let n = 0;
					for (let i = 0; i < a.length; i += 4)
						if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 24) n++;
					return n / (a.length / 4);
				},
				{ ...cases.city[0], pitch: 62 },
			);
			assert.ok(n >= 0, "a coarse tile was laid under");
			assert.ok(n < 0.01, `${(n * 100).toFixed(1)}% of the picture changed`);
			console.log("feet     ok");
		} catch (e) {
			failed++;
			console.log("feet     FAILED", e.message);
		}
	// 引いた地球で 1 枚まだの所：下敷きが出る。地球の向こう側（南極の氷）が透けて見えない
	if (!only || only.includes("melt"))
		try {
			const [there, n] = await page.evaluate(async () => {
				const g = window.globe,
					px = () => last.getContext("2d").getImageData(0, 0, last.width, last.height).data,
					v = { lon: 139.7, lat: 35.68, zoom: 3.6, pitch: 0, bearing: 0 };
				await window.shot(v, { labels: false });
				const a = px(),
					t = g.tiles.roots[9].children()[3],
					mesh = t.mesh,
					pool = g.tiles.pool;
				pool.free = () => false;
				t.mesh = null;
				try {
					await window.shot(null, { labels: false, wait: 0 });
				} finally {
					t.mesh = mesh;
					delete pool.free;
				}
				const b = px();
				let n = 0;
				for (let i = 0; i < a.length; i += 4)
					if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 90) n++;
				return [!!mesh && g.picked.backs.length > 0, n / (a.length / 4)];
			});
			assert.ok(there, "a tile was taken away");
			assert.ok(n < 0.004, `${(n * 100).toFixed(2)}% of the picture changed`);
			console.log("behind   ok");
		} catch (e) {
			failed++;
			console.log("behind   FAILED", e.message);
		}
	// 届いたばかりのタイルは、前の絵と溶けて替わる：途中のどの画素も、前の絵か後の絵（穴が空かない・別の物が見えない）
	if (!only || only.includes("melt"))
		try {
			const [melting, odd, left] = await page.evaluate(
				async (v) => {
					const g = window.globe,
						compose = g.compose.bind(g),
						at = (T) => {
							g.compose = () => compose(T);
						},
						px = () => last.getContext("2d").getImageData(0, 0, last.width, last.height).data;
					await window.shot({ ...v, zoom: v.zoom + 2.5 }, { labels: false });
					await window.shot(v, { labels: false });
					const after = px(),
						tiles = [...g.picked.ground],
						T = 1e7;
					const mid = async (f) => {
						for (const t of tiles) t.born = T - f * 250;
						at(T);
						const s = compose(T).scene;
						await window.shot(null, { labels: false, wait: 0 });
						return [s.ground.filter((x) => x.fade !== 1).length, px()];
					};
					try {
						const [, before] = await mid(0),
							[n, half] = await mid(0.5);
						let odd = 0;
						const far = (a, b, i) =>
							Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 40;
						for (let i = 0; i < half.length; i += 4) if (far(half, before, i) && far(half, after, i)) odd++;
						return [n, odd / (half.length / 4), (await mid(1))[0]];
					} finally {
						delete g.compose;
						for (const t of tiles) t.born = 0;
					}
				},
				{ lon: 139.7, lat: 35.68, zoom: 10.3, pitch: 0, bearing: 0 },
			);
			assert.ok(melting > 4, `${melting} tiles melt`);
			assert.ok(odd < 0.005, `${(odd * 100).toFixed(2)}% of the picture is neither the old nor the new one`);
			assert.equal(left, 0);
			console.log("melt     ok");
		} catch (e) {
			failed++;
			console.log("melt     FAILED", e.message);
		}
	// 雲のサーバー：引いた地球の雲も、実時間なら今の雲になり、出典が出る。時刻を動かせば、決まった絵に戻る。細かい 1 枚が読めなければ、寄った地図は衛星を直に読む
	if (!only || only.includes("today"))
		try {
			const asked = await cloudServer(page.context()),
				look = (time, zoom, clouds) =>
					page.evaluate(
						async ([time, zoom, clouds]) => {
							const g = window.globe;
							g.server = "https://clouds.test/";
							g.setLight(false);
							g.setClouds(clouds);
							g.setTime(time);
							g.jumpTo({ lon: 137, lat: 0, zoom, pitch: 0, bearing: 0 }, "earth");
							await window.shot(null, { labels: false });
							const p = g.project([133, 3]);
							return [
								Math.min(...window.pixel(Math.round(p[0]), Math.round(p[1])).slice(0, 3)),
								g.attribution.some((c) => /Meteosat/.test(c.text)),
								!!g.cloudTimes,
							];
						},
						[time, zoom, clouds],
					);
			const now = await look(null, 1.8, false),
				past = await look(Date.UTC(2026, 11, 28, 3), 1.8, false);
			assert.ok(now[0] > 200 && now[1], `today's clouds on the far globe: ${now}`);
			assert.ok(now[0] - past[0] > 30 && !past[1], `another time shows the fixed picture: ${past}`);
			assert.deepEqual(asked, ["half.png"]);
			const near = await look(null, 4.5, true);
			assert.ok(near[2] && asked.includes("live.png"), `close up the satellites stand in: ${near} ${asked}`);
			console.log("today    ok");
		} catch (e) {
			failed++;
			console.log("today    FAILED", e.message);
		} finally {
			await page.evaluate(() => {
				window.globe.server = null;
				window.globe.setClouds(false);
				window.globe.setLight(true);
				window.globe.setTime(Date.UTC(2026, 11, 28, 3));
			});
		}
	for (const [name, def] of Object.entries(cases)) {
		if (only && !only.includes(name)) continue;
		const [body, view, check, o = {}] = typeof def[0] === "string" ? def : ["earth", ...def];
		await page.evaluate(
			([v, b, light, hour, figures, clouds]) => {
				const g = window.globe;
				g.setLight(light);
				g.setFigures(figures);
				g.setClouds(clouds);
				g.setTime(Date.UTC(2026, 11, 28, hour));
				g.jumpTo(v, b);
			},
			[view, body, o.light ?? true, o.hour ?? 3, !!o.figures, !!o.clouds],
		);
		const t = Date.now(),
			url = await page.evaluate(() => window.shot(null));
		writeFileSync(new URL(name + ".png", out), Buffer.from(url.split(",")[1], "base64"));
		let r = "ok";
		try {
			await check?.();
		} catch (e) {
			r = "FAILED " + e.message;
			failed++;
		}
		console.log(name.padEnd(8), r, Date.now() - t, "ms", JSON.stringify(await page.evaluate(() => window.globe.stats)));
	}
	await page.evaluate(() => {
		window.globe.setLight(true);
		window.globe.setFigures(false);
		window.globe.setTime(Date.UTC(2026, 11, 28, 3));
	});
	// 地球の細かい絵：起動では読まず、落ち着いてから 3 枚とも替わり、街の灯が細かくなる。低スペックモードでは読まない
	if (!only || only.includes("fine"))
		try {
			const open = async (lite) => {
				const p = await browser.newPage({ viewport: { width: 960, height: 640 } }),
					asked = [];
				let free;
				const held = new Promise((ok) => (free = ok));
				// 細かい絵は、軽い絵で測り終えるまで届けない
				await p.route(/-4k\.webp/, async (r) => {
					asked.push(r.request().url());
					await held;
					await r.continue();
				});
				await p.goto(server.resolvedUrls.local[0] + "tests/gpu.html");
				await p.waitForFunction(() => window.ready);
				await p.evaluate(
					async ([d, lite]) => {
						await window.start(d, { lite });
						globe.setTime(Date.UTC(2026, 11, 28, 15));
						window.rested = new Promise((ok) => globe.on("idle", ok));
						await window.shot({ lon: 125, lat: 33, zoom: 2.4, pitch: 0, bearing: 0 }, { labels: false });
					},
					[2, lite],
				);
				return { p, asked, free };
			};
			/** 隣り合う点の明るさの差の合計＝細かさ */
			const detail = (p) =>
				p.evaluate(async () => {
					await window.shot(null, { labels: false });
					let sum = 0,
						last = 0;
					for (let y = 440; y < 840; y += 4)
						for (let x = 760; x < 1160; x++) {
							const v = window.pixel(x, y)[0];
							if (x > 760) sum += Math.abs(v - last);
							last = v;
						}
					return sum;
				});
			const { p, asked, free } = await open(false),
				rough = await detail(p);
			free();
			await p.evaluate(() => (globe.jumpTo({ lon: 125, lat: 33, zoom: 2.4 }), window.rested));
			await p.waitForFunction(() => globe.gpu.photos?.[0].width === 4096, null, { timeout: 60000 });
			const fine = await detail(p);
			writeFileSync(
				new URL("fine.png", out),
				Buffer.from((await p.evaluate(() => window.shot(null, { labels: false }))).split(",")[1], "base64"),
			);
			await p.close();
			const low = await open(true);
			await low.p.evaluate(() => (globe.jumpTo({ lon: 125, lat: 33, zoom: 2.4 }), window.rested));
			await low.p.waitForTimeout(500);
			await low.p.close();
			console.log("fine", { asked: asked.length, rough, fine, low: low.asked.length });
			assert.equal(asked.length, 3, "three finer pictures, once each");
			assert.equal(low.asked.length, 0, "low-spec mode keeps the light pictures");
			assert.ok(fine > rough * 1.05, `the lamps get finer: ${rough} -> ${fine}`);
		} catch (e) {
			failed++;
			console.log("fine FAILED", e.message);
		}
	// 重ねるデータ（作り物の区域・GeoPBF のタイル）：値で色が変わる・寄っても引いても同じ所に在る・地形に沿う・切れば地図だけ
	if (!only || only.includes("overlay"))
		try {
			const p = await browser.newPage({ viewport: { width: 960, height: 640 } });
			await p.goto(server.resolvedUrls.local[0] + "tests/gpu.html");
			await p.waitForFunction(() => window.ready);
			await p.evaluate(async (d) => {
				const { folder } = await import("/src/globe.ts");
				await window.start(d, {
					light: false,
					sources: {
						...folder("/demo/"),
						overlays: [
							{ url: "/tests/fixtures/zones", style: { by: "area", colors: { 1: "#f2c200", 2: "#e01b1b", 9: "#1450ff" } } },
						],
					},
				});
			}, dpr);
			const at = async (view, lon, lat) => {
				await p.evaluate((v) => window.shot({ pitch: 0, bearing: 0, ...v }, { labels: false }), view);
				return p.evaluate(
					([lon, lat, d]) => {
						const [x, y] = window.globe.project([lon, lat]);
						return window.pixel(Math.round(x * d), Math.round(y * d));
					},
					[lon, lat, dpr],
				);
			};
			const save = async (name) =>
				writeFileSync(
					new URL(name + ".png", out),
					Buffer.from((await p.evaluate(() => window.last.toDataURL())).split(",")[1], "base64"),
				);
			for (const zoom of [13, 15, 17.5]) {
				const r = await at({ lon: 139.767, lat: 35.705, zoom }, 139.767, 35.705);
				assert.ok(r[0] > r[1] + 80, `the red point at zoom ${zoom}: ${r}`);
			}
			for (const zoom of [15, 17.5]) {
				const c = await at({ lon: 139.7655, lat: 35.7, zoom }, 139.7655, 35.7);
				assert.ok(c[2] > c[0] + 40, `the blue line at zoom ${zoom}: ${c}`);
			}
			await at({ lon: 139.767, lat: 35.69, zoom: 14 }, 139.767, 35.69);
			await save("overlay");
			await at({ lon: FUJI[0], lat: FUJI[1] - 0.03, zoom: 12.4, pitch: 60 }, ...FUJI);
			await save("overlay-fuji");
			// 基底の面の境（経度 90 度・緯度 41.8 度）をまたぐ大きい面と、その穴
			const yellow = (c) => c[0] - c[2] > 60,
				seam = async (zoom) => {
					const l = [];
					for (const q of [
						[86, 42],
						[89.99, 37],
						[90.01, 38],
						[90.01, 46],
						[94, 42],
						[90.01, 42],
						[97.5, 42],
						[82.5, 42],
					])
						l.push(yellow(await at({ lon: q[0], lat: q[1], zoom }, ...q)));
					return l;
				};
			assert.deepEqual(await seam(5), [true, true, true, true, true, false, false, false], "from the summary");
			await at({ lon: 90, lat: 42, zoom: 4.6 }, 90, 42);
			await save("overlay-seam");
			assert.deepEqual(await seam(9), [true, true, true, true, true, false, false, false]);
			// 集計の無いフォルダ：引いても、粗い段のタイルをそのまま描く
			{
				const q = await browser.newPage({ viewport: { width: 960, height: 640 } });
				await q.route("**/zones/index.json*", async (r) => {
					const j = JSON.parse(readFileSync(new URL("./fixtures/zones/index.json", import.meta.url), "utf8"));
					delete j.overview;
					await r.fulfill({ json: j });
				});
				await q.goto(server.resolvedUrls.local[0] + "tests/gpu.html");
				await q.waitForFunction(() => window.ready);
				await q.evaluate(async (d) => {
					const { folder } = await import("/src/globe.ts");
					await window.start(d, {
						light: false,
						sources: {
							...folder("/demo/"),
							overlays: [{ url: "/tests/fixtures/zones", style: { by: "area", colors: { 1: "#f2c200" } } }],
						},
					});
				}, dpr);
				for (const zoom of [5, 9]) {
					const l = [];
					for (const c of [
						[86, 42],
						[89.99, 37],
						[90.01, 46],
						[94, 42],
						[90.01, 42],
						[97.5, 42],
					])
						l.push(
							yellow(
								await q.evaluate(
									async ([c, zoom, d]) => {
										await window.shot({ lon: c[0], lat: c[1], zoom, pitch: 0, bearing: 0 }, { labels: false });
										const [x, y] = window.globe.project(c);
										return window.pixel(Math.round(x * d), Math.round(y * d));
									},
									[c, zoom, dpr],
								),
							),
						);
					assert.deepEqual(l, [true, true, true, true, false, false], `without the summary, zoom ${zoom}`);
				}
				assert.deepEqual(await q.evaluate(() => window.errors), []);
				await q.close();
			}
			// 押した所の地物：形が見えている時だけ。消している間は選ばない
			const press = async (lon, lat, zoom) => {
				await at({ lon, lat, zoom }, lon, lat);
				return p.evaluate(
					async (q) => {
						let f = null;
						const off = globe.on("feature", (v) => (f = v));
						await globe.pick(...globe.project(q));
						off?.();
						return f && [f.from, f.props.name];
					},
					[lon, lat],
				);
			};
			assert.deepEqual(await press(139.767, 35.705, 15), ["試しの区域", "point"]);
			assert.deepEqual(await press(86, 42, 12), ["試しの区域", "big"]);
			assert.equal(await press(90.01, 42, 12), null, "the hole");
			assert.equal(await press(86, 42, 5), null, "the summary has no shapes");
			await p.evaluate(() => window.globe.setOverlays(false));
			assert.equal(await press(86, 42, 12), null, "picked while off");
			await p.evaluate(() => window.globe.setOverlays(true));
			const spot = [{ lon: 86, lat: 42, zoom: 9 }, 86, 42];
			await p.evaluate(() => window.globe.setOverlays(false));
			assert.ok(!yellow(await at(...spot)), "off");
			assert.ok(!yellow(await at({ lon: 86, lat: 40, zoom: 9 }, 86, 40)), "a tile made while it is off");
			await p.evaluate(() => window.globe.setOverlays(true));
			assert.ok(yellow(await at(...spot)), "on again");
			assert.ok(yellow(await at({ lon: 86, lat: 40, zoom: 9 }, 86, 40)), "the tile made while it was off gets the data");
			assert.deepEqual(await p.evaluate(() => [window.globe.overlayNames, window.errors]), [["試しの区域"], []]);
			await p.close();
			console.log("overlay  ok");
		} catch (e) {
			failed++;
			console.log("overlay  FAILED", e.message);
		}
	// 引いた時は衛星の絵：海は濃い青・陸は絵の色・海だけのタイルにも穴が空かない・寄れば地図
	if (!only || only.includes("satellite"))
		try {
			const p = await browser.newPage({ viewport: { width: 960, height: 640 } });
			await p.goto(server.resolvedUrls.local[0] + "tests/gpu.html");
			await p.waitForFunction(() => window.ready);
			await p.evaluate(async (d) => {
				const { folder } = await import("/src/globe.ts");
				await window.start(d, { sources: { ...folder("/demo/"), world: "/world/", satellite: "/demo/satellite/" } });
				window.globe.setTime(Date.UTC(2026, 11, 28, 14));
			}, dpr);
			const at = async (view, lon, lat) =>
				p.evaluate(
					async ([v, lon, lat, d]) => {
						await window.shot({ pitch: 0, bearing: 0, ...v }, { labels: false });
						const [x, y] = window.globe.project([lon, lat]);
						return window.pixel(Math.round(x * d), Math.round(y * d));
					},
					[view, lon, lat, dpr],
				);
			await p.evaluate(() => window.globe.setLight(false));
			const sea = await at({ lon: 145, lat: 33, zoom: 4.5 }, 155, 25),
				land = await at({ lon: 110, lat: 45, zoom: 4 }, 105, 48),
				map = (await p.evaluate(() => window.globe.setLight(true)), await at({ lon: 145, lat: 33, zoom: 7.4 }, 145, 33)),
				dark = await at({ lon: 110, lat: 45, zoom: 4 }, 105, 48),
				lamps = await at({ lon: 139.7, lat: 35.7, zoom: 4.5 }, 139.7, 35.75);
			assert.ok(sea[2] > sea[0] + 20 && sea[0] < 60, `the sea is deep blue: ${sea}`);
			assert.ok(land[1] > land[2] + 15 && land[0] < 150, `land shows the picture, by day while the sunlight is off: ${land}`);
			assert.ok(dark[0] + dark[1] + dark[2] < 0.45 * (land[0] + land[1] + land[2]), `the picture has its night: ${dark}`);
			assert.ok(lamps[0] > 150, `Tokyo is lit: ${lamps}`);
			assert.ok(map[0] < 120, `the map has its night: ${map}`);
			// 切ると地図の色・切ったまま読んだタイルも、入れると絵に替わる
			await p.evaluate(() => {
				window.globe.setLight(false);
				window.globe.setSatellite(false);
			});
			const off = [await at({ lon: 110, lat: 45, zoom: 4 }, 105, 48), await at({ lon: 20, lat: 48, zoom: 4 }, 22, 50)];
			await p.evaluate(() => window.globe.setSatellite(true));
			const on = [await at({ lon: 110, lat: 45, zoom: 4 }, 105, 48), await at({ lon: 20, lat: 48, zoom: 4 }, 22, 50)];
			assert.ok(Math.min(...off[0], ...off[1]) > 190, `the map colours without the pictures: ${off}`);
			assert.deepEqual(on[0], land);
			assert.ok(on[1][2] < 170, `tiles read while it was off get their picture: ${on[1]}`);
			assert.deepEqual(await p.evaluate(() => window.errors), []);
			await p.close();
			// 衛星の絵を読み損ねたタイルも、海の色は隣と同じ。後で読み直して、陸の絵も揃う
			const q = await browser.newPage({ viewport: { width: 960, height: 640 } });
			let down = true;
			await q.route("**/demo/satellite/**", (r) => (down && !/index/.test(r.request().url()) ? r.abort() : r.continue()));
			await q.goto(server.resolvedUrls.local[0] + "tests/gpu.html");
			await q.waitForFunction(() => window.ready);
			await q.evaluate(async (d) => {
				const { folder } = await import("/src/globe.ts");
				await window.start(d, { sources: { ...folder("/demo/"), world: "/world/", satellite: "/demo/satellite/" } });
				window.globe.setTime(Date.UTC(2026, 11, 28, 14));
			}, dpr);
			const see = () =>
				q.evaluate(async (d) => {
					await window.shot({ lon: 146, lat: 35, zoom: 6, pitch: 0, bearing: 0 }, { labels: false });
					return [
						[146, 33],
						[138.4, 36.2],
					].map((p) => {
						const [x, y] = window.globe.project(p);
						return window.pixel(Math.round(x * d), Math.round(y * d));
					});
				}, dpr);
			const lost = await see();
			writeFileSync(
				new URL("satellite-lost.png", out),
				Buffer.from((await q.evaluate(() => window.last.toDataURL())).split(",")[1], "base64"),
			);
			down = false;
			await q.waitForTimeout(4500);
			const back = await see();
			assert.ok(
				Math.max(...[0, 1, 2].map((i) => Math.abs(lost[0][i] - back[0][i]))) <= 2,
				`the sea does not change: ${lost[0]} / ${back[0]}`,
			);
			assert.notDeepEqual(lost[1], back[1], "the land picture arrives later");
			// 読めなかった所は、粗い段の同じ所で埋まる：段 1 の 4 色の絵から、右下の子の色だけが広がる
			const part = await q.evaluate(async () => {
				const { Data } = await import("/src/data.ts"),
					cv = new OffscreenCanvas(256, 256),
					g = cv.getContext("2d");
				["#ff0000", "#00ff00", "#0000ff", "#ffffff"].forEach((c, i) => {
					g.fillStyle = c;
					g.fillRect((i % 2) * 128, (i >> 1) * 128, 128, 128);
				});
				const png = new Uint8Array(await (await cv.convertToBlob()).arrayBuffer()),
					bundle = {
						maxOrder: 5,
						catalog: { width: 256 },
						tile: async (o) => {
							if (o > 1) throw new Error("down");
							return png;
						},
					};
				const got = await Data.prototype.photo.call({ satellite: { bundle, tiles: { get: (_, f) => f() } } }, 2, 3, 512),
					at = (x, y) => [...got.image.getContext("2d").getImageData(x, y, 1, 1).data];
				return [got.lost, at(100, 100), at(400, 400)];
			});
			assert.deepEqual(part, [true, [255, 255, 255, 255], [255, 255, 255, 255]]);
			await q.close();
			console.log("satellite ok");
		} catch (e) {
			failed++;
			console.log("satellite FAILED", e.message);
		}
	// 画面 → 地点 → 画面
	await page.evaluate(([lon, lat]) => {
		window.globe.setLight(true);
		window.globe.jumpTo({ lon, lat, zoom: 14, pitch: 0, bearing: 0 }, "earth");
	}, CITY); // どの場面で終わっていても、ここからは地球で
	const back = await page.evaluate((v) => {
		window.globe.jumpTo(v);
		const p = window.globe.unproject(300, 400),
			s = window.globe.project([p[0], p[1]], p[2]);
		return Math.hypot(s[0] - 300, s[1] - 400);
	}, cases.fuji[0]);
	if (!(back < 0.5)) {
		failed++;
		console.log("unproject → project is off by", back, "px");
	}
	// 操作：引く・ホイール・右ドラッグ・キー・飛ぶ・止まれば仕上げの絵へ戻る
	const view = () => page.evaluate(() => window.globe.view),
		rest = () =>
			page.evaluate(
				() =>
					new Promise((r) => {
						const off = window.globe.on("idle", (v) => {
							off();
							r(v);
						});
						window.globe.jumpTo({});
					}),
			);
	const step = async (what, fn) => {
		try {
			await fn();
			console.log(what.padEnd(8), "ok");
		} catch (e) {
			failed++;
			console.log(what.padEnd(8), "FAILED", e.message);
		}
	};
	await page.evaluate((v) => window.globe.jumpTo(v, "earth"), cases.town[0]);
	await rest();
	await step("away", async () => {
		// 読んでいる途中で写真だけの所まで引いても、止まった事になる
		const was = await page.evaluate(() => window.globe.view);
		assert.ok(
			await page.evaluate(async () => {
				const g = window.globe;
				g.jumpTo({ lon: 20, lat: 47, zoom: 5, pitch: 0, bearing: 0 });
				await new Promise((r) => setTimeout(r, 60));
				const idle = new Promise((r) => {
					const off = g.on("idle", () => {
						off();
						r(true);
					});
				});
				g.jumpTo({ zoom: 0.8 });
				return Promise.race([idle, new Promise((r) => setTimeout(() => r(false), 6000))]);
			}),
			"came to rest",
		);
		await page.evaluate((v) => shot(v), was);
	});
	await step("drag", async () => {
		const under = await page.evaluate(() => window.globe.unproject(500, 300));
		await page.mouse.move(500, 300);
		await page.mouse.down();
		await page.mouse.move(560, 360, { steps: 6 });
		await page.waitForTimeout(150);
		await page.mouse.up();
		const p = await page.evaluate((u) => window.globe.project([u[0], u[1]], u[2]), under);
		assert.ok(Math.hypot(p[0] - 560, p[1] - 360) < 3, `the ground went to ${p}`);
	});
	await step("wheel", async () => {
		const z = (await view()).zoom,
			under = await page.evaluate(() => window.globe.unproject(700, 200));
		await page.mouse.move(700, 200);
		await page.mouse.wheel(0, -500);
		await page.waitForTimeout(1500);
		assert.ok(Math.abs((await view()).zoom - z - 1) < 0.05, "zoomed in by one");
		const p = await page.evaluate((u) => window.globe.project([u[0], u[1]], u[2]), under);
		assert.ok(Math.hypot(p[0] - 700, p[1] - 200) < 4, `the ground went to ${p}`);
	});
	await step("tilt", async () => {
		await page.mouse.move(500, 400);
		await page.mouse.down({ button: "right" });
		await page.mouse.move(550, 500, { steps: 5 });
		await page.mouse.up({ button: "right" });
		const v = await view();
		assert.ok(v.pitch > 25 && Math.abs(v.bearing) > 15, JSON.stringify(v));
	});
	await step("keys", async () => {
		await page.focus("#globe");
		const a = await view();
		await page.keyboard.press("ArrowUp");
		const b = await view();
		assert.ok(Math.hypot(a.lon - b.lon, a.lat - b.lat) > 1e-5);
		await page.keyboard.press("Control+ArrowUp");
		await page.waitForTimeout(700);
		const c = await view();
		assert.ok(Math.abs(c.pitch - b.pitch - 4) < 0.01, `tilted by ${c.pitch - b.pitch}`);
		await page.keyboard.press("n");
		await page.waitForTimeout(1300);
		const d = await view();
		assert.ok(d.pitch === 0 && d.bearing === 0, JSON.stringify(d));
	});
	await step("turn", async () => {
		// Ctrl＋ホイール（Mac は ⌘）：カーソルの下の地面を軸に回る
		const a = await view(),
			under = await page.evaluate(() => window.globe.unproject(700, 200));
		await page.mouse.move(700, 200);
		const mac = await page.evaluate(() => /Mac/.test(navigator.platform)),
			key = mac ? "Meta" : "Control";
		await page.keyboard.down(key);
		await page.mouse.wheel(0, 100);
		await page.waitForTimeout(300);
		await page.keyboard.up(key);
		const b = await view(),
			p = await page.evaluate((u) => window.globe.project([u[0], u[1]], u[2]), under);
		assert.ok(Math.abs(b.bearing - a.bearing - 57.3) < 1 && Math.abs(b.zoom - a.zoom) < 1e-9, JSON.stringify(b));
		assert.ok(Math.hypot(p[0] - 700, p[1] - 200) < 4, `the ground went to ${p}`);
	});
	await step("box", async () => {
		// Shift＋ドラッグ：囲んだ所へ寄る
		const a = await view(),
			mid = await page.evaluate(() => window.globe.unproject(360, 260));
		await page.keyboard.down("Shift");
		await page.mouse.move(240, 180);
		await page.mouse.down();
		await page.mouse.move(480, 340, { steps: 4 });
		assert.equal(await page.evaluate(() => document.querySelectorAll("#globe > div").length), 1, "the box is drawn");
		await page.mouse.up();
		await page.keyboard.up("Shift");
		await page.waitForTimeout(2500);
		const b = await view(),
			p = await page.evaluate((u) => window.globe.project([u[0], u[1]], u[2]), mid);
		assert.ok(Math.abs(b.zoom - a.zoom - 2) < 0.01, `zoomed by ${b.zoom - a.zoom}`);
		assert.ok(Math.hypot(p[0] - 480, p[1] - 320) < 6, `the middle went to ${p}`);
		assert.equal(await page.evaluate(() => document.querySelectorAll("#globe > div").length), 0, "the box is gone");
	});
	await step("fingers", async () => {
		// 2 本の指：ひらく＝寄る・そろえて下へ＝倒す（混ざらない）
		const cdp = await page.context().newCDPSession(page),
			touch = (type, ...p) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: p.map(([x, y], id) => ({ x, y, id })) });
		const two = async (a, b, n = 12) => {
			await touch("touchStart", a(0), b(0));
			for (let i = 1; i <= n; i++) await touch("touchMove", a(i / n), b(i / n));
			await touch("touchEnd");
			await page.waitForTimeout(100);
		};
		await page.evaluate((v) => window.globe.jumpTo(v), cases.town[0]);
		const a = await view();
		await two(
			(t) => [430 - 100 * t, 320],
			(t) => [530 + 100 * t, 320],
		);
		const b = await view();
		assert.ok(b.zoom - a.zoom > 0.9 && b.zoom - a.zoom < 1.6 && b.pitch === 0, `spread: ${JSON.stringify(b)}`);
		await two(
			(t) => [430, 250 + 120 * t],
			(t) => [530, 250 + 120 * t],
		);
		const c = await view();
		assert.ok(c.pitch > 20 && c.pitch < 35 && Math.abs(c.zoom - b.zoom) < 1e-9, `tilt: ${JSON.stringify(c)}`);
	});
	await step("glide", async () => {
		// 動かしながら離すと、少し滑って止まる
		await page.evaluate((v) => window.globe.jumpTo(v), cases.town[0]);
		await page.mouse.move(300, 320);
		await page.mouse.down();
		for (let i = 1; i <= 8; i++) {
			await page.mouse.move(300 + i * 15, 320);
			await page.waitForTimeout(12);
		}
		await page.mouse.up();
		const a = await view();
		await page.waitForTimeout(900);
		const b = await view();
		await page.waitForTimeout(200);
		assert.ok(a.lon - b.lon > 1e-5, `went on by ${a.lon - b.lon}`);
		assert.deepEqual(await view(), b);
	});
	await step("fly", async () => {
		const v = await page.evaluate(
			async (to) => {
				await window.globe.flyTo(to);
				return window.globe.view;
			},
			{ lon: FUJI[0], lat: FUJI[1], zoom: 11, pitch: 60, bearing: 0 },
		);
		assert.ok(Math.abs(v.lon - FUJI[0]) < 1e-9 && Math.abs(v.zoom - 11) < 1e-9, JSON.stringify(v));
		await rest();
		const size = await page.evaluate(() => document.querySelector("canvas").width);
		assert.equal(size, 960 * dpr, "full size again at rest");
	});
	await step("voyage", async () => {
		const r = await page.evaluate(async () => {
			const g = window.globe,
				gaps = [];
			g.jumpTo({ lon: 137, lat: 35, zoom: 3, pitch: 0, bearing: 0 }, "earth");
			const go = g.goTo("moon");
			let there = false;
			void go.then(() => {
				there = true;
			});
			while (!there) {
				gaps.push(g.body);
				await new Promise((r) => setTimeout(r, 60));
			}
			const v = g.view,
				moon = g.body;
			await g.goTo("earth");
			return { moon, v, seen: [...new Set(gaps)], back: g.body, zoom: g.view.zoom };
		});
		assert.equal(r.moon, "moon");
		assert.equal(r.back, "earth");
		assert.ok(r.v.zoom > 0 && Number.isFinite(r.v.lon), JSON.stringify(r));
	});
	await step("pick", async () => {
		// 建物を押す：色が変わり、札が出る。何も無い所を押すと消える
		await page.evaluate(async () => {
			const [{ buildPick }, words] = await Promise.all([import("/app/pick.ts"), fetch("/sky/ui.json").then((r) => r.json())]);
			if (!document.querySelector("#picked")) {
				const l = document.createElement("link");
				l.rel = "stylesheet";
				l.href = "/app/style.css";
				document.head.append(l);
				document.body.insertAdjacentHTML("beforeend", `<div id="picked" hidden></div>`);
			}
			buildPick(document.getElementById("picked"), window.globe, words.ja, "ja", false);
		});
		const D = dpr,
			blue = async (x, y) => {
				await page.evaluate(() => window.shot(null, { labels: false }));
				const c = await page.evaluate(([x, y]) => window.pixel(x, y), [Math.round(x * D), Math.round(y * D)]);
				return c[2] - c[0] > 60;
			};
		for (const pitch of [0, 55]) {
			await page.evaluate(
				(v) => {
					window.globe.setLight(false);
					return window.shot(v);
				},
				{ lon: clon, lat: clat, zoom: 17.6, pitch, bearing: 20 },
			);
			let hit = null;
			for (let y = 200; y < 460 && !hit; y += 23)
				for (let x = 300; x < 700 && !hit; x += 37) {
					const b = await page.evaluate(([x, y]) => window.globe.pick(x, y), [x, y]);
					if (b) hit = { x, y, h: b.height, layer: b.layer, source: b.props.source };
				}
			assert.ok(hit, `a building is found at pitch ${pitch}`);
			await page.evaluate(() => window.globe.unpick());
			assert.ok(!(await blue(hit.x, hit.y)));
			assert.ok(await page.locator("#picked").isHidden());
			await page.mouse.click(hit.x, hit.y);
			await page.locator("#picked").waitFor();
			assert.match(await page.locator("#picked b").textContent(), new RegExp(`^建物 .*${Math.round(hit.h)} m`));
			assert.ok(await blue(hit.x, hit.y), `the picked building turns blue at pitch ${pitch}`);
			writeFileSync(
				new URL(`pick${pitch}.png`, out),
				Buffer.from((await page.evaluate(() => window.last.toDataURL())).split(",")[1], "base64"),
			);
			await page.screenshot({ path: new URL("pick-card.png", out).pathname });
			await page.keyboard.press("Escape");
			assert.ok(await page.locator("#picked").isHidden());
			assert.ok(!(await blue(hit.x, hit.y)));
		}
		await page.evaluate(() => window.globe.setLight(true));
	});
	await step("search", async () => {
		// 欄を開き、候補を選んで飛ぶ（索引と地理院は手元の答え）
		const fixture = (n) => readFileSync(new URL(`../../packages/globe/tests/fixtures/worldsearch/${n}.json`, import.meta.url)),
			cors = { "access-control-allow-origin": "*" };
		await page.route("**/globe/search/*.json", (r) =>
			r.fulfill({ body: fixture(/(\w+)\.json/.exec(r.request().url())[1]), headers: cors }),
		);
		await page.route("**/AddressSearch?*", (r) =>
			r.fulfill({
				json: /%E5%AF%8C%E5%A3%AB/.test(r.request().url())
					? [{ properties: { title: "静岡県富士市", addressCode: "22210" }, geometry: { coordinates: [138.676, 35.161] } }]
					: [],
				headers: cors,
			}),
		);
		await page.evaluate(async () => {
			const [{ buildSearch }, { Finder }, { Recent }, words] = await Promise.all([
				import("/app/search.ts"),
				import("/app/find.ts"),
				import("/app/recent.ts"),
				fetch("/sky/ui.json").then((r) => r.json()),
			]);
			document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/app/style.css" }));
			document.body.insertAdjacentHTML(
				"beforeend",
				`<div id="search" hidden></div><div id="tools"><button id="find"></button></div>`,
			);
			const $ = (i) => document.getElementById(i);
			buildSearch($("find"), $("search"), window.globe, new Finder("ja", { moon: "月" }), new Recent(), words.ja, () => {});
			window.globe.jumpTo({ lon: 137, lat: 35, zoom: 4, pitch: 0, bearing: 0 }, "earth");
		});
		const titles = () => page.$$eval("#hits [role=option]", (l) => l.map((e) => e.firstChild.textContent)),
			hits = page.locator("#hits [role=option]").first(),
			box = page.locator("#search input");
		await page.keyboard.press("/");
		await box.fill("富士");
		await hits.waitFor();
		assert.deepEqual(await titles(), ["静岡県富士市", "富士山"]);
		await page.screenshot({ path: new URL("search.png", out).pathname });
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("Enter");
		await page.waitForTimeout(7000);
		const f = await view();
		assert.ok(Math.hypot(f.lon - 138.73, f.lat - 35.36) < 0.05 && f.pitch === 55 && f.zoom === 11, JSON.stringify(f));
		assert.ok(await page.locator("#search").isHidden());
		await page.click("#find");
		await box.fill("zzzz");
		await page.locator("#hits .say", { hasText: "見つかりませんでした" }).waitFor();
		assert.deepEqual(await titles(), []);
		await box.fill("<img src=x>");
		await page.waitForTimeout(500);
		assert.equal(await page.locator("#hits img").count(), 0);
		await page.keyboard.press("Escape");
		assert.ok(await page.locator("#search").isHidden());
		await page.keyboard.press("/");
		await box.fill("月");
		await page.keyboard.press("Enter");
		await page.waitForFunction(() => window.globe.body === "moon", null, { timeout: 15000 });
	});
	const errors = await page.evaluate(() => window.errors);
	if (errors.length) {
		failed++;
		console.log("errors:", errors.slice(0, 5));
	}
} finally {
	await browser.close();
	await server.close();
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
