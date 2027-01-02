//! 地面の 1 枚：標高に沿った格子と、そこへ貼る地図の絵を作る（v3/src/ground.ts から）。
use crate::bundle::Res;
use crate::camera::meters_per_pixel;
use crate::data::{Data, Feature, Found, Heights, Layers, Shape};
use crate::lines::{self, Lines};
use crate::math::*;
use crate::style::{Rgb, at, style};
use tiny_skia::{FillRule, LineCap, LineJoin, Mask, Paint, Path, PathBuilder, Pixmap, Stroke, Transform};

/// 絵の 1 辺（画素）と、格子の分割
pub const TEX: usize = 512;
pub const GRID: usize = 64;
#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub struct Vertex {
    /// タイルの中心から（m）
    pub pos: [f32; 3],
    uv: [u16; 2],
    height: f32,
}
pub struct Ground {
    pub vertices: Vec<Vertex>,
    pub lines: Lines,
    /// RGBA の絵。大きい方から 1 画素まで
    pub picture: Vec<Vec<u8>>,
    /// 衛星の絵（引いた段だけ）
    pub photo: Option<Vec<Vec<u8>>>,
    /// 傾きの絵の 1 辺と、half float の組
    pub slope: (usize, Vec<u16>),
    /// 格子の高さ（m・(GRID+1)²・行＝v）
    pub heights: Vec<f32>,
    pub range: (f64, f64),
}
/// 道を、線としてではなく地面の絵に描き込むか。Most＝高速道路と境の他は
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Bake {
    Off,
    Most,
    All,
}
/// 衛星の絵が地図へ溶ける zoom（v3 の style.ts の SATELLITE.fade）
pub const SATELLITE: [f64; 2] = [6.0, 7.2];
pub fn build(data: &Data, id: Id, dpr: f64, bake: Bake) -> Res<Ground> {
    std::thread::scope(|s| {
        // 地図のタイルと同時に取る
        let photo = (data.has_satellite() && (id.order == 0 || tile_zoom(id.order - 1, dpr) < SATELLITE[1] + 0.35)).then(|| s.spawn(|| data.photo(id, TEX as u32).map(|p| mips(vec![p]))));
        let mut g = plain(data, id, dpr, bake)?;
        g.photo = photo.and_then(|p| p.join().ok().flatten());
        Ok(g)
    })
}
fn plain(data: &Data, id: Id, dpr: f64, bake: Bake) -> Res<Ground> {
    let layers = data.layers(id)?;
    let dem = data.heights(id)?;
    let land = land_mask(layers.get("earth"), id);
    let n = GRID + 1;
    // 海の上は 0 m（深さは色だけで見せる）。陸は海面より低くてもそのまま
    let raw: Vec<f64> = (0..n * n).map(|i| dem.at((i % n) as f64 / GRID as f64, (i / n) as f64 / GRID as f64)).collect();
    let heights: Vec<f32> = raw.iter().zip(&land).map(|(&h, &l)| if h < 0.0 && !l { 0.0 } else { h as f32 }).collect();
    let range = heights.iter().fold((f64::MAX, f64::MIN), |(a, b), &h| (a.min(h as f64), b.max(h as f64)));
    let vertices = mesh(id, &heights, &raw);
    let lines = lines::build(&[layers.get("roads"), layers.get("lines")], id, dpr, &vertices, bake);
    Ok(Ground { lines, picture: mips((0..if bake != Bake::Off { DRAWN + 1 } else { 1 }).map(|l| paint(&layers, id, dpr, if l < DRAWN { bake } else { Bake::Off }, l)).collect()), photo: None, slope: slope(&dem, id), vertices, heights, range })
}
fn land_mask(earth: Option<&Found>, id: Id) -> Vec<bool> {
    let n = GRID + 1;
    let Some(earth) = earth else { return vec![false; n * n] };
    let mut m = Mask::new(n as u32, n as u32).unwrap();
    let w = Window::new(id, earth.order, GRID as f64, 0.5);
    for f in earth.data.iter().filter(|f| f.shape == Shape::Area && w.sees(f)) {
        if let Some(p) = w.areas(std::iter::once(f)) {
            m.fill_path(&p, FillRule::EvenOdd, true, Transform::identity());
        }
    }
    m.data().iter().map(|&a| a > 127).collect()
}

