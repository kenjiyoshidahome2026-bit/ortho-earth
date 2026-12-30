// 静岡県の点群の頁：図郭の番号と座標・置き場の一覧の読み取り
import test from "node:test";
import assert from "node:assert/strict";
import { sheetAt, sheetBox, sheetRing, toLonLat, toPlane } from "../pages/pointcloud/sheets.ts";
import { parseList } from "../pages/pointcloud/bucket.ts";

test("a map sheet and its place agree both ways", () => {
	const [w, s, e, n] = sheetBox("ND7704");
	assert.deepEqual([e - w, n - s], [400, 300]);
	assert.equal(sheetAt(w + 200, s + 150, "500"), "ND7704");
	const big = sheetBox("ND77");
	assert.deepEqual([big[2] - big[0], big[3] - big[1]], [4000, 3000]);
	assert.ok(big[0] <= w && big[2] >= e && big[1] <= s && big[3] >= n, "the sheet lies in its block");
	const [lon, lat] = toLonLat(w + 200, s + 150),
		back = toPlane(lon, lat);
	assert.ok(Math.hypot(back[0] - w - 200, back[1] - s - 150) < 0.01);
	// 公開中の COPC（08ND7704.copc.laz）が覆う範囲の中
	assert.ok(lon > 138.386 && lon < 138.3905 && lat > 34.9966 && lat < 34.9994, `${lon}, ${lat}`);
	assert.equal(sheetRing(sheetBox("ND77")).at(0).length, 2);
});
test("reads a page of the bucket's list", () => {
	const l = parseList(
		`<?xml version="1.0"?><ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>ab+/=</NextContinuationToken><Contents><Key>2021/LP/Original/08/ND/77/08ND7700.zip</Key><LastModified>x</LastModified><Size>123</Size></Contents><Contents><Key>a/readme.txt</Key><Size>1</Size></Contents><CommonPrefixes><Prefix>2021/LP/Original/08/ND/</Prefix></CommonPrefixes></ListBucketResult>`,
	);
	assert.deepEqual(l, {
		dirs: ["2021/LP/Original/08/ND/"],
		files: [{ key: "2021/LP/Original/08/ND/77/08ND7700.zip", size: 123 }],
		next: "ab+/=",
	});
	assert.equal(parseList("<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>").next, null);
});
