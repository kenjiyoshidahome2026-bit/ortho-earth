// ファイルか FIFO を塊で読む（2026-12-07）。
// 全球の Overture の建物を FIFO（--mixed=<fifo>）で流した時、fs.createReadStream の読み（libuv のスレッドプール）が返らなくなり、
// CPU 0 のまま 1 時間 40 分止まった（Mac・Node 24・原因は未解明）。その場で同期読みに差し替えたら最後まで読めた。
// → FIFO は fs.readSync で読む（データが来るまで本体のスレッドが待つ＝働き手の返事はその間たまるだけ）。
// 普通のファイルも同期で読む：同じ焼きで、読み終えた後の詰める段（働き手が仮の束を createReadStream＋readline で読む）も同じプールで止まった＝FIFO だけの話ではない。
// "-" は標準入力（管＝プールを通らない）＝`overture-buildings.py --out=- | bake-healpix-osm.mjs --mixed=-`。
import fs from "node:fs";
import { StringDecoder } from "node:string_decoder";

const tick = () => new Promise(r => setImmediate(r));

export async function* readChunks(file, size = 1 << 20) {
	if (file === "-") { yield* process.stdin; return; }
	const fifo = fs.statSync(file).isFIFO(), fd = fs.openSync(file, "r"); let k = 0;
	try {
		for (;;) {
			const b = Buffer.allocUnsafe(size); let n;
			try { n = fs.readSync(fd, b, 0, size, null); }
			catch (e) { if (e.code === "EAGAIN") { await new Promise(r => setTimeout(r, 5)); continue; } throw e; }
			if (!n) return;
			yield b.subarray(0, n);
			if (fifo || ++k % 16 === 0) await tick();   // 働き手の返事を受ける隙を作る（普通のファイルは 16 塊ごと）
		}
	} finally { fs.closeSync(fd); }
}

// 行ごとに同期で読む（改行は落とす・最後の行に改行が無くても出す）。働き手の詰める段・タイルの一覧（tiles.txt）用＝プールを通らない
export function* linesSync(file, size = 4 << 20) {
	const fd = fs.openSync(file, "r"), buf = Buffer.allocUnsafe(size), dec = new StringDecoder("utf8"); let tail = "";
	try {
		for (;;) {
			const n = fs.readSync(fd, buf, 0, size, null); if (!n) break;
			const a = (tail + dec.write(buf.subarray(0, n))).split("\n"); tail = a.pop();
			for (const l of a) yield l.endsWith("\r") ? l.slice(0, -1) : l;
		}
	} finally { fs.closeSync(fd); }
	tail += dec.end(); if (tail) yield tail;
}

// 見張り：progress() の値が stallSec 秒変わらなければ、1 度だけ stderr に知らせる（止まったままログが静かになるのを防ぐ）
export function stallWatch(progress, stallSec, label = "読み") {
	if (!(stallSec > 0)) return () => {};
	let last = progress(), since = Date.now(), warned = false;
	const t = setInterval(() => {
		const v = progress();
		if (v !== last) { last = v; since = Date.now(); if (warned) { console.error(`\n[見張り] ${label}が動き出した`); warned = false; } return; }
		if (!warned && Date.now() - since >= stallSec * 1000) { warned = true; console.error(`\n[見張り] ${label}が ${Math.round((Date.now() - since) / 60000)} 分進んでいない（値 ${v}）`); }
	}, Math.min(60, stallSec) * 1000);
	t.unref();
	return () => clearInterval(t);
}
