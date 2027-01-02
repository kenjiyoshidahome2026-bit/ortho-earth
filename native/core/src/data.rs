//! 束を「この番地のタイル」に要る形で渡す：地図の層と標高（v3/src/data.ts から）。
use crate::keep::Keep;
use crate::bundle::{Bundle, Res, err, inflate};
use crate::hpxd;
use crate::math::Id;
use crate::names::{Names, WORDED, Words};
use crate::style::style;
use geo_types::{Geometry, LineString};
use std::collections::HashMap;
use tiny_skia::{BlendMode, FilterQuality, Paint, Pattern, Pixmap, Rect, SpreadMode, Transform};
use std::sync::{Arc, Condvar, Mutex};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Shape {
    Point,
    Line,
    Area,
}
/// 地物：座標はタイルの中の 0〜1（y は上向き）
pub struct Feature {
    pub shape: Shape,
    pub kind: String,
    pub detail: String,
    pub minzoom: f64,
    pub tunnel: bool,
    pub parts: Vec<Vec<[f32; 2]>>,
    /// x0, y0, x1, y1
    pub bounds: [f32; 4],
}
pub type Layer = Vec<Feature>;
type Tile = HashMap<String, Arc<Layer>>;
/// 祖先のタイルの層と、その段
#[derive(Clone)]
pub struct Found {
    pub order: u32,
    pub data: Arc<Layer>,
}
pub type Layers = HashMap<String, Found>;

/// 使った順に古い物から捨てる控え。同じ物を同時に頼まれたら、1 人が作って残りは待つ。失敗は残さない
struct Lru<T> {
    max: usize,
    m: Mutex<(HashMap<Id, (u64, Slot<T>)>, u64)>,
    done: Condvar,
}
enum Slot<T> {
    Busy,
    Ready(Option<Arc<T>>),
}
impl<T> Lru<T> {
    fn new(max: usize) -> Lru<T> {
        Lru { max, m: Mutex::new((HashMap::new(), 0)), done: Condvar::new() }
    }
    fn get(&self, id: Id, make: impl FnOnce() -> Res<Option<T>>) -> Res<Option<Arc<T>>> {
        let mut g = self.m.lock().unwrap();
        loop {
            let (m, clock) = &mut *g;
            *clock += 1;
            match m.get_mut(&id) {
                Some((t, Slot::Ready(v))) => {
                    *t = *clock;
                    return Ok(v.clone());
                }
                Some(_) => g = self.done.wait(g).unwrap(),
                None => {
                    m.insert(id, (*clock, Slot::Busy));
                    break;
                }
            }
        }
        drop(g);
        let made = make().map(|v| v.map(Arc::new));
        let mut g = self.m.lock().unwrap();
        let (m, clock) = &mut *g;
        match &made {
            Ok(v) => {
                m.insert(id, (*clock, Slot::Ready(v.clone())));
            }
            Err(_) => {
                m.remove(&id);
            }
        }
        while m.len() > self.max {
            let Some(old) = m.iter().filter(|(_, (_, s))| matches!(s, Slot::Ready(_))).min_by_key(|(_, (t, _))| *t).map(|(k, _)| *k) else { break };
            m.remove(&old);
        }
        self.done.notify_all();
        made
    }
}

