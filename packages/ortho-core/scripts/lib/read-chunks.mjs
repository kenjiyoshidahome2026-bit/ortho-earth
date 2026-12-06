// ファイルか FIFO を塊で読む（2026-12-07）。
// 全球の Overture の建物を FIFO（--mixed=<fifo>）で流した時、fs.createReadStream の読み（libuv のスレッドプール）が返らなくなり、
// CPU 0 のまま 1 時間 40 分止まった（Mac・Node 24・原因は未解明）。その場で同期読みに差し替えたら最後まで読めた。
// → FIFO は fs.readSync で読む（データが来るまで本体のスレッドが待つ＝働き手の返事はその間たまるだけ）。普通のファイルは従来どおり。
import fs from "node:fs";

const tick = () => new Promise(r => setImmediate(r));

export async function* readChunks(file, size = 1 << 20) {
	if (!fs.statSync(file).isFIFO()) { yield* fs.createReadStream(file, { highWaterMark: size }); return; }
	const fd = fs.openSync(file, "r");
	try {
		for (;;) {
			const b = Buffer.allocUnsafe(size); let n;
			try { n = fs.readSync(fd, b, 0, size, null); }
			catch (e) { if (e.code === "EAGAIN") { await new Promise(r => setTimeout(r, 5)); continue; } throw e; }
			if (!n) return;
			yield b.subarray(0, n);
			await tick();   // 働き手の返事を受ける隙を作る
		}
	} finally { fs.closeSync(fd); }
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
