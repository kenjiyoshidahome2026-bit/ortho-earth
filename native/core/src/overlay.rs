//! 地図に重ねる利用者のデータ（GeoJSON・GeoPBF）：地面のタイルごとの透ける絵に描く（v3/src/overlay.ts の、開いたファイルと同じ見た目）。
//! 中身は端末の中だけで使い、どこへも送らない。
use crate::bundle::Res;
use crate::geo::{self, Kind, Props};
use crate::ground::{DRAWN, TEX, mips, pen};
use crate::math::*;
use crate::style::Rgb;
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
use tiny_skia::{Color, FillRule, LineCap, LineJoin, Paint, PathBuilder, Pixmap, Rect, Stroke, Transform};

const COLOR: Rgb = [0xe0, 0x45, 0x2b];
/// 選んだ地物の色
const TINT: Rgb = [26, 115, 232];
/// 選んだ物の色が TINT に近い時の、印の色
const TINT2: Rgb = [255, 109, 0];
/// 選んだ印の色
fn tint(k: &Look) -> Rgb {
    let near = |c: [u8; 4]| (0..3).map(|i| c[i].abs_diff(TINT[i]) as u32).sum::<u32>() < 200;
    if near(k.line) || near(k.fill) { TINT2 } else { TINT }
}
/// 長い辺は、経緯度でこの角度（度）ごとに刻む（升の中では曲がるので）
const STEP: f64 = 0.25;
/// 絵の縁の余り（画素）＝隣のタイルの線の太さと点が、こちらへはみ出す分
const PAD: f64 = 32.0;
/// これより小さい面は箱で塗る（画素）
const SMALL: f64 = 4.0;
/// 続く点がこれより近ければ、まとめる（画素）
const CLOSE: f64 = 0.4;
/// 面の中の位置（0〜1）を整数で持つ目盛り＝約 1.5 mm
const FINE: f64 = u32::MAX as f64;

/// 見せ方。形は v3 の OverlayStyle と同じ JSON：
/// {"color":"#e0452b","by":"kind","colors":{"a":"#06c"},"fill":0.4,"width":1.2,"radius":4,"tap":true}
struct Style {
    /// by のどれにも当たらない地物の色。None＝描かない
    color: Option<[u8; 4]>,
    by: Option<String>,
    /// 後ろほど上に描く
    colors: Vec<(String, [u8; 4])>,
    fill: f64,
    width: f64,
    radius: f64,
    tap: bool,
}
impl Style {
    fn read(text: &str) -> Res<Style> {
        let v: Value = if text.trim().is_empty() { Value::Null } else { serde_json::from_str(text).map_err(|e| format!("the style is not JSON: {e}"))? };
        let hue = |v: &Value| v.as_str().and_then(css).unwrap_or([COLOR[0], COLOR[1], COLOR[2], 255]);
        let num = |k: &str, or: f64, most: f64| v[k].as_f64().filter(|n| *n >= 0.0).unwrap_or(or).min(most);
        let mut colors: Vec<(String, [u8; 4])> = v["colors"].as_object().into_iter().flatten().map(|(k, c)| (k.clone(), hue(c))).collect();
        // JavaScript の並びと同じ：整数の値は小さい順に先へ
        let whole = |k: &str| k.parse::<u32>().ok().filter(|n| n.to_string() == k);
        colors.sort_by_key(|(k, _)| whole(k).map_or((1, 0), |n| (0, n)));
        Ok(Style {
            color: if v.get("color").is_some_and(Value::is_null) { None } else { Some(hue(&v["color"])) },
            by: v["by"].as_str().map(String::from),
            colors,
            fill: num("fill", 0.4, 1.0),
            width: num("width", 1.2, 20.0),
            radius: num("radius", 4.0, 24.0),
            tap: v["tap"] != Value::Bool(false),
        })
    }
    /// 描く順と見た目。None＝描かない
    fn look(&self, props: &str) -> Option<(i32, Look)> {
        // 属性を読むのは重い＝要る時だけ
        let own = ["\"fill", "\"stroke", "\"marker-color"].iter().any(|k| props.contains(k));
        let p: Props = if own || self.by.is_some() { serde_json::from_str(props).unwrap_or_default() } else { Props::new() };
        let word = self.by.as_ref().map(|k| p.get(k).map_or(String::new(), |v| v.as_str().map_or_else(|| v.to_string(), String::from)));
        let rank = word.and_then(|w| self.colors.iter().position(|c| c.0 == w));
        let c = rank.map_or(self.color, |i| Some(self.colors[i].1));
        let rank = rank.map_or(-1, |i| i as i32);
        // 地物が自分の色を持つ（simplestyle）
        let hue = |k: &str| p.get(k).and_then(Value::as_str).and_then(css);
        let num = |k: &str, or: f64, most: f64| p.get(k).and_then(|v| v.as_f64().or_else(|| v.as_str()?.trim().parse().ok())).filter(|n| *n >= 0.0).unwrap_or(or).min(most);
        let fade = |c: [u8; 4], a: f64| [c[0], c[1], c[2], (c[3] as f64 * a).round() as u8];
        if own && self.by.is_none() {
            let usual = self.color.unwrap_or([COLOR[0], COLOR[1], COLOR[2], 255]);
            let fill = hue("fill");
            return Some((rank, Look {
                fill: fade(fill.unwrap_or(usual), num("fill-opacity", if fill.is_some() { 0.6 } else { self.fill }, 1.0)),
                line: fade(hue("stroke").or(fill).unwrap_or(usual), num("stroke-opacity", 1.0, 1.0)),
                dot: hue("marker-color").unwrap_or(usual),
                width: num("stroke-width", self.width, 20.0) as f32,
                radius: self.radius as f32,
            }));
        }
        let c = c?;
        Some((rank, Look { fill: fade(c, self.fill), line: c, dot: c, width: self.width as f32, radius: self.radius as f32 }))
    }
}
#[derive(Clone, Copy, PartialEq, Debug)]
struct Look {
    fill: [u8; 4],
    line: [u8; 4],
    dot: [u8; 4],
    width: f32,
    radius: f32,
}
/// CSS の色（#rgb・#rrggbb・#rrggbbaa・rgb()・rgba()・よく使う名前）
fn css(s: &str) -> Option<[u8; 4]> {
    let s = s.trim().to_ascii_lowercase();
    let hex = s.strip_prefix('#').unwrap_or(&s);
    if matches!(hex.len(), 3 | 4 | 6 | 8) && hex.bytes().all(|c| c.is_ascii_hexdigit()) {
        let wide: String = if hex.len() < 6 { hex.chars().flat_map(|c| [c, c]).collect() } else { hex.into() };
        let v = u32::from_str_radix(&format!("{wide:f<8}"), 16).ok()?;
        return Some(v.to_be_bytes());
    }
    if let Some(t) = s.strip_prefix("rgb").map(|t| t.trim_start_matches('a').trim()) {
        let n: Vec<&str> = t.strip_prefix('(')?.strip_suffix(')')?.split([',', ' ', '/']).filter(|v| !v.is_empty()).collect();
        let part = |i: usize, all: f64| n.get(i).and_then(|v| match v.strip_suffix('%') {
            Some(p) => p.parse::<f64>().ok().map(|p| p / 100.0),
            None => v.parse::<f64>().ok().map(|v| v / all),
        });
        let byte = |v: f64| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
        return Some([byte(part(0, 255.0)?), byte(part(1, 255.0)?), byte(part(2, 255.0)?), byte(if n.len() > 3 { part(3, 1.0)? } else { 1.0 })]);
    }
    const NAMES: [(&str, u32); 24] = [
        ("black", 0), ("white", 0xffffff), ("red", 0xff0000), ("green", 0x008000), ("blue", 0x0000ff), ("yellow", 0xffff00), ("orange", 0xffa500), ("purple", 0x800080),
        ("gray", 0x808080), ("grey", 0x808080), ("silver", 0xc0c0c0), ("maroon", 0x800000), ("olive", 0x808000), ("lime", 0x00ff00), ("teal", 0x008080), ("aqua", 0x00ffff),
        ("cyan", 0x00ffff), ("navy", 0x000080), ("fuchsia", 0xff00ff), ("magenta", 0xff00ff), ("pink", 0xffc0cb), ("brown", 0xa52a2a), ("gold", 0xffd700), ("tomato", 0xff6347),
    ];
    if s == "transparent" {
        return Some([0; 4]);
    }
    NAMES.iter().find(|n| n.0 == s).map(|n| (n.1 << 8 | 255).to_be_bytes())
}

