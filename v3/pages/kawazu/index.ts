// 河津七滝ループ橋（v2 の /kawazu/）：点群から作った円盤（EqualTiles の kind "surfels"）と、点群を測って組んだ模型を切り替えて見る。樹木の入り切り・一周。
// 円盤の束は v2 と同じ Hugging Face の置き場（?data=<フォルダー> で差し替え）、模型は apps/kawazu の物。
import put from "../../../apps/kawazu/public/bridge.json";
import bridge from "../../../apps/kawazu/public/bridge.glb?url";
import { openTree, Relay } from "../../drop/open-tree.ts";
import { fromModel } from "../../drop/solid.ts";
import { make } from "../../part/index.ts";
import type { Cut, Solid, View } from "../../src/globe.ts";
import { ecef } from "../../src/math.ts";
import { buildPanel, startPage } from "../page.ts";
import type { Page } from "../page.ts";
import "../rich.css";

const DATA = "https://huggingface.co/datasets/KenjiYoshida/equaltiles-surfels-kawazu/resolve/main/",
	/** 橋の真ん中と、上の路面の標高 */ BRIDGE = { lon: 138.93883, lat: 34.79174, h: 190 },
	RAD = Math.PI / 180;
/** 橋が画面の真ん中に来る視点。視点の真ん中は地面の点なので、傾けた分だけ先へ送る */
const viewAt = (bearing: number, pitch = 60, zoom = 17.75): View => {
	const d = BRIDGE.h * Math.tan(pitch * RAD),
		b = bearing * RAD;
	return {
		lon: BRIDGE.lon + (d * Math.sin(b)) / (111320 * Math.cos(BRIDGE.lat * RAD)),
		lat: BRIDGE.lat + (d * Math.cos(b)) / 111320,
		zoom,
		pitch,
		bearing,
	};
};
const HOME = viewAt(130);

async function kawazu({ globe, t }: Page): Promise<void> {
	globe.setLight(false);
	const relay = new Relay(),
		state = make("p", { role: "status", textContent: t("Loading…") }),
		button = (label: string, run: () => void, on?: boolean): HTMLButtonElement => {
			const b = make("button", { type: "button", textContent: t(label), onclick: run });
			if (on !== undefined) b.ariaPressed = String(on);
			return b;
		},
		link = (textContent: string, href: string): HTMLElement => make("a", { textContent, href, target: "_blank", rel: "noopener" });
	globe.setSwarm(relay);

	// 点群
	const data = new URL(new URLSearchParams(location.search).get("data") ?? DATA, location.href).href;
	let trees = true;
	const points = async (): Promise<void> => {
		const want = trees;
		try {
			const set = await openTree(globe, { tree: data, kind: "surfels", lift: 0, trees: want });
			if (want !== trees) return set.destroy();
			relay.use(set);
			globe.redraw();
			if (!solid) state.textContent = t("Made from a point cloud. It gets finer as you move closer.");
		} catch (e) {
			console.warn(e);
			state.textContent = t("Could not read the point cloud.");
		}
	};

	// 模型：点群を隠し、模型の持つ地面の所だけ、地図を抜く
	const hole: Cut = { polygon: put.cut as [number, number][], keep: "outside", models: false };
	let solid: Solid | null = null,
		wanted = false,
		read: ReturnType<typeof fromModel> | null = null;
	const model = async (on: boolean): Promise<void> => {
		wanted = on;
		byModel.ariaPressed = String(on);
		byPoints.ariaPressed = String(!on);
		tree.disabled = on;
		if (!on) {
			solid?.remove();
			solid = null;
			globe.setCut(null);
			relay.on = true;
			globe.redraw();
			state.textContent = t("Made from a point cloud. It gets finer as you move closer.");
			return;
		}
		try {
			read ??= fetch(bridge).then(async (r) => {
				if (!r.ok) throw new Error(`HTTP ${r.status}`);
				return fromModel(new Uint8Array(await r.arrayBuffer()), "bridge", put.anchor as [number, number], true);
			});
			const m = await read;
			if (!wanted || solid) return;
			solid = globe.addSolid(m.model, { center: ecef(put.anchor[0], put.anchor[1], put.base + m.height), turn: m.turn });
			relay.on = false;
			globe.setCut(hole);
			state.textContent = t("A 3D model built by measuring the point cloud (median error 1.9 cm).");
		} catch (e) {
			console.warn(e);
			read = null;
			if (!wanted) return;
			await model(false);
			state.textContent = t("Could not load the 3D model.");
		}
	};

	// 一周
	let frame = 0;
	const stop = (): void => {
		cancelAnimationFrame(frame);
		frame = 0;
		orbit.ariaPressed = "false";
	};
	const spin = (): void => {
		if (frame) return stop();
		const from = globe.view.bearing,
			start = performance.now();
		orbit.ariaPressed = "true";
		const step = (now: number): void => {
			const turn = Math.max(0, now - start) / 40000;
			globe.jumpTo(viewAt((from + 360 * Math.min(1, turn)) % 360, 45, 17.3));
			if (turn >= 1) return stop();
			frame = requestAnimationFrame(step);
		};
		frame = requestAnimationFrame(step);
	};
	for (const e of ["pointerdown", "wheel"] as const)
		globe.element.addEventListener(e, () => frame && stop(), { capture: true, passive: true });

	const byPoints = button("Points", () => wanted && void model(false), true),
		byModel = button("3D model", () => wanted || void model(true), false),
		tree = button(
			"Trees",
			() => {
				trees = !trees;
				tree.ariaPressed = String(trees);
				void points();
			},
			true,
		),
		orbit = button("Orbit", spin, false);
	buildPanel(
		t("Kawazu-Nanadaru Loop Bridge"),
		t,
		state,
		make("div", { className: "row" }, byPoints, byModel),
		make(
			"div",
			{ className: "row" },
			tree,
			orbit,
			button("Back to the bridge", () => {
				stop();
				void globe.flyTo(HOME);
			}),
		),
		make(
			"p",
			{},
			t("Point cloud: Shizuoka Prefecture,"),
			" ",
			link("VIRTUAL SHIZUOKA", "https://www.geospatial.jp/ckan/dataset/shizuoka-2021-pointcloud"),
			" (",
			link("CC BY 4.0", "https://creativecommons.org/licenses/by/4.0/"),
			")",
			t(", processed."),
			" ",
			t("Discs:"),
			" ",
			link("Dorayaki", "https://github.com/dwg7/dorayaki"),
		),
	).classList.add("rich", "kawazu");
	await points();
	Object.assign(window, { kawazuReady: true, relay });
}
void startPage("kawazu.json", { card: false, planets: false, photo: false, view: HOME }, kawazu);