/// 格子の 4 つの縁：始まり (列, 行) と進む向き
const EDGES: [[i32; 4]; 4] = {
    let g = GRID as i32;
    [[0, 0, 1, 0], [g, 0, 0, 1], [g, g, -1, 0], [0, g, 0, -1]]
};
/// 格子の頂点。縁には、隣の段との隙間を塞ぐ裾を下ろす
fn mesh(id: Id, heights: &[f32], dem: &[f64]) -> Vec<Vertex> {
    let n = GRID + 1;
    let center = id.center();
    let skirt = tile_side(id.order) / GRID as f64 * 1.5 + 5.0;
    let g = GRID as f64;
    // 経緯度は裾と共に使う
    let places: Vec<(f64, f64)> = (0..n * n).map(|i| id.lon_lat((i % n) as f64 / g, (i / n) as f64 / g)).collect();
    let put = |i: usize, drop: f64| {
        let (lon, lat) = places[i];
        let p = sub(ecef(lon, lat, heights[i] as f64 - drop), center);
        let uv = |k: usize| (k as f64 / g * 65535.0).round() as u16;
        Vertex { pos: p.map(|v| v as f32), uv: [uv(i % n), uv(i / n)], height: dem[i] as f32 }
    };
    let rim = EDGES.iter().flat_map(|&[c, r, dc, dr]| (0..n as i32).map(move |i| (r + dr * i) as usize * n + (c + dc * i) as usize));
    (0..n * n).map(|i| put(i, 0.0)).chain(rim.map(|i| put(i, skirt))).collect()
}
/// 全部のタイルで同じ添字
pub fn grid_indices() -> Vec<u16> {
    let n = GRID + 1;
    let mut out = Vec::with_capacity(GRID * GRID * 6 + GRID * 24);
    for r in 0..GRID {
        for c in 0..GRID {
            let a = r * n + c;
            out.extend([a, a + 1, a + n, a + 1, a + n + 1, a + n].map(|i| i as u16));
        }
    }
    for (e, &[c, r, dc, dr]) in EDGES.iter().enumerate() {
        for i in 0..GRID as i32 {
            let at = |i: i32| (r + dr * i) as usize * n + (c + dc * i) as usize;
            let (a, b, s) = (at(i), at(i + 1), n * n + e * n + i as usize);
            out.extend([a, s, b, b, s, s + 1].map(|i| i as u16));
        }
    }
    out
}