struct Vectors {
    bundle: Bundle,
    tiles: Lru<Tile>,
}
impl Vectors {
    fn open(at: &str, hold: usize, keep: Option<&Arc<Keep>>) -> Res<Vectors> {
        Ok(Vectors { bundle: Bundle::open(at, "vector", keep)?, tiles: Lru::new(hold) })
    }
    fn tile(&self, id: Id) -> Res<Option<Arc<Tile>>> {
        self.tiles.get(id, || self.bundle.tile(id)?.map(|b| decode(&b)).transpose())
    }
    /// order 以下で束が持つ段（細かい順）
    fn orders(&self, order: u32) -> impl Iterator<Item = u32> + '_ {
        self.bundle.orders.iter().rev().copied().filter(move |&k| k <= order)
    }
}
/// 足形を持ち上げる 1 棟（か、その一部）
pub struct Prism {
    pub rings: Vec<Vec<[f32; 2]>>,
    pub base: f32,
    pub top: f32,
    /// 積んだ箱の、棟全体の高さ
    pub tall: f32,
    /// 足元の標高
    pub ground: Option<f32>,
    /// 束が持つ属性（頼まれた時だけ）
    pub props: Vec<(String, String)>,
    /// 高さが束に在った
    pub known: bool,
}
/// 三角形のままの 1 棟。z＝足元から（m）
pub struct Solid {
    pub xy: Vec<[f32; 2]>,
    pub z: Vec<f32>,
    pub tris: Vec<u32>,
    pub ground: Option<f32>,
    pub props: Vec<(String, String)>,
}
#[derive(Default)]
pub struct Blocks {
    pub prisms: Vec<Prism>,
    pub meshes: Vec<Solid>,
}
/// 高さの無い棟（m）
const USUAL: f32 = 10.0;
/// 建物のタイル（MLT）→ 箱と立体。立体の層は独自の約束（packages/tile-formats/src/mlt-mesh.ts）なので自分で読む
pub fn decode_blocks(bytes: &[u8], props: bool) -> Res<Blocks> {
    use mlt_core::{Decoder, Layer as Mlt, LendingIterator, Parser};
    let mut out = Blocks::default();
    let mut all = Bytes { b: bytes, at: 0 };
    while all.at < bytes.len() {
        let from = all.at;
        let n = all.varint()? as usize;
        let mut body = Bytes { b: all.take(n)?, at: 0 };
        let whole = &bytes[from..all.at];
        if body.varint()? != 1 {
            continue;
        }
        let n = body.varint()? as usize;
        let name = body.take(n)?;
        if name.ends_with(b"3d") {
            body.solids(&mut out.meshes, props)?;
            continue;
        }
        if name != b"buildings" {
            continue;
        }
        let (mut parser, mut dec) = (Parser::default(), Decoder::default());
        for l in parser.parse_layers(whole).map_err(err)? {
            let Mlt::Tag01(l) = l.decode_all(&mut dec).map_err(err)? else { continue };
            let ext = l.extent().get() as f32;
            let mut it = l.iter_features();
            while let Some(f) = it.next() {
                let f = f.map_err(err)?;
                let [mut height, mut least, mut tall, mut ground] = [None; 4];
                let mut told = vec![];
                for p in f.iter_properties() {
                    let name = p.name().to_string();
                    if props {
                        told.push((name.clone(), text(&p.value())));
                    }
                    let slot = match name.as_str() {
                        "height" => &mut height,
                        "min_height" => &mut least,
                        "tall" => &mut tall,
                        "ground" => &mut ground,
                        _ => continue,
                    };
                    *slot = text(&p.value()).parse::<f32>().ok();
                }
                let some = |v: Option<f32>| v.filter(|&v| v > 0.0);
                let base = some(least).unwrap_or(0.0);
                let top = some(height).unwrap_or(USUAL).max(base + 0.5);
                // 閉じる点の写しは落とす
                let ring = |r: &LineString<i32>| {
                    let mut p: Vec<[f32; 2]> = r.0.iter().map(|c| [c.x as f32 / ext, c.y as f32 / ext]).collect();
                    while p.len() > 1 && p.first() == p.last() {
                        p.pop();
                    }
                    p
                };
                let mut put = |p: &geo_types::Polygon<i32>| {
                    let mut rings = vec![ring(p.exterior())];
                    if rings[0].len() > 2 {
                        rings.extend(p.interiors().iter().map(ring).filter(|r| r.len() > 2));
                        out.prisms.push(Prism { rings, base, top, tall: some(tall).unwrap_or(top), ground, props: told.clone(), known: some(height).is_some() });
                    }
                };
                match f.geometry() {
                    Geometry::Polygon(p) => put(p),
                    Geometry::MultiPolygon(m) => m.0.iter().for_each(&mut put),
                    _ => {}
                }
            }
        }
    }
    Ok(out)
}
struct Bytes<'a> {
    b: &'a [u8],
    at: usize,
}
impl<'a> Bytes<'a> {
    fn take(&mut self, n: usize) -> Res<&'a [u8]> {
        let s = self.at.checked_add(n).and_then(|e| self.b.get(self.at..e)).ok_or("the building tile is cut short")?;
        self.at += n;
        Ok(s)
    }
    fn varint(&mut self) -> Res<u32> {
        let mut v = 0u32;
        for s in (0..35).step_by(7) {
            let b = self.take(1)?[0];
            v |= ((b & 127) as u32).wrapping_shl(s);
            if b < 128 {
                return Ok(v);
            }
        }
        Err("a broken number in the building tile".into())
    }
    /// 整数の列と、差の取り方（0＝無し・1＝1 つ前・2＝成分ごと）
    fn stream(&mut self) -> Res<(u8, Vec<u32>)> {
        let (kind, how) = (self.take(1)?[0], self.take(1)?[0]);
        if how & 31 != 2 {
            return Err(format!("unknown packing {how} of stream {kind} in the 3D buildings"));
        }
        let (n, size) = (self.varint()? as usize, self.varint()? as usize);
        let mut b = Bytes { b: self.take(size)?, at: 0 };
        let mut v = Vec::with_capacity(n.min(size));
        for _ in 0..n {
            v.push(b.varint()?);
        }
        Ok((how >> 5, v))
    }
    fn solids(&mut self, out: &mut Vec<Solid>, props: bool) -> Res<()> {
        let ext = self.varint()? as f32;
        let (mut grounds, mut told) = (false, false);
        for i in 0..self.varint()? {
            let kind = self.varint()?;
            if (i == 0) != (kind == 4) {
                return Err("the 3D buildings do not start with their shape".into());
            }
            if i > 0 {
                let n = self.varint()? as usize;
                // 形のすぐ後ろに在る時だけ読める（書き手の並び）
                let name = self.take(n)?;
                grounds |= name == b"ground" && i == 1 && kind == 24;
                told |= name == b"source" && i == 1 + grounds as u32 && kind == 28;
            }
        }
        if self.varint()? != 6 {
            return Err("the 3D buildings are not meshes".into());
        }
        let (_, _) = (self.stream()?, self.stream()?);
        let (rings, tris) = (self.stream()?.1, self.stream()?.1);
        let (delta, mut index) = self.stream()?;
        let (pairs, verts) = self.stream()?;
        let back = |v: u32| (v >> 1) as i32 ^ -((v & 1) as i32);
        let total = rings.iter().map(|&n| n as usize).sum::<usize>();
        if rings.len() != tris.len() || pairs != 2 || delta > 1 || verts.len() != 2 * total + 2 * total.div_ceil(2) || index.len() != 3 * tris.iter().map(|&n| n as usize).sum::<usize>() {
            return Err("the 3D buildings do not add up".into());
        }
        if delta == 1 {
            let mut last = 0i32;
            for v in &mut index {
                last = last.wrapping_add(back(*v));
                *v = last as u32;
            }
        }
        let mut last = [0i32; 2];
        let verts: Vec<i32> = verts.iter().enumerate().map(|(i, &v)| { last[i & 1] = last[i & 1].wrapping_add(back(v)); last[i & 1] }).collect();
        let feet: Option<Vec<f32>> = if grounds {
            self.take(2)?;
            let _ = self.varint()?;
            let n = self.varint()? as usize;
            Some(self.take(n)?.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect())
        } else {
            None
        };
        // 棟ごとの出どころ（文字の列：番号・語の長さ・語）
        let mut from: Vec<String> = vec![];
        if told && props {
            let _ = self.varint()?;
            let (at, sizes) = (self.stream()?.1, self.stream()?.1);
            self.take(2)?;
            let _ = self.varint()?;
            let n = self.varint()? as usize;
            let mut text = Bytes { b: self.take(n)?, at: 0 };
            let words = sizes.iter().map(|&n| text.take(n as usize).map(|b| String::from_utf8_lossy(b).into_owned())).collect::<Res<Vec<_>>>()?;
            from = at.iter().map(|&i| words.get(i as usize).cloned().unwrap_or_default()).collect();
        }
        let (mut a, mut t) = (0, 0);
        for (i, (&n, &k)) in rings.iter().zip(&tris).enumerate() {
            let (n, k) = (n as usize, 3 * k as usize);
            let tris = index[t..t + k].to_vec();
            if n > 0 && tris.iter().all(|&i| (i as usize) < n) {
                out.push(Solid {
                    xy: (a..a + n).map(|i| [verts[2 * i] as f32 / ext, verts[2 * i + 1] as f32 / ext]).collect(),
                    z: verts[2 * total + a..2 * total + a + n].iter().map(|&z| z as f32 / 100.0).collect(),
                    tris,
                    ground: feet.as_ref().and_then(|f| f.get(i).copied()).filter(|g| g.is_finite()),
                    props: from.get(i).filter(|s| !s.is_empty()).map(|s| ("source".to_string(), s.clone())).into_iter().collect(),
                });
            }
            (a, t) = (a + n, t + k);
        }
        Ok(())
    }
}
/// 絵のタイル（WebP か PNG。目録の format でなく中身で見分ける＝ブラウザと同じ）→ 濃さを掛けた RGBA
pub fn picture(b: &[u8]) -> Res<Pixmap> {
    if b.starts_with(b"\x89PNG") {
        return Pixmap::decode_png(b).map_err(err);
    }
    let mut d = image_webp::WebPDecoder::new(std::io::Cursor::new(b)).map_err(err)?;
    let (w, h) = d.dimensions();
    let mut raw = vec![0; d.output_buffer_size().ok_or("the picture is too large")?];
    d.read_image(&mut raw).map_err(err)?;
    let n = if d.has_alpha() { 4 } else { 3 };
    let mut out = Pixmap::new(w, h).ok_or("an empty picture")?;
    for (o, p) in out.pixels_mut().iter_mut().zip(raw.chunks_exact(n)) {
        *o = tiny_skia::ColorU8::from_rgba(p[0], p[1], p[2], if n == 4 { p[3] } else { 255 }).premultiply();
    }
    Ok(out)
}
/// タイル（MLT）→ 層。建物は decode_blocks で
pub fn decode(bytes: &[u8]) -> Res<Tile> {
    use mlt_core::{Decoder, Layer as Mlt, LendingIterator, Parser, PropValueRef};
    let (mut parser, mut dec) = (Parser::default(), Decoder::default());
    let mut out = Tile::new();
    for l in parser.parse_layers(bytes).map_err(err)? {
        let Mlt::Tag01(l) = l.decode_all(&mut dec).map_err(err)? else { continue };
        let ext = l.extent().get() as f32;
        let mut fs = Layer::new();
        let mut it = l.iter_features();
        while let Some(f) = it.next() {
            let f = f.map_err(err)?;
            let mut o = Feature {
                shape: Shape::Point,
                kind: String::new(),
                detail: String::new(),
                minzoom: 0.0,
                tunnel: false,
                parts: vec![],
                bounds: [f32::MAX, f32::MAX, f32::MIN, f32::MIN],
            };
            let mut ring = |r: &LineString<i32>, close: bool| {
                let p: Vec<[f32; 2]> = r.0.iter().map(|c| [c.x as f32 / ext, c.y as f32 / ext]).collect();
                for &[x, y] in &p {
                    o.bounds = [o.bounds[0].min(x), o.bounds[1].min(y), o.bounds[2].max(x), o.bounds[3].max(y)];
                }
                o.shape = if close { Shape::Area } else { Shape::Line };
                o.parts.push(p);
            };
            match f.geometry() {
                Geometry::LineString(l) => ring(l, false),
                Geometry::MultiLineString(m) => m.0.iter().for_each(|l| ring(l, false)),
                Geometry::Polygon(p) => std::iter::once(p.exterior()).chain(p.interiors()).for_each(|r| ring(r, true)),
                Geometry::MultiPolygon(m) => m.0.iter().flat_map(|p| std::iter::once(p.exterior()).chain(p.interiors())).for_each(|r| ring(r, true)),
                _ => continue, // 点（地名）は字と一緒に
            }
            for p in f.iter_properties() {
                let v = p.value();
                match p.name().to_string().as_str() {
                    "kind" => o.kind = text(&v),
                    "kind_detail" => o.detail = text(&v),
                    "minzoom" => o.minzoom = text(&v).parse().unwrap_or(0.0),
                    "is_tunnel" => o.tunnel = matches!(v, PropValueRef::Bool(true)) || text(&v).parse::<f64>().is_ok_and(|n| n != 0.0),
                    _ => {}
                }
            }
            fs.push(o);
        }
        if !fs.is_empty() {
            out.insert(l.name().to_string(), Arc::new(fs));
        }
    }
    Ok(out)
}
/// 名前を持つ線（道・鉄道・川）
pub struct NamedLine {
    pub layer: String,
    pub kind: String,
    pub names: Names,
    /// 地中のトンネルの口の組（地中でなければ空）
    pub tunnel: String,
    /// 道路番号（; か , で区切る）と、道の細かい種類
    pub refs: String,
    pub detail: String,
    pub parts: Vec<Vec<[f32; 2]>>,
}
/// 地図のタイル（MLT）→ 名前を持つ線だけ
pub fn decode_named(bytes: &[u8], lang: &str) -> Res<Vec<NamedLine>> {
    use mlt_core::{Decoder, Layer as Mlt, LendingIterator, Parser};
    let (mut parser, mut dec) = (Parser::default(), Decoder::default());
    let mut out = vec![];
    let mine = format!("name:{lang}");
    for l in parser.parse_layers(bytes).map_err(err)? {
        let Mlt::Tag01(l) = l.decode_all(&mut dec).map_err(err)? else { continue };
        if !["roads", "water"].contains(&l.name()) {
            continue;
        }
        let ext = l.extent().get() as f32;
        let mut it = l.iter_features();
        while let Some(f) = it.next() {
            let f = f.map_err(err)?;
            let line = |l: &LineString<i32>| -> Vec<[f32; 2]> { l.0.iter().map(|c| [c.x as f32 / ext, c.y as f32 / ext]).collect() };
            let parts = match f.geometry() {
                Geometry::LineString(l) => vec![line(l)],
                Geometry::MultiLineString(m) => m.0.iter().map(line).collect(),
                // 広い川は面にだけ名前が付く＝真ん中を通る線を作る
                Geometry::Polygon(p) if l.name() == "water" => crate::streets::spine(&line(p.exterior())),
                Geometry::MultiPolygon(m) if l.name() == "water" => m.0.iter().flat_map(|p| crate::streets::spine(&line(p.exterior()))).collect(),
                _ => continue,
            };
            if parts.is_empty() {
                continue;
            }
            let mut o = NamedLine { layer: l.name().into(), kind: String::new(), names: Names::default(), tunnel: String::new(), refs: String::new(), detail: String::new(), parts };
            for p in f.iter_properties() {
                match p.name().to_string().as_str() {
                    "kind" => o.kind = text(&p.value()),
                    "name" => o.names.local = text(&p.value()),
                    k if k == mine => o.names.said = text(&p.value()),
                    "name:en" => o.names.english = text(&p.value()),
                    "ref" => o.refs = text(&p.value()),
                    "kind_detail" => o.detail = text(&p.value()),
                    "tun" => o.tunnel = text(&p.value()),
                    _ => {}
                }
            }
            if !(o.names.local.is_empty() && o.refs.is_empty()) && o.kind != "ocean" {
                out.push(o);
            }
        }
    }
    Ok(out)
}
/// 地名 1 件。at＝タイルの中の 0〜1
pub struct Place {
    pub at: [f32; 2],
    pub kind: String,
    pub names: Names,
    pub minzoom: f64,
    pub size: f64,
    pub order: f64,
    pub population: f64,
}
/// 地名のタイル（MLT）→ 点の一覧
pub fn decode_places(bytes: &[u8], lang: &str) -> Res<Vec<Place>> {
    use mlt_core::{Decoder, Layer as Mlt, LendingIterator, Parser};
    let (mut parser, mut dec) = (Parser::default(), Decoder::default());
    let mut out = vec![];
    let mine = format!("name:{lang}");
    for l in parser.parse_layers(bytes).map_err(err)? {
        let Mlt::Tag01(l) = l.decode_all(&mut dec).map_err(err)? else { continue };
        if l.name() != "places" {
            continue;
        }
        let ext = l.extent().get() as f32;
        let mut it = l.iter_features();
        while let Some(f) = it.next() {
            let f = f.map_err(err)?;
            let Geometry::Point(c) = f.geometry() else { continue };
            let mut o = Place { at: [c.x() as f32 / ext, c.y() as f32 / ext], kind: String::new(), names: Names::default(), minzoom: 0.0, size: 0.0, order: 0.0, population: 0.0 };
            for p in f.iter_properties() {
                let t = text(&p.value());
                let num = |t: &str| t.parse().unwrap_or(0.0);
                match p.name().to_string().as_str() {
                    "kind" => o.kind = t,
                    "name" => o.names.local = t,
                    k if k == mine => o.names.said = t,
                    "name:en" => o.names.english = t,
                    "wikidata" => o.names.wikidata = t,
                    "minzoom" => o.minzoom = num(&t),
                    "size" => o.size = num(&t),
                    "order" => o.order = num(&t),
                    "population" => o.population = num(&t),
                    _ => {}
                }
            }
            out.push(o);
        }
    }
    Ok(out)
}
fn text(v: &mlt_core::PropValueRef) -> String {
    use mlt_core::PropValueRef as P;
    match v {
        P::Bool(b) => b.to_string(),
        P::I8(n) => n.to_string(),
        P::U8(n) => n.to_string(),
        P::I32(n) => n.to_string(),
        P::U32(n) => n.to_string(),
        P::I64(n) => n.to_string(),
        P::U64(n) => n.to_string(),
        P::F32(n) => n.to_string(),
        P::F64(n) => n.to_string(),
        P::Str(s) => s.to_string(),
    }
}

