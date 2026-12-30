// WMS と WMTS を、メルカトルのタイルの URL の型紙にする（V2 と同じ書き方）。
/** 入口の URL（?layers= を含んでもよい）と層の名前から、GetMap の型紙 */
export function wms(entry: string, layers?: string | null): string {
	const u = new URL(entry),
		had = new Map([...u.searchParams].map(([k, v]) => [k.toUpperCase(), v])),
		version = had.get("VERSION") ?? "1.3.0";
	layers ??= had.get("LAYERS");
	if (!layers) throw new Error("the WMS needs &wmslayers=");
	for (const k of [...u.searchParams.keys()])
		if (/^(service|request|version|layers|styles|format|transparent|crs|srs|width|height|bbox)$/i.test(k)) u.searchParams.delete(k);
	const q = {
		SERVICE: "WMS",
		REQUEST: "GetMap",
		VERSION: version,
		LAYERS: layers,
		STYLES: had.get("STYLES") ?? "",
		FORMAT: had.get("FORMAT") ?? "image/png",
		TRANSPARENT: had.get("TRANSPARENT") ?? "TRUE",
		[version >= "1.3" ? "CRS" : "SRS"]: "EPSG:3857",
	};
	for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
	return u.href + "&WIDTH=256&HEIGHT=256&BBOX={bbox-epsg-3857}";
}
export interface Matrix {
	url: string;
	ids: string[];
	minZoom: number;
	maxZoom: number;
	name: string;
	bounds: number[] | null;
}
const kids = (e: Element | Document, name: string): Element[] => [...e.getElementsByTagNameNS("*", name)],
	own = (e: Element, name: string): string => [...e.children].find((c) => c.localName === name)?.textContent?.trim() ?? "";
/** WMTS の GetCapabilities から。描けるのはウェブメルカトルの升だけ */
export function wmts(xml: Document, entry: string, layer?: string | null): Matrix {
	const layers = kids(xml, "Layer"),
		L = layer ? layers.find((l) => own(l, "Identifier") === layer) : layers[0];
	if (!L) throw new Error("the WMTS does not have this layer");
	const linked = kids(L, "TileMatrixSetLink").map((l) => own(l, "TileMatrixSet")),
		set = kids(xml, "TileMatrixSet").find(
			(s) =>
				linked.includes(own(s, "Identifier")) &&
				/3857|900913|GoogleMapsCompatible/i.test(own(s, "SupportedCRS") + own(s, "Identifier") + own(s, "WellKnownScaleSet")),
		);
	if (!set) throw new Error("the WMTS layer has no Web Mercator tiles");
	const ids: string[] = [];
	for (const m of kids(set, "TileMatrix")) {
		const z = Math.round(Math.log2(559082264.0287178 / Number(own(m, "ScaleDenominator"))));
		if (z >= 0 && z <= 24) ids[z] = own(m, "Identifier");
	}
	const zooms = Object.keys(ids).map(Number),
		limits = kids(L, "TileMatrixLimits")
			.map((l) => ids.indexOf(own(l, "TileMatrix")))
			.filter((z) => z >= 0),
		use = limits.length ? limits : zooms,
		fixed: Record<string, string> = {
			Style:
				own(kids(L, "Style").find((s) => s.getAttribute("isDefault") === "true") ?? kids(L, "Style")[0] ?? L, "Identifier") ||
				"default",
			TileMatrixSet: own(set, "Identifier"),
		};
	if (!kids(L, "Style").length) fixed.Style = "default";
	for (const d of kids(L, "Dimension")) fixed[own(d, "Identifier")] = own(d, "Default");
	if (!use.length) throw new Error("the WMTS layer has no Web Mercator tiles");
	const rest = kids(L, "ResourceURL")
		.filter((r) => r.getAttribute("resourceType") === "tile")
		.map((r) => r.getAttribute("template") ?? "")
		.sort((a, b) => a.split("{").length - b.split("{").length)[0];
	let url: string;
	if (rest) url = rest.replace(/\{(\w+)\}/g, (all, k: string) => (/^Tile(Matrix|Row|Col)$/.test(k) ? all : (fixed[k] ?? all)));
	else {
		const op = kids(xml, "Operation").find((o) => o.getAttribute("name") === "GetTile"),
			get = op && kids(op, "Get")[0];
		const u = new URL(get?.getAttributeNS("http://www.w3.org/1999/xlink", "href") ?? get?.getAttribute("xlink:href") ?? entry, entry);
		for (const k of [...u.searchParams.keys()]) if (/^(service|request|version)$/i.test(k)) u.searchParams.delete(k);
		const formats = [...L.children].filter((c) => c.localName === "Format").map((c) => c.textContent!.trim());
		for (const [k, v] of Object.entries({
			SERVICE: "WMTS",
			REQUEST: "GetTile",
			VERSION: "1.0.0",
			LAYER: own(L, "Identifier"),
			STYLE: fixed.Style,
			TILEMATRIXSET: fixed.TileMatrixSet,
			FORMAT: formats.find((f) => /png/.test(f)) ?? formats[0] ?? "image/png",
		}))
			u.searchParams.set(k, v);
		url = u.href + "&TILEMATRIX={TileMatrix}&TILEROW={TileRow}&TILECOL={TileCol}";
	}
	const box = kids(L, "WGS84BoundingBox")[0],
		nums = box && [...own(box, "LowerCorner").split(/\s+/), ...own(box, "UpperCorner").split(/\s+/)].map(Number);
	return {
		url,
		ids,
		minZoom: Math.min(...use),
		maxZoom: Math.max(...use),
		name: own(L, "Title") || own(L, "Identifier"),
		bounds: nums?.length === 4 ? nums : null,
	};
}