/// 形の置き場
enum Place {
    /// 基底の 1 つの面の中：その面の 0〜1 を FINE 倍した整数
    Face(usize, Vec<Vec<[u32; 2]>>),
    /// 面をまたぐ：経度・緯度
    Wide(Vec<Vec<[f64; 2]>>),
}
struct Item {
    kind: Kind,
    place: Place,
    /// 面の中の範囲（西南・東北）。またぐ物では使わない
    bounds: [f64; 4],
    /// 包む円：地球の中心から見た向きと、角（rad）
    cap: ([f32; 3], f32),
    feature: u32,
}
/// 読んだ中身。見せ方を替えても作り直さない
struct Body {
    items: Vec<Item>,
    props: Vec<Box<str>>,
    credit: String,
    /// 西・南・東・北。東は 180 を超えることが在る
    bounds: Option<[f64; 4]>,
}
pub struct Layer {
    name: String,
    body: Arc<Body>,
    /// 描く順に並べた (形の番号, 見た目の番号)
    order: Vec<(u32, u32)>,
    looks: Vec<Look>,
    tap: bool,
}
fn direction(lon: f64, lat: f64) -> V3 {
    let ((s, c), (t, k)) = (lon.to_radians().sin_cos(), lat.to_radians().sin_cos());
    [k * c, k * s, t]
}
/// 長い辺を刻む
fn cut(p: &[[f64; 2]], ring: bool) -> Vec<[f64; 2]> {
    let mut out = Vec::with_capacity(p.len());
    for (i, &a) in p.iter().enumerate() {
        out.push(a);
        let Some(&b) = p.get(i + 1).or(p.first().filter(|_| ring)) else { break };
        let d = [b[0] - a[0], b[1] - a[1]];
        let n = (d[0].abs().max(d[1].abs()) / STEP).ceil().min(1440.0) as usize;
        out.extend((1..n).map(|k| [0, 1].map(|j| a[j] + d[j] * k as f64 / n as f64)));
    }
    out
}
impl Body {
    fn new(c: geo::Content) -> Body {
        let mut all = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
        let items = c.shapes.into_iter().map(|s| {
            let ring = s.kind == Kind::Area;
            let ll: Vec<Vec<[f64; 2]>> = if s.kind == Kind::Point { s.parts } else { s.parts.iter().map(|p| cut(p, ring)).collect() };
            let (mut lo, mut hi) = ([f64::MAX; 3], [f64::MIN; 3]);
            for &[lon, lat] in ll.iter().flatten() {
                all = [all[0].min(lon), all[1].min(lat), all[2].max(lon), all[3].max(lat)];
                let d = direction(lon, lat);
                (lo, hi) = ([0, 1, 2].map(|i| lo[i].min(d[i])), [0, 1, 2].map(|i| hi[i].max(d[i])));
            }
            let mid = mul(along(lo, hi, 1.0), 0.5);
            // 世界を囲む形は、真ん中の向きが決まらない＝どこにも掛かり得ると見る
            let cap = if len(mid) < 0.1 { ([1.0, 0.0, 0.0], 4.0) } else {
                let m = unit(mid);
                let far = ll.iter().flatten().map(|&[lon, lat]| dot(m, direction(lon, lat))).fold(1.0, f64::min);
                // 輪の中に向こう側が入る大きい面も
                (m.map(|v| v as f32), if far < 0.2 { 4.0 } else { far.acos() as f32 + 1e-6 })
            };
            let mut face = None;
            let mut bounds = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
            let mut one = true;
            let xy = ll.iter().map(|p| {
                p.iter().map(|&[lon, lat]| {
                    let (f, x, y) = lon_lat_to_xyf(wrap_lon(lon), lat.clamp(-90.0, 90.0));
                    one &= *face.get_or_insert(f) == f;
                    bounds = [bounds[0].min(x), bounds[1].min(y), bounds[2].max(x), bounds[3].max(y)];
                    [x, y].map(|v| (v * FINE).round() as u32)
                }).collect()
            }).collect();
            let place = if one { Place::Face(face.unwrap_or(0), xy) } else { Place::Wide(ll) };
            Item { kind: s.kind, place, bounds, cap, feature: s.feature }
        }).collect();
        Body { items, props: c.props, credit: c.credit, bounds: (all[0] <= all[2]).then_some(all) }
    }
}
impl Layer {
    fn new(name: String, body: Arc<Body>, style: &Style) -> Layer {
        let (mut looks, mut known): (Vec<Look>, HashMap<[u32; 5], u32>) = (vec![], HashMap::new());
        let of: Vec<Option<(i32, u32)>> = body.props.iter().map(|p| {
            let (rank, l) = style.look(p)?;
            let key = [u32::from_ne_bytes(l.fill), u32::from_ne_bytes(l.line), u32::from_ne_bytes(l.dot), l.width.to_bits(), l.radius.to_bits()];
            Some((rank, *known.entry(key).or_insert_with(|| {
                looks.push(l);
                looks.len() as u32 - 1
            })))
        }).collect();
        let mut order: Vec<(i32, u32, u32)> = (0..).zip(&body.items).filter_map(|(i, it)| of[it.feature as usize].map(|(r, l)| (r, i, l))).collect();
        order.sort_by_key(|o| o.0);
        Layer { name, body, order: order.into_iter().map(|o| (o.1, o.2)).collect(), looks, tap: style.tap }
    }
}