pub struct DemTile {
    w: usize,
    h: Vec<f32>,
}
/// 束の在りか（フォルダか URL）。Web 版の目録と同じ物を指す
#[derive(Clone, Default)]
pub struct Sources {
    pub map: String,
    /// 地図の直し：同じタイルが在れば、その層を差し替える
    pub patch: Option<String>,
    pub dem: Option<String>,
    /// 引いた時の国境・川・湖
    pub world: Option<String>,
    /// 細かい海岸線
    pub coast: Option<String>,
    /// 建物。先に書いた束から順に探し、在ったタイルだけを使う（軽い束・直し・元の順）
    pub buildings: Vec<String>,
    /// 寄った時の地名（引いた時の地名は world が持つ）
    pub places: Option<String>,
    /// 言語ごとの地名の表を並べた所（<言語>.json）
    pub words: Option<String>,
    /// 引いた時に見せる衛星の絵（WebP）。無ければ地図のまま
    pub satellite: Option<String>,
    /// 取りに行った物を控えるフォルダ。None＝控えない
    pub keep: Option<Kept>,
}
#[derive(Clone)]
pub struct Kept {
    pub dir: String,
    /// 上限（バイト）
    pub most: u64,
    /// 通信をしない（控えに在る物だけで描く）
    pub alone: bool,
    /// 選んで保存した範囲を置くフォルダ（端末が勝手に消さない所）
    pub saved: Option<String>,
}
pub struct Data {
    map: Vectors,
    patch: Option<Vectors>,
    /// 今の版と、保存した範囲が持つ前の版。祖先からの差で書かれている＝1 つの版だけで読み切る
    dem: Vec<(Bundle, Lru<DemTile>)>,
    world: Option<Vectors>,
    coast: Option<Vectors>,
    blocks: Vec<Bundle>,
    places: Option<Bundle>,
    satellite: Option<(Bundle, Lru<Pixmap>)>,
    words: Option<String>,
    pub keep: Option<Arc<Keep>>,
    pub attribution: Vec<String>,
    /// 読めなかった束とそのわけ（地図の束だけは必須）
    pub problems: Vec<String>,
}
impl Data {
    pub fn open(s: &Sources) -> Res<Data> {
        let keep = s.keep.as_ref().map(|k| Keep::open(&k.dir, k.most, k.alone, k.saved.as_ref().map(|d| Keep::saved(&crate::save::bytes(d)))));
        let keep = keep.as_ref();
        let mut problems = vec![];
        let mut note = |e: String| problems.push(e);
        let map = Vectors::open(&s.map, 40, keep)?;
        let patch = s.patch.as_ref().and_then(|u| Vectors::open(u, 24, keep).map_err(&mut note).ok());
        let dem = s.dem.as_ref().and_then(|u| Bundle::open(u, "raster-dem", keep).map_err(&mut note).ok());
        let mut dem: Vec<Bundle> = dem.into_iter().collect();
        if let Some(d) = dem.first_mut() {
            let older = std::mem::take(&mut d.older);
            dem.extend(older);
        }
        let dem: Vec<_> = dem.into_iter().map(|b| (b, Lru::new(48))).collect();
        let world = s.world.as_ref().and_then(|u| Vectors::open(u, 24, keep).map_err(&mut note).ok());
        let coast = s.coast.as_ref().and_then(|u| Vectors::open(u, 40, keep).map_err(&mut note).ok());
        let blocks: Vec<Bundle> = s.buildings.iter().filter_map(|u| Bundle::open(u, "vector", keep).map_err(&mut note).ok()).collect();
        let places = s.places.as_ref().and_then(|u| Bundle::open(u, "vector", keep).map_err(&mut note).ok());
        let satellite = s.satellite.as_ref().and_then(|u| Bundle::open(u, "raster", keep).map_err(&mut note).ok()).map(|b| (b, Lru::new(32)));
        let mut attribution: Vec<String> = vec![];
        for b in [Some(&map.bundle), dem.first().map(|d| &d.0), world.as_ref().map(|v| &v.bundle), coast.as_ref().map(|v| &v.bundle)].into_iter().flatten().chain(&blocks).chain(&places).chain(satellite.as_ref().map(|s| &s.0)) {
            // 1 つの文に何件も並ぶ。同じ物は 1 度だけ（sources.ts の credits と同じ）
            for a in b.attribution().split(['·', '\n']).map(str::trim) {
                if !a.is_empty() && !attribution.iter().any(|o| o == a) {
                    attribution.push(a.into());
                }
            }
        }
        Ok(Data { map, patch, dem, world, coast, blocks, places, satellite, words: s.words.clone(), keep: keep.cloned(), attribution, problems })
    }
    pub fn has_satellite(&self) -> bool {
        self.satellite.is_some()
    }
    /// 衛星の絵を size 画素の 1 枚に組む（濃さを掛けた RGBA）。束の 1 枚は小さいので、細かい段の子を並べる。陸の外は透明・何も無ければ None
    pub fn photo(&self, id: Id, size: u32) -> Option<Vec<u8>> {
        let (bundle, tiles) = self.satellite.as_ref()?;
        let width = bundle.width().max(1);
        let most = *bundle.orders.last()?;
        let k = most.min(id.order + (size as f64 / width as f64).log2().round().max(0.0) as u32);
        let read = |id: Id| tiles.get(id, || bundle.tile(id)?.map(|b| picture(&b)).transpose());
        let m = 1u32 << k.saturating_sub(id.order);
        let (_, ix, iy) = id.cell();
        // [元の絵, その中で使う範囲の始まり（割合）と幅, 置く所]
        let piece = |i: u32| {
            let (u, v) = (i % m, i / m);
            let face = id.cell().0;
            let t = if k >= id.order { Id::of(k, face, ix * m + u, iy * m + v) } else { id.up(id.order - k) };
            // 読めなければ、粗い段の同じ所を引き伸ばして埋める
            for d in 0..=k {
                match read(t.up(d)) {
                    Ok(p) => return p.map(|p| (p, t, d, u, v)),
                    Err(e) => log::warn!("satellite: {e}"),
                }
            }
            None
        };
        let got: Vec<_> = std::thread::scope(|s| {
            let all: Vec<_> = (0..m * m).map(|i| s.spawn(move || piece(i))).collect();
            all.into_iter().filter_map(|t| t.join().ok().flatten()).collect()
        });
        if got.is_empty() {
            return None;
        }
        let mut out = Pixmap::new(size, size)?;
        let s = size as f64 / m as f64;
        for (p, t, d, u, v) in got {
            // 置く絵の段から見た、この 1 枚の大きさと場所
            let from = t.up(d);
            let n = (1u64 << (id.order.max(k) - from.order)) as f64;
            let (_, fx, fy) = from.cell();
            let (x, y) = if k >= id.order { ((ix * m + u) as f64, (iy * m + v) as f64) } else { (ix as f64, iy as f64) };
            let wide = s * n;
            let (left, top) = (u as f64 * s, v as f64 * s);
            let at = (left - (x - fx as f64 * n) * s, top - (y - fy as f64 * n) * s);
            let k = (wide / p.width() as f64) as f32;
            let paint = Paint {
                shader: Pattern::new(p.as_ref().as_ref(), SpreadMode::Pad, if k == 1.0 { FilterQuality::Nearest } else { FilterQuality::Bilinear }, 1.0, Transform::from_row(k, 0.0, 0.0, k, at.0 as f32, at.1 as f32)),
                blend_mode: BlendMode::Source,
                anti_alias: false,
                ..Default::default()
            };
            if let Some(r) = Rect::from_xywh(left as f32, top as f32, s as f32, s as f32) {
                out.fill_rect(r, &paint, Transform::identity(), None);
            }
        }
        Some(out.take())
    }
    /// 地名の束が持つ段と、引いた時の地名（段 0）が在るか
    pub fn place_orders(&self) -> (Vec<u32>, bool) {
        (self.places.as_ref().map_or(vec![], |b| b.orders.clone()), self.world.as_ref().is_some_and(|w| w.bundle.orders.contains(&0)))
    }
    pub fn places(&self, id: Id, lang: &str) -> Res<Vec<Place>> {
        let mut out = vec![];
        for b in self.places.iter().chain(self.world.as_ref().map(|w| &w.bundle).filter(|_| id.order == 0)).filter(|b| b.orders.contains(&id.order)) {
            if let Some(t) = b.tile(id)? {
                out.extend(decode_places(&t, lang)?);
            }
        }
        Ok(out)
    }
    /// 線の名前を読む段（無ければ、それより粗い一番近い段）
    pub fn named_order(&self, zoom: f64) -> Option<u32> {
        let want = style().street_orders.iter().rev().find(|o| zoom >= o.0)?.1;
        self.map.orders(want).next()
    }
    /// 名前を持つ線。直しではなく元の束から＝直しは形だけを替える
    pub fn named(&self, id: Id, lang: &str) -> Res<Vec<NamedLine>> {
        self.map.bundle.tile(id)?.map_or(Ok(vec![]), |t| decode_named(&t, lang))
    }
    /// 言語ごとの地名の表。無い言語は None
    pub fn words(&self, lang: &str) -> Res<Option<Words>> {
        let Some(at) = self.words.as_ref().filter(|_| WORDED.contains(&lang)) else { return Ok(None) };
        Words::read(&crate::bundle::whole(at, &format!("{lang}.json"), self.keep.as_ref())?).map(Some)
    }
    /// 建物を持つ段
    pub fn block_order(&self) -> Option<u32> {
        self.blocks.iter().filter_map(|b| b.orders.last().copied()).max()
    }
    /// 読めない束は飛ばして次を見る。fine＝軽い束（2 つ以上在る時の先頭）を後回しにする＝升で作った箱の、縁のぎざぎざを近くで見せない
    pub fn blocks(&self, id: Id, fine: bool, props: bool) -> Res<Option<Blocks>> {
        let mut bad = None;
        let light = (fine && self.blocks.len() > 1) as usize;
        for b in self.blocks[light..].iter().chain(&self.blocks[..light]).filter(|b| b.orders.contains(&id.order)) {
            match b.tile(id).and_then(|t| t.map(|t| decode_blocks(&t, props)).transpose()) {
                Ok(None) => {}
                Ok(mut t) => {
                    // 出どころの符号に、目録が持つ名前とライセンスを添える
                    let notes = &b.catalog["sources"];
                    for p in t.iter_mut().flat_map(|t| t.prisms.iter_mut().map(|p| &mut p.props).chain(t.meshes.iter_mut().map(|m| &mut m.props))) {
                        let Some(note) = p.iter().find(|p| p.0 == "source").and_then(|p| notes.get(&p.1)) else { continue };
                        for (k, name) in [("name", "source_name"), ("license", "source_license")] {
                            p.extend(note[k].as_str().map(|v| (name.to_string(), v.to_string())));
                        }
                    }
                    return Ok(t);
                }
                Err(e) => bad = Some(e),
            }
        }
        bad.map_or(Ok(None), Err)
    }
    /// 地図の層。道は一番細かいタイルだけから、面は持っているタイルが見つかるまで粗い段へさかのぼる
    pub fn layers(&self, id: Id) -> Res<Layers> {
        let mut out = Layers::new();
        let mut first = true;
        for k in self.map.orders(id.order) {
            let Some(t) = self.map.tile(id.up(id.order - k))? else { continue };
            for (name, data) in t.iter() {
                if !out.contains_key(name) && (first || name != "roads") {
                    out.insert(name.clone(), Found { order: k, data: data.clone() });
                }
            }
            if first
                && let Some(p) = self.patch.as_ref().filter(|p| p.bundle.orders.contains(&k))
                && let Some(t) = p.tile(id.up(id.order - k))?
            {
                for (name, data) in t.iter() {
                    out.insert(name.clone(), Found { order: k, data: data.clone() });
                }
            }
            first = false;
            if out.contains_key("earth") {
                break;
            }
        }
        // 細かい陸：海岸から離れた所には無い。読めなくても地図は出す
        if let Some(c) = &self.coast {
            for k in c.orders(id.order) {
                if let Some(e) = c.tile(id.up(id.order - k)).ok().flatten().and_then(|t| t.get("earth").cloned()) {
                    out.insert("earth".into(), Found { order: k, data: e });
                    break;
                }
            }
        }
        // 国境・川・湖：一番細かい段だけを見る
        if let Some(w) = &self.world
            && let Some(k) = w.orders(id.order).next().filter(|&k| k > 0)
            && let Some(t) = w.tile(id.up(id.order - k))?
        {
            for (name, data) in t.iter() {
                out.insert(name.clone(), Found { order: k, data: data.clone() });
            }
        }
        Ok(out)
    }
    /// 標高のタイル（hpxd＝祖先からの差をほどく）
    fn dem(&self, at: &(Bundle, Lru<DemTile>), id: Id) -> Res<Option<Arc<DemTile>>> {
        let b = &at.0;
        at.1.get(id, || {
            let Some(mut bytes) = b.tile(id)? else { return Ok(None) };
            if !bytes.starts_with(b"HD") {
                bytes = inflate(&bytes)?;
            }
            let head = hpxd::header(&bytes)?;
            let pred = if id.order <= b.root || id.order < head.gap {
                None
            } else {
                let anc = self.dem(at, id.up(head.gap))?.filter(|a| a.w == head.w);
                anc.map(|a| hpxd::predict(&a.h, id.npix % (1 << (2 * head.gap)), &head))
            };
            Ok(Some(DemTile { w: head.w, h: hpxd::decode(&bytes, &head, pred.as_deref())? }))
        })
    }
    pub fn heights(&self, id: Id) -> Res<Heights> {
        let mut bad = None;
        for b in &self.dem {
            match self.heights_in(b, id) {
                Ok(h) => return Ok(h),
                Err(e) => bad = bad.or(Some(e)),
            }
        }
        bad.map_or(Ok(Heights { t: None, s: 1.0, ox: 0.0, oy: 0.0, around: Default::default() }), Err)
    }
    fn heights_in(&self, b: &(Bundle, Lru<DemTile>), id: Id) -> Res<Heights> {
        {
            for &k in b.0.orders.iter().rev().filter(|&&k| k <= id.order) {
                let d = id.order - k;
                let Some(t) = self.dem(b, id.up(d))? else { continue };
                let (_, x, y) = id.cell();
                let (face, bx, by) = id.up(d).cell();
                let mut h = Heights { s: 1.0 / (1u64 << d) as f64, ox: 0.0, oy: 0.0, t: Some(t), around: Default::default() };
                let m = 1u32 << d;
                let (cx, cy) = (x % m, y % m);
                (h.ox, h.oy) = (cx as f64 * h.s, cy as f64 * h.s);
                // 引き伸ばす窓がタイルの縁に掛かる時だけ、同じ面の隣のタイル（縁の画素を滑らかにつなぐ）
                if d > 0 {
                    let n = 1i64 << k;
                    for dy in -1i64..=1 {
                        for dx in -1i64..=1 {
                            let need = |i: u32, e: i64| e == 0 || (e < 0 && i == 0) || (e > 0 && i == m - 1);
                            let (nx, ny) = (bx as i64 + dx, by as i64 + dy);
                            if (dx == 0 && dy == 0) || !need(cx, dx) || !need(cy, dy) || nx < 0 || ny < 0 || nx >= n || ny >= n {
                                continue;
                            }
                            h.around[((dy + 1) * 3 + dx + 1) as usize] = self.dem(b, Id::of(k, face, nx as u32, ny as u32)).ok().flatten();
                        }
                    }
                }
                return Ok(h);
            }
        }
        Ok(Heights { t: None, s: 1.0, ox: 0.0, oy: 0.0, around: Default::default() })
    }
}
/// 標高のタイルの、ある子孫のタイルの窓。(u, v)＝そのタイルの中の 0〜1（少しはみ出してもよい）
pub struct Heights {
    t: Option<Arc<DemTile>>,
    s: f64,
    ox: f64,
    oy: f64,
    around: [Option<Arc<DemTile>>; 9],
}
impl Heights {
    /// この窓に入る標高の画素の数（1 辺）
    pub fn pixels(&self) -> f64 {
        self.t.as_ref().map_or(0.0, |t| t.w as f64 * self.s)
    }
    /// 標高を持つ範囲へ丸めた座標（タイルの縁では外側を持たない）
    pub fn clamp(&self, u: f64) -> f64 {
        match &self.t {
            Some(t) if self.s == 1.0 => ((u * t.w as f64 - 0.5).clamp(0.0, t.w as f64 - 1.0) + 0.5) / t.w as f64,
            _ => u,
        }
    }
    /// 束の段そのもの＝双一次。引き伸ばす時＝2 次の B スプライン。値の無い所は 0
    pub fn at(&self, u: f64, v: f64) -> f64 {
        let Some(t) = &self.t else { return 0.0 };
        let w = t.w as f64;
        let (x, y) = ((self.ox + u * self.s) * w - 0.5, (self.oy + v * self.s) * w - 0.5);
        if self.s < 1.0 {
            let (i, j) = ((x + 0.5).floor(), (y + 0.5).floor());
            let k = |f: f64| [(0.5 - f).powi(2) / 2.0, 0.75 - f * f, (0.5 + f).powi(2) / 2.0];
            let (p, q) = (k(x - i), k(y - j));
            let mut sum = 0.0;
            for (r, q) in q.iter().enumerate() {
                for (c, p) in p.iter().enumerate() {
                    sum += p * q * self.pixel(t, i as i64 + c as i64 - 1, j as i64 + r as i64 - 1);
                }
            }
            return sum;
        }
        let (cx, cy) = (x.clamp(0.0, w - 1.0), y.clamp(0.0, w - 1.0));
        let (i, j) = (cx.floor().min(w - 2.0), cy.floor().min(w - 2.0));
        let (fx, fy) = (cx - i, cy - j);
        let (i, j) = (i as i64, j as i64);
        let p = |a, b| self.pixel(t, i + a, j + b);
        (p(0, 0) * (1.0 - fx) + p(1, 0) * fx) * (1.0 - fy) + (p(0, 1) * (1.0 - fx) + p(1, 1) * fx) * fy
    }
    fn pixel(&self, t: &DemTile, i: i64, j: i64) -> f64 {
        let w = t.w as i64;
        let side = |i: i64| (i >= w) as i64 - (i < 0) as i64;
        let (dx, dy) = (side(i), side(j));
        let v = match &self.around[((dy + 1) * 3 + dx + 1) as usize] {
            Some(n) if n.w == t.w => n.h[((j - dy * w) * w + i - dx * w) as usize],
            _ => t.h[(j.clamp(0, w - 1) * w + i.clamp(0, w - 1)) as usize],
        };
        if v.is_nan() { 0.0 } else { v as f64 }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    /// 見本の衛星の絵：陸に色が付き、海は透ける。隣の段を並べた物と、引き伸ばした物が同じ所に在る
    #[test]
    fn satellite_pictures_are_put_together() {
        let at = |n: &str| format!("{}/../../v3/public/demo/{n}", env!("CARGO_MANIFEST_DIR"));
        let data = Data::open(&Sources { map: at("map"), satellite: Some(at("satellite")), ..Default::default() }).unwrap();
        assert!(data.has_satellite() && data.problems.is_empty(), "{:?}", data.problems);
        let (b, _) = data.satellite.as_ref().unwrap();
        picture(&b.tile(Id::new(0, 4)).unwrap().unwrap()).unwrap();
        // 大陸の中と、太平洋の真ん中
        let px = |order: u32, lon: f64, lat: f64| {
            let (f, x, y) = crate::math::lon_lat_to_xyf(lon, lat);
            let n = (1u32 << order) as f64;
            let p = data.photo(Id::of(order, f, (x * n) as u32, (y * n) as u32), 512)?;
            let i = (((y * n).fract() * 512.0) as usize * 512 + ((x * n).fract() * 512.0) as usize) * 4;
            Some([p[i], p[i + 1], p[i + 2], p[i + 3]])
        };
        let all: Vec<_> = [0, 1, 2, 4, 6].iter().map(|&o| px(o, 100.0, 40.0).unwrap()).collect();
        println!("{all:?}");
        assert!(all.iter().all(|c| c[3] > 200 && c[0].abs_diff(all[0][0]) < 40), "{all:?}");
        assert!(px(2, -150.0, 20.0).is_none_or(|c| c[3] < 50));
    }
    /// 配信の束は WebP（圧縮で少し色がずれる。透けも持つ）
    #[test]
    fn webp_is_read() {
        let h = "524946466200000057454250565038580a000000100000000f00000f0000414c504812000000010f30ff1111422c98cc5fba3b8388fe872e565038202a0000003001009d012a1000100001402625a000037000fef71bffff6d679fffe7603fef37fffd26afffa3d00000";
        let b: Vec<u8> = (0..h.len() / 2).map(|i| u8::from_str_radix(&h[i * 2..i * 2 + 2], 16).unwrap()).collect();
        let p = picture(&b).unwrap();
        let (a, c) = (p.pixel(2, 8).unwrap(), p.pixel(13, 8).unwrap());
        assert!(p.width() == 16 && a.alpha() == 0 && c.alpha() == 255);
        assert!(c.red().abs_diff(200) < 12 && c.green().abs_diff(100) < 12 && c.blue().abs_diff(40) < 12, "{c:?}");
    }
}
