//! 束を「この番地のタイル」に要る形で渡す：地図の層と標高（v3/src/data.ts から）。
use crate::bundle::{Bundle, Res, err, inflate};
use crate::hpxd;
use crate::math::Id;
use geo_types::{Geometry, LineString};
use std::collections::HashMap;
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
    fn open(at: &str, keep: usize) -> Res<Vectors> {
        Ok(Vectors { bundle: Bundle::open(at, "vector")?, tiles: Lru::new(keep) })
    }
    fn tile(&self, id: Id) -> Res<Option<Arc<Tile>>> {
        self.tiles.get(id, || self.bundle.tile(id)?.map(|b| decode(&b)).transpose())
    }
    /// order 以下で束が持つ段（細かい順）
    fn orders(&self, order: u32) -> impl Iterator<Item = u32> + '_ {
        self.bundle.orders.iter().rev().copied().filter(move |&k| k <= order)
    }
}
/// タイル（MLT）→ 層。3D の建物の層は、この試作ではまだ読まない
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
}
pub struct Data {
    map: Vectors,
    patch: Option<Vectors>,
    dem: Option<Bundle>,
    dems: Lru<DemTile>,
    world: Option<Vectors>,
    coast: Option<Vectors>,
    pub attribution: Vec<String>,
    /// 読めなかった束とそのわけ（地図の束だけは必須）
    pub problems: Vec<String>,
}
impl Data {
    pub fn open(s: &Sources) -> Res<Data> {
        let mut problems = vec![];
        let mut note = |e: String| problems.push(e);
        let map = Vectors::open(&s.map, 40)?;
        let patch = s.patch.as_ref().and_then(|u| Vectors::open(u, 24).map_err(&mut note).ok());
        let dem = s.dem.as_ref().and_then(|u| Bundle::open(u, "raster-dem").map_err(&mut note).ok());
        let world = s.world.as_ref().and_then(|u| Vectors::open(u, 24).map_err(&mut note).ok());
        let coast = s.coast.as_ref().and_then(|u| Vectors::open(u, 40).map_err(&mut note).ok());
        let mut attribution: Vec<String> = vec![];
        for b in [Some(&map.bundle), dem.as_ref(), world.as_ref().map(|v| &v.bundle), coast.as_ref().map(|v| &v.bundle)].into_iter().flatten() {
            let a = b.attribution().to_string();
            if !a.is_empty() && !attribution.contains(&a) {
                attribution.push(a);
            }
        }
        Ok(Data { map, patch, dem, dems: Lru::new(48), world, coast, attribution, problems })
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
    fn dem(&self, b: &Bundle, id: Id) -> Res<Option<Arc<DemTile>>> {
        self.dems.get(id, || {
            let Some(mut bytes) = b.tile(id)? else { return Ok(None) };
            if !bytes.starts_with(b"HD") {
                bytes = inflate(&bytes)?;
            }
            let head = hpxd::header(&bytes)?;
            let pred = if id.order <= b.root || id.order < head.gap {
                None
            } else {
                let anc = self.dem(b, id.up(head.gap))?.filter(|a| a.w == head.w);
                anc.map(|a| hpxd::predict(&a.h, id.npix % (1 << (2 * head.gap)), &head))
            };
            Ok(Some(DemTile { w: head.w, h: hpxd::decode(&bytes, &head, pred.as_deref())? }))
        })
    }
    pub fn heights(&self, id: Id) -> Res<Heights> {
        if let Some(b) = &self.dem {
            for &k in b.orders.iter().rev().filter(|&&k| k <= id.order) {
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