/// 経緯度の形を、タイル 1 枚の周りだけに切る（v3/src/clip.ts）。遠くの点は、タイルの平らな座標に移せない
struct Around {
    id: Id,
    /// どれも地球の中心を通る面に近い＝離れた 2 点を結ぶ切り口も、球の上でまっすぐになる
    planes: [V3; 4],
}
type Here5 = ([f64; 2], V3);
impl Around {
    fn new(id: Id) -> Around {
        let dir = |u, v| {
            let (lon, lat) = id.lon_lat(u, v);
            direction(lon, lat)
        };
        let c = [dir(0.0, 0.0), dir(1.0, 0.0), dir(1.0, 1.0), dir(0.0, 1.0)];
        let mid = dir(0.5, 0.5);
        let room = (0.35 * len(sub(c[0], c[2]))).min(0.5);
        let planes = [0, 1, 2, 3].map(|i| {
            let n = unit(cross(c[i], c[(i + 1) % 4]));
            along(mul(n, if dot(n, mid) < 0.0 { -1.0 } else { 1.0 }), mid, room)
        });
        Around { id, planes }
    }
    fn clip(&self, p: &[[f64; 2]], ring: bool) -> Vec<Vec<[f64; 2]>> {
        let mut parts: Vec<Vec<Here5>> = vec![p.iter().map(|&q| (q, direction(q[0], q[1]))).collect()];
        for n in &self.planes {
            let mut next = vec![];
            for l in parts {
                let d: Vec<f64> = l.iter().map(|q| dot(*n, q.1)).collect();
                if d.iter().all(|v| *v >= 0.0) {
                    next.push(l);
                    continue;
                }
                if d.iter().all(|v| *v < 0.0) {
                    continue;
                }
                let (mut out, m) = (vec![], l.len());
                for i in if ring { 0 } else { 1 }..m {
                    let j = (i + m - 1) % m;
                    if !ring && i == 1 && d[j] >= 0.0 {
                        out.push(l[0]);
                    }
                    if (d[j] >= 0.0) != (d[i] >= 0.0) {
                        let q = along(l[j].1, sub(l[i].1, l[j].1), d[j] / (d[j] - d[i]));
                        out.push(([q[1].atan2(q[0]).to_degrees(), q[2].atan2(q[0].hypot(q[1])).to_degrees()], q));
                        if !ring && d[i] < 0.0 {
                            next.push(std::mem::take(&mut out));
                        }
                    }
                    if d[i] >= 0.0 {
                        out.push(l[i]);
                    }
                }
                next.push(out);
            }
            parts = next;
        }
        parts.into_iter().filter(|l| l.len() > if ring { 2 } else { 1 }).map(|l| l.into_iter().map(|q| q.0).collect()).collect()
    }
    /// 経緯度 → タイルの中の位置（0〜1）。別の面の点は、縁の外へまっすぐ延ばした所
    fn unfold(&self, lon: f64, lat: f64) -> [f64; 2] {
        let (face, ix, iy) = self.id.cell();
        let n = (1u64 << self.id.order) as f64;
        let (f, x, y) = lon_lat_to_xyf(wrap_lon(lon), lat.clamp(-90.0, 90.0));
        if f == face {
            return [x * n - ix as f64, y * n - iy as f64];
        }
        let p = ecef(lon, lat, 0.0);
        let (mut u, mut v) = (0.5f64, 0.5f64);
        for _ in 0..4 {
            let (a, b) = (u.clamp(0.001, 0.999), v.clamp(0.001, 0.999));
            let (lon, lat) = self.id.lon_lat(a, b);
            let (d, k) = (sub(p, ecef(lon, lat, 0.0)), frame_at(lon, lat));
            let (e, n) = (dot(d, k.e), dot(d, k.n));
            let j = jacobian(self.id, a.min(0.94), b.min(0.94));
            let det = j[0] * j[3] - j[1] * j[2];
            (u, v) = (a + (e * j[3] - n * j[2]) / det, b + (n * j[0] - e * j[1]) / det);
        }
        [u, v]
    }
}
/// タイル 1 枚から見た、形の置き方
struct Spot {
    face: usize,
    ix: f64,
    iy: f64,
    n: f64,
    /// タイルの包む円
    mid: V3,
    r: f64,
    /// 面の縁に触れている＝隣の面の形も掛かり得る
    edge: bool,
    around: Around,
}
impl Spot {
    fn new(id: Id) -> Spot {
        let (face, ix, iy) = id.cell();
        let last = (1u32 << id.order) - 1;
        let dir = |u, v| {
            let (lon, lat) = id.lon_lat(u, v);
            direction(lon, lat)
        };
        let mid = dir(0.5, 0.5);
        let r = [(0.0, 0.0), (1.0, 0.0), (0.0, 1.0), (1.0, 1.0)].iter().map(|&(u, v)| len(sub(dir(u, v), mid))).fold(0.0, f64::max) * (1.05 + 2.0 * PAD / TEX as f64);
        Spot { face, ix: ix as f64, iy: iy as f64, n: (1u64 << id.order) as f64, mid, r, edge: ix == 0 || iy == 0 || ix == last || iy == last, around: Around::new(id) }
    }
    /// 形がこのタイルの絵に掛かり得るか
    fn sees(&self, it: &Item) -> bool {
        let m = PAD / TEX as f64;
        match &it.place {
            Place::Face(f, _) if *f == self.face => {
                let b = it.bounds;
                b[0] * self.n - self.ix <= 1.0 + m && b[2] * self.n - self.ix >= -m && b[1] * self.n - self.iy <= 1.0 + m && b[3] * self.n - self.iy >= -m
            }
            Place::Face(..) if !self.edge => false,
            _ => dot(it.cap.0.map(|v| v as f64), self.mid) >= (it.cap.1 as f64 + self.r).min(std::f64::consts::PI).cos() - 1e-9,
        }
    }
    /// 部品を、絵の 1 辺を 1 とした座標で順に渡す。輪は輪のまま・線は分かれることが在る
    fn each(&self, it: &Item, mut f: impl FnMut(&mut dyn Iterator<Item = [f64; 2]>)) {
        let wide = |p: &[[f64; 2]], f: &mut dyn FnMut(&mut dyn Iterator<Item = [f64; 2]>)| {
            let parts = if it.kind == Kind::Point { vec![p.iter().copied().filter(|q| dot(direction(q[0], q[1]), self.mid) > (2.0 * self.r).min(1.5).cos()).collect()] } else { self.around.clip(p, it.kind == Kind::Area) };
            for q in parts {
                f(&mut q.iter().map(|q| self.around.unfold(q[0], q[1])));
            }
        };
        match &it.place {
            Place::Face(face, parts) if *face == self.face => {
                let k = self.n / FINE;
                parts.iter().for_each(|p| f(&mut p.iter().map(|q| [q[0] as f64 * k - self.ix, q[1] as f64 * k - self.iy])));
            }
            Place::Face(face, parts) => {
                for p in parts {
                    let ll: Vec<[f64; 2]> = p.iter().map(|q| xyf_to_lon_lat(*face, q[0] as f64 / FINE, q[1] as f64 / FINE)).map(|(a, b)| [a, b]).collect();
                    wide(&ll, &mut f);
                }
            }
            Place::Wide(parts) => parts.iter().for_each(|p| wide(p, &mut f)),
        }
    }
}
/// 絵の外を切り落としながら、線と輪の道筋を作る（離れた点をそのまま渡すと、塗り手の小数が足りなくなる）
#[derive(Default)]
struct Tracer {
    a: Vec<[f64; 2]>,
    b: Vec<[f64; 2]>,
}
impl Tracer {
    fn add(&mut self, pb: &mut PathBuilder, p: &mut dyn Iterator<Item = [f64; 2]>, ring: bool, tex: f64) {
        let (lo, hi) = (-PAD, tex + PAD);
        self.a.clear();
        let mut held = None;
        for q in p {
            let q = [q[0] * tex, q[1] * tex];
            match self.a.last() {
                Some(l) if (q[0] - l[0]).abs() < CLOSE && (q[1] - l[1]).abs() < CLOSE => held = Some(q),
                _ => {
                    self.a.push(q);
                    held = None;
                }
            }
        }
        if let Some(q) = held.filter(|_| !ring) {
            self.a.push(q); // 線の終わりは残す
        }
        if !ring {
            let mut pen: Option<[f64; 2]> = None;
            for s in self.a.windows(2) {
                let d = [s[1][0] - s[0][0], s[1][1] - s[0][1]];
                let (mut t0, mut t1) = (0.0f64, 1.0f64);
                for k in 0..2 {
                    for (q, r) in [(-d[k], s[0][k] - lo), (d[k], hi - s[0][k])] {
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
                }
                if t0 > t1 {
                    continue;
                }
                let at = |t: f64| [s[0][0] + d[0] * t, s[0][1] + d[1] * t];
                let (a, b) = (at(t0), at(t1));
                if pen != Some(a) {
                    pb.move_to(a[0] as f32, a[1] as f32);
                }
                pb.line_to(b[0] as f32, b[1] as f32);
                pen = Some(b);
            }
            return;
        }
        let inside = self.a.iter().all(|q| q[0] >= lo && q[0] <= hi && q[1] >= lo && q[1] <= hi);
        for (axis, limit, sign) in [(0, lo, 1.0), (0, hi, -1.0), (1, lo, 1.0), (1, hi, -1.0)] {
            if inside {
                break;
            }
            self.b.clear();
            let Some(mut q) = self.a.last().copied() else { return };
            for &r in &self.a {
                let (dq, dr) = ((q[axis] - limit) * sign, (r[axis] - limit) * sign);
                if (dq < 0.0) != (dr < 0.0) {
                    let t = dq / (dq - dr);
                    self.b.push([q[0] + (r[0] - q[0]) * t, q[1] + (r[1] - q[1]) * t]);
                }
                if dr >= 0.0 {
                    self.b.push(r);
                }
                q = r;
            }
            std::mem::swap(&mut self.a, &mut self.b);
        }
        if self.a.len() > 1 {
            for (i, q) in self.a.iter().enumerate() {
                if i == 0 { pb.move_to(q[0] as f32, q[1] as f32) } else { pb.line_to(q[0] as f32, q[1] as f32) }
            }
            pb.close();
        }
    }
}
fn ink(c: [u8; 4]) -> Paint<'static> {
    let mut p = Paint { anti_alias: true, ..Default::default() };
    p.set_color(Color::from_rgba8(c[0], c[1], c[2], c[3]));
    p
}
/// 選んでいる地物：層の名前と番号
pub type Key = (String, u32);
/// 今の重ね方。作る糸はこれを見て描く
#[derive(Default)]
pub struct Scene {
    /// 変わるたびに増える
    pub stamp: u64,
    layers: Vec<Arc<Layer>>,
    chosen: Option<Key>,
}
impl Scene {
    fn held(&self) -> Option<(&Layer, u32)> {
        let (name, n) = self.chosen.as_ref()?;
        self.layers.iter().find(|l| l.name == *name).map(|l| (&**l, *n))
    }
    /// 選んだ印が、このタイルに掛かるか
    fn marks(&self, id: Id) -> bool {
        let Some((l, n)) = self.held() else { return false };
        let spot = Spot::new(id);
        l.body.items.iter().any(|i| i.feature == n && spot.sees(i))
    }
    /// タイルに貼る絵（大きい方から 1 画素まで・濃さを掛けた RGBA）。何も掛からなければ None
    pub fn paint(&self, id: Id, dpr: f64) -> Option<Vec<Vec<u8>>> {
        if self.layers.is_empty() {
            return None;
        }
        let spot = Spot::new(id);
        let mut list: Vec<(&Item, Look, bool)> = self.layers.iter().flat_map(|l| l.order.iter().map(move |&(i, k)| (&l.body.items[i as usize], l.looks[k as usize], false))).filter(|i| spot.sees(i.0)).collect();
        if let Some((l, n)) = self.held() {
            // 絵に出ている物だけ
            let more: Vec<_> = l.order.iter().map(|&(i, k)| (&l.body.items[i as usize], l.looks[k as usize])).filter(|(i, _)| i.feature == n && spot.sees(i)).collect();
            list.extend(more.into_iter().map(|(i, k)| {
                let c = tint(&k);
                let ink = |a| [c[0], c[1], c[2], a];
                (i, Look { fill: ink(70), line: ink(255), width: k.width.max(1.0) + 1.5, dot: k.dot, radius: k.radius + 2.0 }, true)
            }));
        }
        if list.is_empty() {
            return None;
        }
        let pen = pen(id);
        let back = pen.invert()?;
        let mut any = false;
        let levels = (0..DRAWN).map(|l| {
            let (map, drawn) = sheet(&spot, &list, TEX >> l, dpr, pen, back);
            any |= drawn;
            map
        });
        let levels: Vec<Vec<u8>> = levels.collect();
        any.then(|| mips(levels))
    }
    /// 経緯度から reach（m）までに在る地物。点・線・面の順に選び、点と線は近い物、面は上に描いた物
    fn find(&self, lon: f64, lat: f64, reach: f64) -> Option<Hit> {
        let (face, x, y) = lon_lat_to_xyf(lon, lat);
        // 押した所の、面の 0〜1 → 東・北の m
        let n = (1u32 << 14) as f64;
        let id = Id::of(14, face, ((x * n) as u32).min((1 << 14) - 1), ((y * n) as u32).min((1 << 14) - 1));
        let j = jacobian(id, 0.5, 0.5).map(|v| v * n);
        let wide = reach / (tile_side(0) * 0.5); // 升の歪みの分、広めに
        let dir = direction(lon, lat);
        let (ky, kx) = (111320.0, 111320.0 * lat.to_radians().cos());
        let mut best: Option<(Kind, f64, &Layer, u32)> = None;
        for l in self.layers.iter().filter(|l| l.tap) {
            for &(i, _) in &l.order {
                let it = &l.body.items[i as usize];
                let d = match &it.place {
                    Place::Face(f, parts) if *f == face => {
                        let b = it.bounds;
                        if x < b[0] - wide || x > b[2] + wide || y < b[1] - wide || y > b[3] + wide {
                            continue;
                        }
                        let p = parts.iter().map(|p| p.iter().map(|q| {
                            let (u, v) = (q[0] as f64 / FINE - x, q[1] as f64 / FINE - y);
                            [j[0] * u + j[2] * v, j[1] * u + j[3] * v]
                        }));
                        distance(it.kind, p)
                    }
                    Place::Face(..) => continue,
                    Place::Wide(parts) => {
                        if dot(it.cap.0.map(|v| v as f64), dir) < (it.cap.1 as f64 + reach / A).min(std::f64::consts::PI).cos() - 1e-9 {
                            continue;
                        }
                        // 日付変更線の向こうへ続けて書いた形も
                        [-360.0, 0.0, 360.0].iter().map(|turn| distance(it.kind, parts.iter().map(|p| p.iter().map(|q| [(q[0] + turn - lon) * kx, (q[1] - lat) * ky])))).fold(f64::MAX, f64::min)
                    }
                };
                if d <= reach && best.as_ref().is_none_or(|b| it.kind < b.0 || it.kind == b.0 && d <= b.1) {
                    best = Some((it.kind, d, l, it.feature));
                }
            }
        }
        best.map(|(kind, _, l, n)| Hit { layer: l.name.clone(), index: n, kind, props: l.body.props[n as usize].to_string() })
    }
}
/// 原点から形までの長さ。面の中は 0
fn distance<P: Iterator<Item = [f64; 2]>>(kind: Kind, parts: impl Iterator<Item = P>) -> f64 {
    let (mut best, mut inside) = (f64::MAX, false);
    for mut p in parts {
        let Some(first) = p.next() else { continue };
        if kind == Kind::Point {
            best = p.chain([first]).map(|q| q[0].hypot(q[1])).fold(best, f64::min);
            continue;
        }
        let mut a = first;
        for b in p.chain([first].into_iter().filter(|_| kind == Kind::Area)) {
            let d = [b[0] - a[0], b[1] - a[1]];
            let l = d[0] * d[0] + d[1] * d[1];
            let t = if l > 0.0 { (-(a[0] * d[0] + a[1] * d[1]) / l).clamp(0.0, 1.0) } else { 0.0 };
            best = best.min((a[0] + t * d[0]).hypot(a[1] + t * d[1]));
            if (a[1] > 0.0) != (b[1] > 0.0) && a[0] - a[1] * d[0] / d[1] > 0.0 {
                inside = !inside;
            }
            a = b;
        }
    }
    if inside && kind == Kind::Area { 0.0 } else { best }
}
/// 1 段の絵。何か描けば true
fn sheet(spot: &Spot, list: &[(&Item, Look, bool)], tex: usize, dpr: f64, pen: Transform, back: Transform) -> (Vec<u8>, bool) {
    let mut map = Pixmap::new(tex as u32, tex as u32).unwrap();
    let size = tex as f64;
    let same = Transform::identity();
    let (mut t, mut any) = (Tracer::default(), false);
    // 同じ画素に重なる、同じ見た目の点は 1 度だけ描く
    let (mut dots, mut last) = (vec![0u64; (tex * tex).div_ceil(64)], None);
    for &(it, look, chosen) in list {
        if it.kind == Kind::Point {
            if last != Some((look, chosen)) {
                dots.fill(0);
                last = Some((look, chosen));
            }
            let r = look.radius as f64 * dpr;
            let Some(disc) = PathBuilder::from_circle(0.0, 0.0, r as f32) else { continue };
            spot.each(it, |p| {
                for q in p {
                    let (x, y) = (q[0] * size, q[1] * size);
                    if x < -PAD || y < -PAD || x > size + PAD || y > size + PAD {
                        continue;
                    }
                    if x >= 0.0 && y >= 0.0 && x < size && y < size {
                        let i = y as usize * tex + x as usize;
                        let (word, bit) = (&mut dots[i / 64], 1 << (i % 64));
                        if *word & bit != 0 {
                            continue;
                        }
                        *word |= bit;
                    }
                    any = true;
                    let at = pen.post_translate(x as f32, y as f32);
                    let (rim, wide) = if chosen { (look.line, 2.5) } else { ([255; 4], 1.0) };
                    map.fill_path(&disc, &ink(look.dot), FillRule::Winding, at, None);
                    map.stroke_path(&disc, &ink(rim), &Stroke { width: (wide * dpr) as f32, ..Default::default() }, at, None);
                }
            });
            continue;
        }
        // 縁は、面の大きさの 2 割まで＝引くほど縁ばかりになって、段の境目で濃さが変わるのを防ぐ
        let mut width = look.width as f64 * dpr;
        if let (Kind::Area, Place::Face(f, _), false) = (it.kind, &it.place, chosen)
            && *f == spot.face
        {
            // 引いて数画素になった面は、箱で塗る（1 つずつ縁を引くと遅い）
            let b = it.bounds.map(|v| v * spot.n * size);
            let (w, h) = (b[2] - b[0], b[3] - b[1]);
            if w < SMALL && h < SMALL {
                let (c, k) = if look.fill[3] > 0 { (look.fill, 1.7) } else { (look.line, 0.5) };
                // 1 画素に満たない面は 1 画素で描き、広げた分だけ薄くする
                let k = k * (w.min(1.0) * h.min(1.0)).max(0.15);
                let c = [c[0], c[1], c[2], (c[3] as f64 * k).min(255.0) as u8];
                if let Some(r) = Rect::from_xywh((b[0] - spot.ix * size) as f32, (b[1] - spot.iy * size) as f32, w.max(1.0) as f32, h.max(1.0) as f32) {
                    map.fill_rect(r, &ink(c), same, None);
                    any = true;
                }
                continue;
            }
            width = width.min(w.min(h).max(SMALL / 2.0) * 0.2);
        }
        let mut pb = PathBuilder::new();
        spot.each(it, |p| t.add(&mut pb, p, it.kind == Kind::Area, size));
        let Some(path) = pb.finish() else { continue };
        any = true;
        if it.kind == Kind::Area && look.fill[3] > 0 {
            map.fill_path(&path, &ink(look.fill), FillRule::EvenOdd, same, None);
        }
        if look.width > 0.0 && look.line[3] > 0 && let Some(path) = path.transform(back) {
            let stroke = |w: f64| Stroke { width: w as f32, line_cap: LineCap::Round, line_join: LineJoin::Round, ..Default::default() };
            if chosen {
                map.stroke_path(&path, &ink([255; 4]), &stroke(width + 2.0 * dpr), pen, None);
            }
            map.stroke_path(&path, &ink(look.line), &stroke(width), pen, None);
        }
    }
    (map.take(), any)
}
/// 押した所の地物
#[derive(Clone, Debug, PartialEq)]
pub struct Hit {
    pub layer: String,
    /// ファイルの中での番号
    pub index: u32,
    pub kind: Kind,
    /// 属性（JSON）
    pub props: String,
}

