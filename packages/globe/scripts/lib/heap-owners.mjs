// V8 のヒープの写し（.heapsnapshot の JSON）から、大きな塊（ArrayBuffer の中身・大きな配列）を「誰が持っているか」でまとめる（mem-hpx.mjs の ?snap・2026-12-03）。
// 持ち主の道＝保持の辺を上へ 6 段（弱い辺と内部の根は飛ばす）。閉包の変数は辺の名前に出る（例：done・cache）＝どの控えかが分かる。
export function heapOwners(snap, { minBytes = 65536, depth = 6, top = 25 } = {}) {
	const m = snap.snapshot.meta, NF = m.node_fields.length, EF = m.edge_fields.length;
	const nT = m.node_fields.indexOf("type"), nN = m.node_fields.indexOf("name"), nS = m.node_fields.indexOf("self_size"), nE = m.node_fields.indexOf("edge_count");
	const eT = m.edge_fields.indexOf("type"), eN = m.edge_fields.indexOf("name_or_index"), eTo = m.edge_fields.indexOf("to_node");
	const ntypes = m.node_types[0], etypes = m.edge_types[0], S = snap.strings, nodes = snap.nodes, edges = snap.edges, N = nodes.length / NF;
	const firstEdge = new Uint32Array(N + 1);
	for (let i = 0, e = 0; i < N; i++) { firstEdge[i] = e; e += nodes[i * NF + nE] * EF; } firstEdge[N] = edges.length;
	// 逆の辺（持ち主）：1 つ目の強い持ち主だけ覚える（道を 1 本たどるには足りる）
	const owner = new Int32Array(N).fill(-1), ownerEdge = new Int32Array(N).fill(-1);
	const weak = new Set(["weak", "shortcut"].map(t => etypes.indexOf(t)));
	for (let i = 0; i < N; i++) {
		const pt = ntypes[nodes[i * NF + nT]], pn = S[nodes[i * NF + nN]];
		if (pt === "synthetic" || /^\((?!closure|system)/.test(pn)) continue;   // 内部の根（(GC roots) など）は持ち主にしない
		for (let e = firstEdge[i]; e < firstEdge[i + 1]; e += EF) {
			if (weak.has(edges[e + eT])) continue;
			const to = edges[e + eTo] / NF;
			if (owner[to] < 0) { owner[to] = i; ownerEdge[to] = e; }
		}
	}
	const label = i => { const t = ntypes[nodes[i * NF + nT]], n = S[nodes[i * NF + nN]] || ""; return t === "closure" ? `ƒ${n || "anon"}` : t === "object" || t === "native" ? n.slice(0, 40) : t; };
	const edgeLabel = e => { const t = etypes[edges[e + eT]], v = edges[e + eN]; if (t === "element" || t === "hidden") return `[${t === "element" ? "i" : "h"}]`; const x = String(S[v] ?? v); return /^\d+$/.test(x) ? "[i]" : x.slice(0, 30); };
	const groups = new Map(); let total = 0;
	for (let i = 0; i < N; i++) {
		const sz = nodes[i * NF + nS]; if (sz < minBytes) continue;
		total += sz;
		const path = [label(i)];
		for (let k = 0, c = i; k < depth && owner[c] >= 0; k++) { path.push(`${label(owner[c])}.${edgeLabel(ownerEdge[c])}`); c = owner[c]; }
		const key = path.join(" ← ");
		const g = groups.get(key) ?? { n: 0, bytes: 0 }; g.n++; g.bytes += sz; groups.set(key, g);
	}
	const out = [...groups].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, top).map(([k, g]) => `${(g.bytes / 1048576).toFixed(1).padStart(7)} MB ${String(g.n).padStart(5)} 個  ${k}`);
	// 型ごとの自分の大きさ（小さな物の山＝JS の物の数の多さも見る）
	const byName = new Map();
	for (let i = 0; i < N; i++) { const k = `${ntypes[nodes[i * NF + nT]]}:${(S[nodes[i * NF + nN]] || "").slice(0, 40)}`, g = byName.get(k) ?? [0, 0]; g[0]++; g[1] += nodes[i * NF + nS]; byName.set(k, g); }
	const names = [...byName].sort((a, b) => b[1][1] - a[1][1]).slice(0, 15).map(([k, g]) => `${(g[1] / 1048576).toFixed(1).padStart(7)} MB ${String(g[0]).padStart(8)} 個  ${k}`);
	return { bigMB: +(total / 1048576).toFixed(1), owners: out, byName: names };
}