/// 祖先のタイルの座標（0〜1）→ この絵の画素
#[derive(Clone, Copy)]
pub struct Window {
    pub s: f64,
    pub x: f64,
    pub y: f64,
    /// この絵が占める範囲（祖先の座標・縁に少し余り）
    bounds: [f64; 4],
}
impl Window {
    pub fn new(id: Id, from: u32, size: f64, pad: f64) -> Window {
        let n = (1u64 << (id.order - from)) as f64;
        let (_, x, y) = id.cell();
        let m = (1u32 << (id.order - from)) - 1;
        let (ix, iy) = ((x & m) as f64, (y & m) as f64);
        let e = 24.0 / size;
        Window { s: size * n, x: pad - ix * size, y: pad - iy * size, bounds: [(ix - e) / n, (iy - e) / n, (ix + 1.0 + e) / n, (iy + 1.0 + e) / n] }
    }
    pub fn sees(&self, f: &Feature) -> bool {
        let (a, b) = (f.bounds.map(|v| v as f64), self.bounds);
        a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1]
    }
    /// 面の形。窓の外は先に切り落とす（粗い祖先の大きな面を、そのまま塗り手に渡さない）
    fn areas<'a>(&self, fs: impl Iterator<Item = &'a Feature>) -> Option<Path> {
        let mut pb = PathBuilder::new();
        let (mut a, mut b): (Vec<[f64; 2]>, Vec<[f64; 2]>) = (vec![], vec![]);
        for f in fs {
            for p in &f.parts {
                a.clear();
                a.extend(p.iter().map(|q| [q[0] as f64, q[1] as f64]));
                for (axis, limit, sign) in [(0, self.bounds[0], 1.0), (0, self.bounds[2], -1.0), (1, self.bounds[1], 1.0), (1, self.bounds[3], -1.0)] {
                    b.clear();
                    let Some(mut q) = a.last().copied() else { break };
                    for &r in &a {
                        let (dq, dr) = ((q[axis] - limit) * sign, (r[axis] - limit) * sign);
                        if (dq < 0.0) != (dr < 0.0) {
                            let t = dq / (dq - dr);
                            b.push([q[0] + (r[0] - q[0]) * t, q[1] + (r[1] - q[1]) * t]);
                        }
                        if dr >= 0.0 {
                            b.push(r);
                        }
                        q = r;
                    }
                    std::mem::swap(&mut a, &mut b);
                }
                if a.len() > 2 {
                    for (i, q) in a.iter().enumerate() {
                        let (x, y) = ((q[0] * self.s + self.x) as f32, (q[1] * self.s + self.y) as f32);
                        if i == 0 { pb.move_to(x, y) } else { pb.line_to(x, y) }
                    }
                    pb.close();
                }
            }
        }
        pb.finish()
    }
}
/// 絵の 1 画素＝画面の 1 画素になる zoom
pub fn tile_zoom(order: u32, dpr: f64) -> f64 {
    (meters_per_pixel(0.0) / (tile_side(order) / TEX as f64 * dpr)).log2()
}
fn ink(c: Rgb, a: f64) -> Paint<'static> {
    let mut p = Paint { anti_alias: true, ..Default::default() };
    p.set_color_rgba8(c[0], c[1], c[2], (a * 255.0).round() as u8);
    p
}
/// 縮めた絵も、この段までは描き直す。縮めるだけだと線も細るが、描き直せば、その段の zoom の太さになる＝隣の粗いタイルと太さがそろう。次の段からは道の無い絵＝遠くの道は、この色へ溶ける
pub(crate) const DRAWN: u32 = 4;
/// ペン先：丸い点が、地面の上で丸くなる形（升の歪みの逆）
pub(crate) fn pen(id: Id) -> Transform {
    let side = tile_side(id.order);
    let [a, b, c, d] = jacobian(id, 0.5, 0.5).map(|v| v / side);
    let det = a * d - b * c;
    Transform::from_row((d / det) as f32, (-b / det) as f32, (-c / det) as f32, (a / det) as f32, 0.0, 0.0)
}
/// 海 → 陸 → 緑 → 川 → 水（道は lines。標高の色と陰影は描く時に掛ける）
fn paint(layers: &Layers, id: Id, dpr: f64, bake: Bake, level: u32) -> Vec<u8> {
    let st = style();
    let z = tile_zoom(id.order, dpr) - level as f64;
    let tex = TEX >> level;
    let mut map = Pixmap::new(tex as u32, tex as u32).unwrap();
    map.fill(tiny_skia::Color::from_rgba8(st.water[0], st.water[1], st.water[2], 255));
    let same = Transform::identity();
    let each = |name: &str, shape: Shape| {
        layers.get(name).into_iter().flat_map(move |l| {
            let w = Window::new(id, l.order, tex as f64, 0.0);
            l.data.iter().filter(move |f| f.shape == shape && w.sees(f)).map(move |f| (f, w))
        })
    };
    if let Some(l) = layers.get("earth") {
        let w = Window::new(id, l.order, tex as f64, 0.0);
        if let Some(p) = w.areas(l.data.iter().filter(|f| f.shape == Shape::Area && w.sees(f))) {
            map.fill_path(&p, &ink(st.land, 1.0), FillRule::EvenOdd, same, None);
            let mut clip = None;
            for (f, w) in each("landuse", Shape::Area) {
                let Some(q) = w.areas(std::iter::once(f)) else { continue };
                let clip = clip.get_or_insert_with(|| {
                    let mut m = Mask::new(tex as u32, tex as u32).unwrap();
                    m.fill_path(&p, FillRule::EvenOdd, true, same);
                    m
                });
                let a = if f.kind == "forest" { 1.0 } else { st.small[(id.order.saturating_sub(level + st.small_order) as usize).min(2)] };
                let c = st.green.get(&f.kind).unwrap_or(&st.green["grass"]);
                map.fill_path(&q, &ink(*c, a), FillRule::EvenOdd, same, Some(clip));
            }
        }
    }
    // 川：太さを地面の上で同じにする＝形は絵の座標のまま、ペン先だけ升の歪みの逆に変える
    let pen = pen(id);
    if let Some(back) = pen.invert() {
        for (f, w) in each("water", Shape::Line) {
            let Some(r) = st.rivers.get(&f.kind).filter(|r| z >= r.from - 0.5) else { continue };
            let mut pb = PathBuilder::new();
            for p in &f.parts {
                for (i, q) in p.iter().enumerate() {
                    let (x, y) = ((q[0] as f64 * w.s + w.x) as f32, (q[1] as f64 * w.s + w.y) as f32);
                    if i == 0 { pb.move_to(x, y) } else { pb.line_to(x, y) }
                }
            }
            if let Some(p) = pb.finish().and_then(|p| p.transform(back)) {
                let stroke = Stroke { width: (at(&r.width, z) * dpr) as f32, line_cap: LineCap::Round, line_join: LineJoin::Round, ..Default::default() };
                map.stroke_path(&p, &ink(st.river, 1.0), &stroke, pen, None);
            }
        }
    }
    for (f, w) in each("water", Shape::Area) {
        if let Some(p) = w.areas(std::iter::once(f)) {
            map.fill_path(&p, &ink(st.water, 1.0), FillRule::EvenOdd, same, None);
        }
    }
    // 湖は引いた絵だけ（寄れば地図の束の水が細かい）
    if z < st.lakes_to {
        for (f, w) in each("lakes", Shape::Area).filter(|(f, _)| z >= f.minzoom - 1.2) {
            if let Some(p) = w.areas(std::iter::once(f)) {
                let c = if f.kind == "island" { st.land } else { st.water };
                map.fill_path(&p, &ink(c, 1.0), FillRule::EvenOdd, same, None);
            }
        }
    }
    // 透け具合の列＝描き込んだ道の印（75 %）。傾けた画面の遠くで、そこだけまわりの色へ溶かす（ground.wgsl）
    let mut soft = (bake != Bake::Off).then(|| Pixmap::new(tex as u32, tex as u32).unwrap());
    if let Some(soft) = &mut soft {
        soft.fill(tiny_skia::Color::BLACK);
        paint_roads(&mut map, soft, layers, bake, id, z, tex, dpr, pen);
    }
    let mut out = map.take();
    if let Some(soft) = soft {
        out.chunks_exact_mut(4).zip(soft.data().chunks_exact(4)).for_each(|(o, s)| o[3] = 255 - s[0] / 4);
    }
    out
}
/// 絵は画面で 0.6〜1.2 倍に縮んで見える＝その分だけ太く描いておく
const BOLD: f64 = 1.15;
/// 細い道（歩道・路地・生活道路）は、線で描く時よりこれだけ寄ってから現れる＝傾けた時に遠くを埋めない
const LATE: f64 = 0.6;
/// 道を絵に描き込む（線で描く高速道路と境の他）。見せるのは注視点の近くだけ（粗いタイルの絵は引き伸ばされ、道が太って見える）＝遠くでは溶かす。縁を全部敷いてから、種類の低い順に中を塗る（描く順は gpu.rs の道と同じ）
fn paint_roads(map: &mut Pixmap, soft: &mut Pixmap, layers: &Layers, bake: Bake, id: Id, z: f64, tex: usize, dpr: f64, pen: Transform) {
    let Some(back) = pen.invert() else { return };
    let roads = &style().roads;
    // [普通の線, トンネル] を種類ごとに 1 つの形にまとめる＝交わる所を 2 度塗らない
    let mut paths: Vec<[PathBuilder; 2]> = roads.iter().map(|_| [PathBuilder::new(), PathBuilder::new()]).collect();
    for l in ["roads", "lines"].iter().filter_map(|n| layers.get(*n)) {
        let w = Window::new(id, l.order, tex as f64, 0.0);
        for f in l.data.iter().filter(|f| f.shape == Shape::Line && w.sees(f)) {
            let Some(k) = roads.iter().position(|r| r.takes(f)).filter(|&k| roads[k].baked(bake)) else { continue };
            if z < f.minzoom - 1.2 {
                continue;
            }
            let pb = &mut paths[k][f.tunnel as usize];
            for p in &f.parts {
                for (i, q) in p.iter().enumerate() {
                    let (x, y) = ((q[0] as f64 * w.s + w.x) as f32, (q[1] as f64 * w.s + w.y) as f32);
                    if i == 0 { pb.move_to(x, y) } else { pb.line_to(x, y) }
                }
            }
        }
    }
    let paths: Vec<[Option<Path>; 2]> = paths.into_iter().map(|p| p.map(|b| b.finish().and_then(|p| p.transform(back)))).collect();
    for edge in [true, false] {
        for (r, [open, tunnel]) in roads.iter().zip(&paths) {
            let z = if r.from >= 14.0 { z - LATE } else { z };
            let mut w = at(&r.width, z) * smoothstep(r.from - r.soft, r.from, z) * (1.0 - smoothstep(r.to, r.to + 1.0, z));
            let mut color = r.color;
            if edge {
                let (Some((c, add)), Some(from)) = (&r.edge, r.casing) else { continue };
                w = (w + at(add, z)) * smoothstep(from, from + 0.5, z);
                color = *c;
            }
            let w = (w * dpr * BOLD) as f32;
            if w < 0.05 {
                continue;
            }
            let stroke = Stroke { width: w, line_cap: LineCap::Round, line_join: LineJoin::Round, ..Default::default() };
            if let Some(p) = open {
                map.stroke_path(p, &ink(color, 1.0), &stroke, pen, None);
                soft.stroke_path(p, &ink([255u8; 3], 1.0), &stroke, pen, None);
            }
            // トンネル＝薄い点線
            if let Some(p) = tunnel.as_ref().filter(|_| !edge && z >= 13.0) {
                let dash = tiny_skia::StrokeDash::new(vec![w * 3.0, w * 2.0], 0.0);
                let stroke = Stroke { line_cap: LineCap::Butt, dash, ..stroke };
                map.stroke_path(p, &ink(color, 0.45), &stroke, pen, None);
                soft.stroke_path(p, &ink([255u8; 3], 1.0), &stroke, pen, None);
            }
        }
    }
}
/// 半分ずつ縮めた絵の列（描く側の仕事を減らすため、ここで作る）。out＝描いてある段
pub(crate) fn mips(mut out: Vec<Vec<u8>>) -> Vec<Vec<u8>> {
    let mut n = TEX >> (out.len() - 1);
    while n > 1 {
        let (src, m) = (out.last().unwrap(), n / 2);
        let mut dst = vec![0u8; m * m * 4];
        for (y, row) in dst.chunks_exact_mut(m * 4).enumerate() {
            let (a, b) = (&src[2 * y * n * 4..][..n * 4], &src[(2 * y + 1) * n * 4..][..n * 4]);
            for (x, px) in row.chunks_exact_mut(4).enumerate() {
                for (k, v) in px.iter_mut().enumerate() {
                    let i = x * 8 + k;
                    *v = ((a[i] as u16 + a[i + 4] as u16 + b[i] as u16 + b[i + 4] as u16 + 2) >> 2) as u8;
                }
            }
        }
        out.push(dst);
        n = m;
    }
    out
}
/// 標高の傾き（東・北へ 1 m ごとの上がり）。縁の外に 1 画素ずつ余分に持つ＝隣のタイルとつながる
fn slope(dem: &Heights, id: Id) -> (usize, Vec<u16>) {
    let n = ((dem.pixels() * 2.0).round() as usize).clamp(32, TEX / 2);
    let m = n + 2;
    let pos: Vec<f64> = (0..m).map(|i| (i as f64 - 0.5) / n as f64).collect();
    let h: Vec<f64> = (0..m * m).map(|i| dem.at(pos[i % m], pos[i / m])).collect();
    const B: usize = 8;
    let step = m.div_ceil(B);
    let mid = |c: usize| (((c as f64 + 0.5) * step as f64) / n as f64).clamp(0.05, 0.9);
    let jac: Vec<[f64; 4]> = (0..B * B).map(|i| jacobian(id, mid(i % B), mid(i / B))).collect();
    let real: Vec<f64> = pos.iter().map(|&p| dem.clamp(p)).collect();
    // 差を取る両隣。縁へ丸めて同じ場所どうしになったら、内側へ 1 つずらす
    let pairs: Vec<(usize, usize)> = (0..m)
        .map(|i| {
            let (a, b) = (i.saturating_sub(1), (i + 1).min(m - 1));
            if real[a] != real[b] {
                (a, b)
            } else if a > 0 {
                (a - 1, b)
            } else {
                (a, b + 1)
            }
        })
        .collect();
    let gap = |(a, b): (usize, usize)| if real[b] == real[a] { 1.0 } else { real[b] - real[a] };
    let mut out = Vec::with_capacity(m * m * 2);
    for r in 0..m {
        let (r0, r1) = pairs[r];
        for c in 0..m {
            let (c0, c1) = pairs[c];
            let hu = (h[r * m + c1] - h[r * m + c0]) / gap((c0, c1));
            let hv = (h[r1 * m + c] - h[r0 * m + c]) / gap((r0, r1));
            let [ue, un, ve, vn] = jac[(r / step) * B + c / step];
            let det = ue * vn - un * ve;
            out.extend([half((hu * vn - hv * un) / det), half((hv * ue - hu * ve) / det)]);
        }
    }
    (m, out)
}
/// f32 → half float（小さすぎる数は 0）
fn half(v: f64) -> u16 {
    let b = (v as f32).to_bits();
    let e = ((b >> 23) & 255) as i32 - 112;
    let s = ((b >> 16) & 0x8000) as u16;
    match e {
        ..=0 => s,
        31.. => s | 0x7bff,
        _ => s | (e as u16) << 10 | ((b >> 13) & 0x3ff) as u16,
    }
}
