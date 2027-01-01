//! 道と国境・川：線を地面の網の三角形ごとに切り、網の上にぴったり載る線分の列にする（v3/src/lines.ts から）。
//! 太さは描く時に決まる。地中のトンネルの直線はまだ無い（地面の上の点線で描く）。
use crate::data::{Feature, Found, Shape};
use crate::ground::{GRID, TEX, Vertex, Window, tile_zoom};
use crate::math::*;
use crate::style::style;

/// 線の端が丸い印（継ぎ目なら、折れる角の半分の tan）
const ROUND: f32 = 9.0;
/// 点を間引いてよいずれ（絵の画素）
const SLACK: f64 = 0.1;
#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub struct Segment {
    a: [f32; 3],
    b: [f32; 3],
    /// 線の頭からの長さ（m）
    run: f32,
    tunnel: f32,
    joins: [f32; 2],
}
#[derive(Default)]
pub struct Lines {
    pub segments: Vec<Segment>,
    /// 道の種類（style の roads の番号）ごとの [始まり, 本数]
    pub ranges: Vec<[u32; 2]>,
}
#[derive(Clone, Copy)]
struct Point {
    p: V3,
    run: f64,
    /// タイルの縁
    rim: bool,
}
/// 残す点の番号（Douglas–Peucker・立体のまま測る）
fn thin(pts: &[Point], slack: f64) -> Vec<usize> {
    if pts.len() < 2 {
        return vec![];
    }
    let mut keep = vec![false; pts.len()];
    let last = pts.len() - 1;
    (keep[0], keep[last]) = (true, true);
    let mut todo = vec![(0, last)];
    while let Some((a, b)) = todo.pop() {
        let ab = sub(pts[b].p, pts[a].p);
        let l = dot(ab, ab);
        let (mut far, mut at) = (slack * slack, None);
        for (i, q) in pts.iter().enumerate().take(b).skip(a + 1) {
            let p = sub(q.p, pts[a].p);
            let t = if l > 0.0 { (dot(p, ab) / l).clamp(0.0, 1.0) } else { 0.0 };
            let off = along(p, ab, -t);
            let d = dot(off, off);
            if d > far {
                (far, at) = (d, Some(i));
            }
        }
        if let Some(i) = at {
            keep[i] = true;
            todo.extend([(a, i), (i, b)]);
        }
    }
    (0..pts.len()).filter(|&i| keep[i]).collect()
}
pub fn build(layers: &[Option<&Found>], id: Id, dpr: f64, mesh: &[Vertex]) -> Lines {
    let roads = &style().roads;
    let z = tile_zoom(id.order, dpr);
    let mut list: Vec<Vec<(&Feature, Window)>> = roads.iter().map(|_| vec![]).collect();
    for l in layers.iter().flatten() {
        let w = Window::new(id, l.order, GRID as f64, 0.0);
        for f in l.data.iter().filter(|f| f.shape == Shape::Line && w.sees(f)) {
            let kind = |r: &crate::style::Road| r.kinds.contains(&f.kind) && (r.detail.is_empty() || r.detail.contains(&f.detail));
            if let Some(i) = roads.iter().position(kind)
                && z >= roads[i].from.max(f.minzoom) - 1.2
                && z < roads[i].to + 2.5
            {
                list[i].push((f, w));
            }
        }
    }
    let g = GRID as f64;
    let n = GRID + 1;
    // 網の上の点。中の点 (mx, my) が入る三角形の面の上で読む
    let on = |x: f64, y: f64, mx: f64, my: f64| -> V3 {
        let (c, r) = (mx.floor().clamp(0.0, g - 1.0), my.floor().clamp(0.0, g - 1.0));
        let (u, v) = (x - c, y - r);
        let a = r as usize * n + c as usize;
        let low = mx - c + my - r <= 1.0;
        [0, 1, 2].map(|i| {
            let m = |k: usize| mesh[k].pos[i] as f64;
            if low {
                m(a) * (1.0 - u - v) + m(a + 1) * u + m(a + n) * v
            } else {
                m(a + n + 1) * (u + v - 1.0) + m(a + n) * (1.0 - u) + m(a + 1) * (1.0 - v)
            }
        })
    };
    let up = unit(id.center());
    let slack = tile_side(id.order) / TEX as f64 * SLACK;
    let edge = |v: f64| v < 1e-3 || v > g - 1e-3;
    let mut out = Lines::default();
    let mut pts: Vec<Point> = vec![];
    let mut cut: Vec<f64> = vec![];
    for fs in &list {
        let first = out.segments.len();
        for (f, w) in fs {
            for p in &f.parts {
                let mut run = 0.0;
                for s in p.windows(2) {
                    let at = |q: [f32; 2]| (q[0] as f64 * w.s + w.x, q[1] as f64 * w.s + w.y);
                    let ((x0, y0), (x1, y1)) = (at(s[0]), at(s[1]));
                    let (dx, dy) = (x1 - x0, y1 - y0);
                    let (mut t0, mut t1) = (0.0f64, 1.0f64);
                    for (q, r) in [(-dx, x0), (dx, g - x0), (-dy, y0), (dy, g - y0)] {
                        if q == 0.0 {
                            if r < 0.0 {
                                t1 = -1.0;
                            }
                        } else if q < 0.0 {
                            t0 = t0.max(r / q);
                        } else {
                            t1 = t1.min(r / q);
                        }
                    }
                    if t0 >= t1 {
                        flush(&mut pts, &mut out.segments, slack, f.tunnel, up);
                        continue;
                    }
                    if t0 > 0.0 {
                        flush(&mut pts, &mut out.segments, slack, f.tunnel, up);
                    }
                    // 網の目（縦・横・斜め）を越える所
                    cut.clear();
                    cut.extend([t0, t1]);
                    for (s, d) in [(x0, dx), (y0, dy), (x0 + y0, dx + dy)] {
                        if d != 0.0 {
                            let (a, b) = (s + d * t0, s + d * t1);
                            let mut k = a.min(b).ceil();
                            while k <= a.max(b) {
                                let t = (k - s) / d;
                                if t > t0 && t < t1 {
                                    cut.push(t);
                                }
                                k += 1.0;
                            }
                        }
                    }
                    cut.sort_by(f64::total_cmp);
                    for (k, &t) in cut.iter().enumerate() {
                        if k == 0 && !pts.is_empty() {
                            continue;
                        }
                        let m = (t + cut[if k > 0 { k - 1 } else { 1 }]) / 2.0;
                        let (x, y) = (x0 + dx * t, y0 + dy * t);
                        let q = on(x, y, x0 + dx * m, y0 + dy * m);
                        if let Some(l) = pts.last() {
                            let d = len(sub(q, l.p));
                            if d < 1e-4 {
                                continue;
                            }
                            run += d;
                        }
                        pts.push(Point { p: q, run, rim: edge(x) || edge(y) });
                    }
                    if t1 < 1.0 {
                        flush(&mut pts, &mut out.segments, slack, f.tunnel, up);
                    }
                }
                flush(&mut pts, &mut out.segments, slack, f.tunnel, up);
            }
        }
        out.ranges.push([first as u32, (out.segments.len() - first) as u32]);
    }
    out
}
fn flush(pts: &mut Vec<Point>, out: &mut Vec<Segment>, slack: f64, tunnel: bool, up: V3) {
    let keep = thin(pts, slack);
    let butt = |i: usize| if pts[i].rim { 0.0 } else { ROUND }; // タイルの縁＝隣のタイルが続きを描く
    let mut last: Option<V3> = None;
    for k in keep.windows(2) {
        let (a, b) = (pts[k[0]], pts[k[1]]);
        let d = unit(sub(b.p, a.p));
        let mut s = Segment { a: a.p.map(|v| v as f32), b: b.p.map(|v| v as f32), run: a.run as f32, tunnel: tunnel as u8 as f32, joins: [butt(k[0]), butt(k[1])] };
        // 前の線分と、重ねずに斜めに突き合わせる。鋭い角は丸い端のまま
        if let Some(p) = last {
            let c = dot(p, d);
            if c > 0.3 {
                let j = (dot(up, cross(p, d)) / (1.0 + c)) as f32;
                out.last_mut().unwrap().joins[1] = j;
                s.joins[0] = j;
            }
        }
        out.push(s);
        last = Some(d);
    }
    pts.clear();
}
