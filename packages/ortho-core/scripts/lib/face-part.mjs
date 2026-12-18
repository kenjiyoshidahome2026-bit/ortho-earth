// 面の束への「差分」（2026-12-19）：統合（merge-lod2-buildings）・直し込み（repair-merged-overture）が、元の束（--base）から変わるタイルだけを書く入れ物。
//   タイルの山（1 枚 1 ファイル・面 0 で 409 万個・37 GB）を作らずに、assemble-face.mjs で「元の束＋差分」から面の束を直に組む。
//   <prefix>.spool        足すバイト列を後ろへ足していくだけのファイル
//   <prefix>.mvt.pmtiles  組み直すタイルの MVT（番号の昇順に足す）→ mlt convert → <prefix>.conv.pmtiles
//   <prefix>.json         { face, order, extent, layers, conv, items: [[npix, head, off, len], …] }
//     head＝タイルの頭：0＝無し・1＝元の束のタイル・2＝組み直した MLT（conv）。できあがり＝頭の中身＋spool[off, off+len)
//     頭が無し（0）で足すものも無い（len 0）＝そのタイルを消す。items に無いタイル＝元の束のまま
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createFaceWriter, openPm } from "./pm-face-writer.mjs";
import { cellOf } from "../../src/healpix.ts";

export const HEAD_NONE = 0, HEAD_BASE = 1, HEAD_CONV = 2;

/** 差分を書く。order＝Norder・extent・layers は目録へ */
export function createPart(prefix, { face, order }) {
	for (const sfx of [".spool", ".json", ".mvt.pmtiles", ".conv.pmtiles"]) fs.rmSync(prefix + sfx, { force: true });
	const fd = fs.openSync(prefix + ".spool", "w"), items = [], seen = new Set(); let off = 0, mvt = null, nMvt = 0;
	const add = bufs => { let len = 0; for (const b of bufs) { if (!b.length) continue; fs.writeSync(fd, b); len += b.length; } const o = off; off += len; return [o, len]; };
	return {
		/** タイル npix を「頭＋足すもの（bufs）」にする（1 升 1 回） */
		put(n, head, bufs = []) {
			if (seen.has(n)) throw new Error(`同じ升を 2 度書いた：${n}`); seen.add(n);
			const [o, len] = add(bufs); items.push([n, head, o, len]);
		},
		/** 組み直す MVT（番号の昇順に）。後で mlt convert → HEAD_CONV で使う */
		async mvt(n, bytes, extent, layer) {
			mvt ??= createFaceWriter(prefix + ".mvt.pmtiles", { face, idx: { format: "mvt", layers: [layer], extent }, name: "tmp", attribution: "" });
			const c = cellOf(order, n); if (c.face !== face) throw new Error(`升 ${n} は面 ${c.face}（${face} のはず）`);
			await mvt.add(order, c.ix, c.iy, bytes); nMvt++;
		},
		get mvtCount() { return nMvt; },
		/** MVT を MLT に戻す（Rust の mlt convert・--verify）。返り＝読み手（getTile）か null */
		async convert(mltBin) {
			if (!mvt) return null;
			await mvt.finish(); mvt = null;
			execFileSync(mltBin, ["convert", prefix + ".mvt.pmtiles", prefix + ".conv.pmtiles", "--profile", "web", "--tile-compression", "gzip", "--verify"], { stdio: ["ignore", "ignore", "inherit"] });
			fs.rmSync(prefix + ".mvt.pmtiles");
			return openPm(prefix + ".conv.pmtiles");
		},
		get count() { return items.length; },
		finish(meta) {
			fs.closeSync(fd);
			fs.writeFileSync(prefix + ".json", JSON.stringify({ face, order, ...meta, conv: fs.existsSync(prefix + ".conv.pmtiles"), spoolBytes: off, items }));
			return { items: items.length, spoolBytes: off };
		},
	};
}

/** 差分を読む。get(npix, baseBytes) → できあがりのバイト列（消す＝null） */
export function openPart(prefix) {
	const j = JSON.parse(fs.readFileSync(prefix + ".json", "utf8")), fd = fs.openSync(prefix + ".spool", "r"), conv = j.conv ? openPm(prefix + ".conv.pmtiles") : null;
	const items = new Map(j.items.map(it => [it[0], it]));
	const spool = (o, len) => { const b = Buffer.alloc(len); let got = 0; while (got < len) { const k = fs.readSync(fd, b, got, len - got, o + got); if (!k) throw new Error("spool が短い"); got += k; } return b; };
	return {
		meta: j, items,
		/** head・spool の中身からできあがりを組む。baseBytes＝元の束のタイル（HEAD_BASE の時だけ使う） */
		build(n, baseBytes) {
			const it = items.get(n); if (!it) return baseBytes;
			const [, head, o, len] = it, parts = [];
			if (head === HEAD_BASE) { if (!baseBytes) throw new Error(`升 ${n}：元の束にタイルが無い`); parts.push(baseBytes); }
			else if (head === HEAD_CONV) { const c = cellOf(j.order, n), b = conv?.getTile(j.order, c.ix, c.iy); if (!b) throw new Error(`升 ${n}：組み直したタイルが無い`); parts.push(b); }
			if (len) parts.push(spool(o, len));
			return parts.length ? (parts.length === 1 ? parts[0] : Buffer.concat(parts)) : null;
		},
		close() { fs.closeSync(fd); conv?.close(); },
	};
}