/// 読む物
pub enum Input {
    Bytes(Vec<u8>),
    File(PathBuf),
}
enum State {
    Reading,
    Shown,
    Failed(String),
}
struct Slot {
    name: String,
    /// 後から来た、古い頼みの答えを捨てる
    turn: u64,
    state: State,
    layer: Option<Arc<Layer>>,
}
type Made = (String, u64, Res<Layer>);
/// 重ねた物の帳面（描く糸が持つ）。読んで並べるのは別の糸
pub struct Overlays {
    slots: Vec<Slot>,
    turn: u64,
    send: Sender<Made>,
    done: Receiver<Made>,
    scene: Arc<Mutex<Arc<Scene>>>,
    arrived: Arc<dyn Fn() + Send + Sync>,
    /// land でまだ知らせていない変化
    changed: bool,
}
impl Overlays {
    pub fn new(arrived: Arc<dyn Fn() + Send + Sync>) -> Overlays {
        let (send, done) = channel();
        Overlays { slots: vec![], turn: 0, send, done, scene: Default::default(), arrived, changed: false }
    }
    pub fn scene(&self) -> Arc<Mutex<Arc<Scene>>> {
        self.scene.clone()
    }
    fn now(&self) -> Arc<Scene> {
        self.scene.lock().unwrap().clone()
    }
    fn work(&self, name: String, turn: u64, f: impl FnOnce(String) -> Res<Layer> + Send + 'static) {
        let (send, arrived) = (self.send.clone(), self.arrived.clone());
        let work = move || {
            let n = name.clone();
            let made = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| f(n))).unwrap_or_else(|_| Err("the data could not be read".into()));
            let _ = send.send((name, turn, made));
            arrived();
        };
        if let Err(e) = std::thread::Builder::new().name("overlay".into()).spawn(move || crate::yielding(work)) {
            log::warn!("overlay: {e}");
        }
    }
    /// 重ねる。同じ名前が在れば入れ替える（読み終わるまで、前の物を見せておく）。新しい物ほど上
    pub fn put(&mut self, name: &str, from: Input, style: &str) {
        self.turn += 1;
        let turn = self.turn;
        match self.slots.iter_mut().find(|s| s.name == name) {
            Some(s) => (s.turn, s.state) = (turn, State::Reading),
            None => self.slots.push(Slot { name: name.into(), turn, state: State::Reading, layer: None }),
        }
        let style = style.to_string();
        self.work(name.into(), turn, move |name| {
            let style = Style::read(&style)?;
            let bytes = match from {
                Input::Bytes(b) => b,
                Input::File(p) => std::fs::read(&p).map_err(|e| e.to_string())?,
            };
            let c = geo::read(&bytes)?;
            drop(bytes);
            Ok(Layer::new(name, Arc::new(Body::new(c)), &style))
        });
    }
    /// 見せ方だけを替える
    pub fn style(&mut self, name: &str, style: &str) -> Res<()> {
        let style = Style::read(style)?;
        let s = self.slots.iter_mut().find(|s| s.name == name).ok_or("no such layer")?;
        let body = s.layer.as_ref().map(|l| l.body.clone()).ok_or("the layer is not ready")?;
        if matches!(s.state, State::Reading) {
            return Err("the layer is being replaced".into());
        }
        self.turn += 1;
        s.turn = self.turn;
        self.work(name.into(), self.turn, move |name| Ok(Layer::new(name, body, &style)));
        Ok(())
    }
    pub fn remove(&mut self, name: &str) {
        self.slots.retain(|s| s.name != name);
        self.changed = true;
        self.publish();
    }
    /// 読み終えた物を受け取る。前に聞いてから何か変わっていれば true
    pub fn land(&mut self) -> bool {
        let mut any = false;
        while let Ok((name, turn, made)) = self.done.try_recv() {
            let Some(s) = self.slots.iter_mut().find(|s| s.name == name && s.turn == turn) else { continue };
            any = true;
            match made {
                Ok(l) => (s.state, s.layer) = (State::Shown, Some(Arc::new(l))),
                Err(e) => {
                    log::warn!("overlay {name}: {e}");
                    s.state = State::Failed(e);
                }
            }
        }
        if any {
            self.publish();
        }
        any | std::mem::take(&mut self.changed)
    }
    fn publish(&mut self) {
        let was = self.now();
        let layers: Vec<Arc<Layer>> = self.slots.iter().filter_map(|s| s.layer.clone()).collect();
        // 入れ替わった層の番号は、もう別の地物かもしれない
        let same = |name: &str| {
            let of = |l: &[Arc<Layer>]| l.iter().find(|l| l.name == name).map(|l| Arc::as_ptr(&l.body));
            of(&was.layers) == of(&layers)
        };
        let chosen = was.chosen.clone().filter(|c| same(&c.0));
        *self.scene.lock().unwrap() = Arc::new(Scene { stamp: was.stamp + 1, layers, chosen });
    }
    /// 選んだ印を付け替える。変わったら、前と後の重ね方＝印の掛からないタイルは描き直さなくてよい
    pub fn choose(&mut self, to: Option<Key>) -> Option<(u64, u64, impl Fn(Id) -> bool + use<>)> {
        let was = self.now();
        if was.chosen == to {
            return None;
        }
        let new = Arc::new(Scene { stamp: was.stamp + 1, layers: was.layers.clone(), chosen: to });
        *self.scene.lock().unwrap() = new.clone();
        Some((was.stamp, new.stamp, move |id| was.marks(id) || new.marks(id)))
    }
    /// 押した所を探す物。重ねた物が無ければ None
    pub fn seeker(&self, lon: f64, lat: f64, reach: f64) -> Option<impl FnOnce() -> Option<Hit> + Send + use<>> {
        let s = self.now();
        (!s.layers.is_empty()).then(|| move || s.find(lon, lat, reach))
    }
    /// 西・南・東・北
    pub fn bounds(&self, name: &str) -> Option<[f64; 4]> {
        self.slots.iter().find(|s| s.name == name)?.layer.as_ref()?.body.bounds
    }
    pub fn credits(&self) -> impl Iterator<Item = &str> {
        self.slots.iter().filter_map(|s| s.layer.as_ref()).map(|l| l.body.credit.as_str()).filter(|c| !c.is_empty())
    }
    /// 一覧（JSON・下から上の順）
    pub fn list(&self) -> String {
        let all = self.slots.iter().map(|s| {
            let mut o = serde_json::json!({"name": s.name, "state": match s.state { State::Reading => "reading", State::Shown => "shown", State::Failed(_) => "error" }});
            if let State::Failed(e) = &s.state {
                o["message"] = e.as_str().into();
            }
            if let Some(l) = &s.layer {
                o["count"] = l.body.props.len().into();
                if let Some(b) = l.body.bounds {
                    o["bounds"] = b.to_vec().into();
                }
            }
            o
        });
        Value::Array(all.collect()).to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn scene(json: &str, style: &str) -> Scene {
        let body = Arc::new(Body::new(geo::read(json.as_bytes()).unwrap()));
        Scene { stamp: 1, layers: vec![Arc::new(Layer::new("a".into(), body, &Style::read(style).unwrap()))], chosen: None }
    }
    fn tile(order: u32, lon: f64, lat: f64) -> (Id, f64, f64) {
        let (f, x, y) = lon_lat_to_xyf(lon, lat);
        let n = (1u64 << order) as f64;
        (Id::of(order, f, (x * n) as u32, (y * n) as u32), (x * n).fract(), (y * n).fract())
    }
    /// その経緯度の画素の濃さ（0〜255）
    fn alpha(s: &Scene, order: u32, lon: f64, lat: f64) -> u8 {
        let (id, u, v) = tile(order, lon, lat);
        s.paint(id, 1.0).map_or(0, |p| p[0][((v * TEX as f64) as usize * TEX + (u * TEX as f64) as usize) * 4 + 3])
    }
    #[test]
    fn colors_are_read() {
        for (s, c) in [("#f00", [255, 0, 0, 255]), ("06C", [0, 102, 204, 255]), ("#11223344", [17, 34, 51, 68]), ("rgba(1, 2, 3, 0.5)", [1, 2, 3, 128]), ("Orange", [255, 165, 0, 255])] {
            assert_eq!(css(s), Some(c), "{s}");
        }
        assert_eq!(css("nonsense"), None);
    }
    /// 面の中だけが塗られ、穴は空き、どの段でも同じ所に在る
    #[test]
    fn an_area_is_painted_where_it_is() {
        let s = scene(r#"{"type":"Polygon","coordinates":[[[139,35],[140,35],[140,36],[139,36],[139,35]],[[139.4,35.4],[139.6,35.4],[139.6,35.6],[139.4,35.6],[139.4,35.4]]]}"#, "");
        for order in [3, 6, 9, 14, 18] {
            assert_eq!(alpha(&s, order, 139.2, 35.2), 102, "{order}");
            assert_eq!(alpha(&s, order, 138.8, 35.2), 0, "{order}");
            assert_eq!(alpha(&s, order, 139.5, 35.5), 0, "{order}");
        }
        assert!(s.paint(tile(9, 130.0, 35.0).0, 1.0).is_none());
        assert_eq!(s.paint(tile(9, 139.2, 35.2).0, 1.0).unwrap().len(), 10);
    }
    /// 基底の面の境・日付変更線・極をまたぐ面も、切れ目なく塗る
    #[test]
    fn areas_cross_every_edge() {
        let s = scene(r#"{"type":"Polygon","coordinates":[[[80,-20],[100,-20],[100,20],[80,20],[80,-20]]]}"#, r#"{"width":0}"#);
        for (i, j) in (0..18).flat_map(|i| (0..38).map(move |j| (81.0 + i as f64, -19.0 + j as f64))) {
            assert!(alpha(&s, 3, i + 0.13, j + 0.17) > 90, "{i} {j}");
        }
        for order in [2, 7] {
            assert_eq!(alpha(&s, order, 78.0, 0.3), 0);
            assert_eq!(alpha(&s, order, -90.0, 0.3), 0);
        }
        let s = scene(r#"{"type":"Polygon","coordinates":[[[170,-10],[-170,-10],[-170,10],[170,10],[170,-10]]]}"#, r#"{"width":0}"#);
        for lon in [171.0, 179.9, -179.9, -171.0] {
            assert!(alpha(&s, 4, lon, 3.3) > 90, "{lon}");
        }
        assert_eq!(alpha(&s, 4, 160.0, 3.3), 0);
        let s = scene(r#"{"type":"Polygon","coordinates":[[[-180,-70],[-90,-70],[0,-70],[90,-70],[179,-70],[-180,-70]]]}"#, r#"{"width":0}"#);
        for lon in [-170.0, -50.0, 50.0, 170.0] {
            assert!(alpha(&s, 3, lon, -80.0) > 90, "{lon}");
            assert_eq!(alpha(&s, 3, lon, -60.0), 0, "{lon}");
        }
    }
    /// 隣り合うタイルの縁で、線の濃さが続く（基底の面の境でも）
    #[test]
    fn lines_meet_at_the_seams() {
        // 経度 90 度・赤道の近くに、基底の面の角が在る
        let s = scene(r#"{"type":"LineString","coordinates":[[89.9,0.02],[90.1,0.03]]}"#, r#"{"width":4}"#);
        for i in 0..400 {
            let t = (i as f64 + 0.5) / 400.0;
            assert!(alpha(&s, 9, 89.9 + 0.2 * t, 0.02 + 0.01 * t) > 200, "{t}");
        }
    }
    #[test]
    fn a_tap_prefers_points_then_lines() {
        let s = scene(
            r#"{"type":"FeatureCollection","features":[
            {"type":"Feature","properties":{"n":"area"},"geometry":{"type":"Polygon","coordinates":[[[139,35],[140,35],[140,36],[139,36]]]}},
            {"type":"Feature","properties":{"n":"line"},"geometry":{"type":"LineString","coordinates":[[139.2,35.5],[139.8,35.5]]}},
            {"type":"Feature","properties":{"n":"dot"},"geometry":{"type":"Point","coordinates":[139.5,35.5]}}]}"#,
            "",
        );
        let at = |lon, lat| s.find(lon, lat, 50.0).map(|h| h.index);
        assert_eq!([at(139.5001, 35.5001), at(139.3, 35.5003), at(139.3, 35.51), at(138.9, 35.5)], [Some(2), Some(1), Some(0), None]);
        // 面をまたぐ物も
        let s = scene(r#"{"type":"Polygon","coordinates":[[[80,-20],[100,-20],[100,20],[80,20],[80,-20]]]}"#, "");
        assert!(s.find(95.0, 3.0, 10.0).is_some() && s.find(75.0, 3.0, 10.0).is_none());
    }
    #[test]
    fn styles_choose_color_and_order() {
        let s = Style::read(r##"{"by":"k","colors":{"b":"#00f","10":"#0f0","2":"#f00"},"color":null}"##).unwrap();
        assert_eq!(s.look(r#"{"k":2}"#).unwrap().0, 0);
        assert_eq!(s.look(r#"{"k":"10"}"#).unwrap().1.line, [0, 255, 0, 255]);
        assert_eq!(s.look(r#"{"k":"b"}"#).unwrap().0, 2);
        assert!(s.look(r#"{"k":"z"}"#).is_none());
        let own = Style::read("").unwrap().look(r##"{"fill":"#123456","fill-opacity":0.5,"stroke-width":"3"}"##).unwrap().1;
        assert_eq!((own.fill, own.line, own.width), ([0x12, 0x34, 0x56, 128], [0x12, 0x34, 0x56, 255], 3.0));
    }
    #[test]
    fn the_list_tells_what_happened() {
        let mut o = Overlays::new(Arc::new(|| {}));
        o.put("good", Input::Bytes(br#"{"type":"Point","coordinates":[139,35]}"#.to_vec()), "");
        o.put("bad", Input::Bytes(b"hello".to_vec()), "");
        let t = std::time::Instant::now();
        while o.list().contains("reading") && t.elapsed().as_secs() < 5 {
            o.land();
            std::thread::yield_now();
        }
        assert!(o.list().contains(r#""name":"good","state":"shown","count":1"#) && o.list().contains(r#""state":"error""#), "{}", o.list());
        assert_eq!(o.bounds("good"), Some([139.0, 35.0, 139.0, 35.0]));
        let (a, b, touched) = o.choose(Some(("good".into(), 0))).unwrap();
        assert!(b > a && touched(tile(8, 139.0, 35.0).0) && !touched(tile(8, 130.0, 35.0).0));
        o.remove("good");
        assert!(o.now().layers.is_empty() && o.now().chosen.is_none());
    }
}
