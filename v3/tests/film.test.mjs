import assert from "node:assert/strict";
import { test } from "node:test";
import { Fader, cardSecs } from "../drop/film.ts";
import { Mp4Muxer } from "../drop/mp4.ts";
import { heading } from "../kit/walk.ts";

test("題の札の長さ：書いてなければ 0", () => {
	assert.equal(cardSecs(null), 0);
	assert.equal(cardSecs({ hold: 5 }), 0);
	assert.equal(cardSecs({ title: "a", hold: 2 }), 3.6);
});
test("字幕は、前の物が消えてから次が出る", () => {
	const f = new Fader(0.4),
		seen = [];
	for (const w of [0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1]) {
		f.step(w, 0.1);
		seen.push([f.at, +f.alpha.toFixed(2)]);
	}
	assert.deepEqual(seen[4], [0, 1]);
	assert.deepEqual(seen[5], [0, 0.75]);
	assert.deepEqual(seen[8].slice(1), [0]);
	assert.equal(seen[9][0], 1);
	assert.deepEqual(seen[12], [1, 1]);
	assert.equal(f.alpha, 0);
	assert.equal(f.at, -1);
});
test("歩く向き：前が 0・右が 90。打ち消し合えば動かない", () => {
	const h = (...k) => heading(new Set(k));
	assert.equal(h("ahead"), 0);
	assert.equal(h("right"), 90);
	assert.equal(h("ahead", "left"), -45);
	assert.equal(h("ahead", "back"), null);
	assert.equal(h("turnL"), null);
});
test("MP4 の箱：長さが合い、コマの数だけ標本が在る", async () => {
	const m = new Mp4Muxer({ width: 64, height: 36, fps: 30 });
	for (let i = 0; i < 7; i++)
		m.addVideo(
			{
				type: i ? "delta" : "key",
				timestamp: Math.round((i * 1e6) / 30),
				duration: 33333,
				byteLength: 10 + i,
				copyTo: (b) => b.fill(i),
			},
			i ? undefined : { decoderConfig: { description: new Uint8Array([1, 100, 0, 40]) } },
		);
	const b = new Uint8Array(await m.finalize().arrayBuffer()),
		v = new DataView(b.buffer),
		kinds = [];
	let at = 0;
	while (at < b.length) {
		let n = v.getUint32(at);
		if (n === 1) n = Number(v.getBigUint64(at + 8));
		kinds.push(String.fromCharCode(...b.subarray(at + 4, at + 8)));
		at += n;
	}
	assert.equal(at, b.length);
	assert.deepEqual(kinds, ["ftyp", "mdat", "moov"]);
	const stsz = Buffer.from(b).indexOf("stsz");
	assert.equal(v.getUint32(stsz + 12), 7);
	assert.equal(v.getUint32(stsz + 16 + 24), 16);
});
