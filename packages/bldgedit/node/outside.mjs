// 外の道具（Blender など）と、1 棟の GLB を受け渡す。依存なし。
//   1 回の受け渡し＝1 つのフォルダ：<根>/<id>/{building.glb, around.glb, session.json}
//   building.glb が受け渡しの口：Studio が書き、外の道具が同じ名前に上書きすると、中身の印（sha）が変わる＝「保存された」
//   Blender は open_in_blender.py を渡して開く（足し物の登録は要らない）。ほかの道具は building.glb を開いて、同じ所へ書き出せばよい
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "open_in_blender.py"), ID = /^[0-9a-f-]{36}$/;
const shaOf = b => createHash("sha256").update(b).digest("hex").slice(0, 16);
const isExe = f => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; } };

/** Blender の本体を探す：指定 → PATH → いつもの置き場。無ければ null */
export function findBlender(given = null) {
	if (given) { const f = given.replace(/^~(?=\/)/, process.env.HOME ?? "~"), app = path.join(f, "Contents/MacOS/Blender"); return isExe(app) ? app : isExe(f) ? f : null; }
	const usual = ["/Applications", path.join(process.env.HOME ?? "/", "Applications")].map(d => path.join(d, "Blender.app/Contents/MacOS/Blender"));
	return [...(process.env.PATH ?? "").split(path.delimiter).filter(Boolean).map(d => path.join(d, "blender")), ...usual].find(isExe) ?? null;
}

/** 受け渡しの置き場。glb は Uint8Array、info は頁が後で使う覚え書き（中身は見ない） */
export function openOutside(root) {
	fs.mkdirSync(root, { recursive: true });
	const dir = id => { if (!ID.test(id)) throw Object.assign(new Error("受け渡しの番号が違う"), { status: 400 }); const d = path.join(root, id); if (!fs.existsSync(path.join(d, "session.json"))) throw Object.assign(new Error("その受け渡しは無い"), { status: 404 }); return d; };
	const read = d => JSON.parse(fs.readFileSync(path.join(d, "session.json"), "utf8")), keep = (d, s) => { const f = path.join(d, "session.json"); fs.writeFileSync(f + ".tmp", JSON.stringify(s)); fs.renameSync(f + ".tmp", f); };
	const file = d => path.join(d, "building.glb"), memo = new Map();
	/** いまの中身の印。書いている途中の物は、次に見た時まで待つ（大きさと時刻が続けて同じ・GLB の長さが合う） */
	const now = d => {
		const f = file(d); let st; try { st = fs.statSync(f); } catch { return null; } const key = `${st.size}:${st.mtimeMs}`, m = memo.get(d); if (m?.key === key && m.sha) return m.sha; if (m?.key !== key) { memo.set(d, { key, sha: null }); return null; }
		const b = fs.readFileSync(f); if (b.length < 20 || b.readUInt32LE(0) !== 0x46546c67 || b.readUInt32LE(8) !== b.length) return null; const sha = shaOf(b); memo.set(d, { key, sha }); return sha;
	};
	return {
		create({ glb, around = null, info }) {
			const id = randomUUID(), d = path.join(root, id); fs.mkdirSync(d); fs.writeFileSync(file(d), glb); if (around?.length) fs.writeFileSync(path.join(d, "around.glb"), around);
			keep(d, { id, info, seen: shaOf(glb), open: true, at: new Date().toISOString() }); return { id, file: file(d) };
		},
		/** 開いている受け渡し。saved＝まだ取り込んでいない保存の印（無ければ null） */
		list(match = () => true) {
			return fs.readdirSync(root).filter(n => ID.test(n) && fs.existsSync(path.join(root, n, "session.json"))).map(n => path.join(root, n)).map(d => [d, read(d)]).filter(([, s]) => s.open && match(s.info)).sort((a, b) => (a[1].at < b[1].at ? -1 : 1)).map(([d, s]) => { const sha = now(d); return { id: s.id, info: s.info, file: file(d), saved: sha && sha !== s.seen ? sha : null }; });
		},
		bytes: id => new Uint8Array(fs.readFileSync(file(dir(id)))),
		/** 取り込み済みの印を付ける */
		seen(id, sha) { const d = dir(id); keep(d, { ...read(d), seen: String(sha) }); },
		/** つなぎを切る。ファイルは消さない */
		close(id) { const d = dir(id); keep(d, { ...read(d), open: false }); },
		/** Blender で開く。Blender が閉じられても、このサーバーが止まっても、互いに巻き込まない */
		launch(id, blender) {
			const d = dir(id), args = ["--python", SCRIPT, "--", file(d), ...(fs.existsSync(path.join(d, "around.glb")) ? [path.join(d, "around.glb")] : [])];
			return new Promise((ok, no) => { const p = spawn(blender, args, { detached: true, stdio: "ignore" }); p.once("error", e => no(new Error(`Blender を開けませんでした：${e.message}`))); p.once("spawn", () => { p.unref(); ok(); }); });
		},
	};
}
