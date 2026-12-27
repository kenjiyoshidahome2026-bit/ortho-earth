// 外の道具との受け渡しの検定：渡す → 上書きに気づく → 書きかけは待つ → 印を付けると静まる → 切る。Blender の代わりに、引数を書き残すだけの物を開く
import assert from "node:assert/strict"; import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const { openOutside, findBlender } = await import("../node/outside.mjs"), root = fs.mkdtempSync(path.join(os.tmpdir(), "outside-")), glb = n => { const b = Buffer.alloc(20 + n, n); b.writeUInt32LE(0x46546c67, 0); b.writeUInt32LE(2, 4); b.writeUInt32LE(b.length, 8); return b; };
try {
	const O = openOutside(path.join(root, "o")), a = O.create({ glb: glb(8), around: glb(4), info: { npix: 7, main: "b|1" } }), saved = () => { O.list(); return O.list()[0]?.saved; };
	assert.equal(saved(), null, "渡した直後は、保存なし"); assert.deepEqual(O.list()[0].info, { npix: 7, main: "b|1" }); assert.equal(O.list(i => i.npix === 8).length, 0);
	fs.writeFileSync(a.file, glb(12).subarray(0, 25)); assert.equal(saved(), null, "書きかけは読まない");
	fs.writeFileSync(a.file, glb(12)); assert.equal(O.list()[0].saved, null, "一度目は、大きさが落ち着くのを待つ"); const s = O.list()[0].saved; assert.match(s, /^[0-9a-f]{16}$/); assert.deepEqual(Buffer.from(O.bytes(a.id)), glb(12));
	O.seen(a.id, s); assert.equal(saved(), null, "取り込んだら静まる"); fs.writeFileSync(a.file, glb(16)); assert.ok(saved(), "次の保存にも気づく"); assert.ok(openOutside(path.join(root, "o")).list().length === 1, "サーバーを開き直しても残る");
	const log = path.join(root, "log"), app = path.join(root, "Blender.app"), exe = path.join(app, "Contents/MacOS/Blender"); fs.mkdirSync(path.dirname(exe), { recursive: true }); fs.writeFileSync(exe, `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}.tmp'; mv '${log}.tmp' '${log}'\n`, { mode: 0o755 });
	assert.equal(findBlender(app), exe); assert.equal(findBlender(exe), exe); assert.equal(findBlender(path.join(root, "none")), null);
	await O.launch(a.id, exe); for (let i = 0; i < 100 && !fs.existsSync(log); i++) await new Promise(r => setTimeout(r, 50));
	const args = fs.readFileSync(log, "utf8").trim().split("\n"); assert.equal(args[0], "--python"); assert.ok(fs.existsSync(args[1])); assert.deepEqual(args.slice(2), ["--", a.file, path.join(path.dirname(a.file), "around.glb")]);
	await assert.rejects(O.launch(a.id, path.join(root, "none")), /開けません/);
	O.close(a.id); assert.equal(O.list().length, 0); assert.ok(fs.existsSync(a.file), "切っても、ファイルは残す"); for (const bad of ["../o", "x", "00000000-0000-0000-0000-000000000000"]) assert.throws(() => O.bytes(bad), /受け渡し/);
} finally { fs.rmSync(root, { recursive: true, force: true }); }
console.log("✓ bldgedit：外の道具との受け渡し");
