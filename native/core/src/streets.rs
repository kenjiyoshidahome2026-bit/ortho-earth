//! 線に沿う名前（道・鉄道・川）：別の糸で線をつないで名前を付け、画面の線に沿って字を 1 つずつ置く（v3/src/streets.ts から）。
//! 道路番号の標識も、同じ線の上に立てる。
use crate::bundle::Res;
use crate::camera::Eye;
use crate::data::{Data, NamedLine};
use crate::gpu::{Cell, Gpu, Stamp};
use crate::labels::{Ask, Key, Look, REST, Taken};
use crate::math::*;
use crate::names::{Names, say};
use crate::signs::{Sign, in_japan, signs};
use crate::style::style;
use std::collections::{HashMap, HashSet};
use std::f64::consts::PI;

/// 同じ線の名前の間隔（目盛り px）
const GAP: f64 = 300.0;
/// 一度に出す名前の数と、置けるかを試す数
const MOST: usize = 120;
const TRIES: usize = 600;
/// 隣の字との折れがこれより大きければ置かない（ラジアン）
const BEND: f64 = 0.6;

/// 名前を持つ線 1 本
pub struct Street {
    kind: usize,
    text: String,
    /// 同じ名前の印（受け取った時に付ける）
    name: u32,
    chars: Vec<char>,
    /// 名前ではなく、標識を並べる線（glyphs は Streets.plates での番号）
    signs: Vec<Sign>,
    /// chars の字の、Streets.glyphs での番号（受け取った時に付ける）
    glyphs: Vec<u32>,
    /// 名前が要る長さの見積もり（1 px の字での）
    least: f64,
    /// 縦にも組める名前（漢字・かなを含む）
    upright: bool,
    /// 地中のトンネル：傾けると名前を消す
    deep: bool,
    line: Vec<V3>,
    /// 頭からの長さ（m）
    run: Vec<f64>,
    center: V3,
    r: f64,
    spots: Map<u64, Spot>,
    /// 動いている間、このコマまでは見ない
    idle: u64,
}
#[derive(Clone, Copy, Default)]
struct Spot {
    alpha: f64,
    seen: u64,
    back: bool,
    look: Look,
    /// 置けなかったコマ（0＝無い）
    failed: u64,
}
/// 字 1 つ：幅（1 px の字での）と、大きさごとの絵
struct Glyph {
    c: char,
    width: Option<f64>,
    cells: Vec<(u32, Cell)>,
}
/// 同じ名前の線を、2 本だけが出会う端でつなぐ（束は橋やトンネルで線を分けている＝つながないと名前が収まらない）
pub fn chain(lines: Vec<Vec<[f32; 2]>>) -> Vec<Vec<[f32; 2]>> {
    let key = |p: &[f32; 2]| p.map(|v| (v * 16384.0).round() as i32);
    let mut ends: HashMap<[i32; 2], Vec<usize>> = HashMap::new();
    for (i, l) in lines.iter().enumerate() {
        ends.entry(key(&l[0])).or_default().push(i);
        ends.entry(key(l.last().unwrap())).or_default().push(i);
    }
    let mut meets: Vec<[i32; 2]> = ends.iter().filter(|(_, e)| e.len() == 2).map(|(k, _)| *k).collect();
    meets.sort_unstable();
    let mut all: Vec<Option<Vec<[f32; 2]>>> = lines.into_iter().map(Some).collect();
    for k in meets {
        let (i, j) = (ends[&k][0], ends[&k][1]);
        if i == j {
            continue;
        }
        let (Some(mut a), Some(mut b)) = (all[i].take(), all[j].take()) else { unreachable!("a line is always found by its ends") };
        if key(a.last().unwrap()) != k {
            a.reverse();
        }
        if key(&b[0]) != k {
            b.reverse();
        }
        let far = key(b.last().unwrap());
        a.extend_from_slice(&b[1..]);
        for e in ends.get_mut(&far).unwrap() {
            if *e == j {
                *e = i;
            }
        }
        all[i] = Some(a);
    }
    all.into_iter().flatten().collect()
}
/// 細長い面（広い川）の真ん中を通る線。丸い面（池）からは作らない。
/// 一番長い向きに沿って輪切りにし、切り口の真ん中をつなぐ。切り口が途切れるか、急に飛べば、線を分ける
pub fn spine(ring: &[[f32; 2]]) -> Vec<Vec<[f32; 2]>> {
    const CUTS: usize = 40;
    let ring = if ring.len() > 1 && ring[0] == ring[ring.len() - 1] { &ring[1..] } else { ring };
    if ring.len() < 3 {
        return vec![];
    }
    // 向き：一番離れた 2 点（重心から一番遠い点と、そこから一番遠い点）
    let n = ring.len() as f32;
    let mid = ring.iter().fold([0.0; 2], |a, p| [a[0] + p[0] / n, a[1] + p[1] / n]);
    let far = |q: [f32; 2]| *ring.iter().max_by(|a, b| (a[0] - q[0]).hypot(a[1] - q[1]).total_cmp(&(b[0] - q[0]).hypot(b[1] - q[1]))).unwrap();
    let a = far(mid);
    let b = far(a);
    let long = (b[0] - a[0]).hypot(b[1] - a[1]);
    if long < 1e-4 {
        return vec![];
    }
    let e = [(b[0] - a[0]) / long, (b[1] - a[1]) / long];
    let flat: Vec<[f32; 2]> = ring.iter().map(|p| [(p[0] - a[0]) * e[0] + (p[1] - a[1]) * e[1], (p[1] - a[1]) * e[0] - (p[0] - a[0]) * e[1]]).collect();
    let area: f32 = (0..flat.len()).map(|i| (flat[i], flat[(i + 1) % flat.len()])).map(|(p, q)| p[0] * q[1] - q[0] * p[1]).sum::<f32>().abs() / 2.0;
    if area * 5.0 > long * long {
        return vec![];
    }
    let (mut out, mut now): (Vec<Vec<[f32; 2]>>, Vec<[f32; 2]>) = (vec![], vec![]);
    let gap = long / CUTS as f32;
    for i in 0..CUTS {
        let x = (i as f32 + 0.5) * gap;
        let mut cross: Vec<f32> = (0..flat.len()).map(|i| (flat[i], flat[(i + 1) % flat.len()])).filter(|(p, q)| (p[0] > x) != (q[0] > x)).map(|(p, q)| p[1] + (q[1] - p[1]) * (x - p[0]) / (q[0] - p[0])).collect();
        cross.sort_by(f32::total_cmp);
        let cuts = cross.chunks_exact(2).map(|c| ((c[0] + c[1]) / 2.0, c[1] - c[0]));
        // 前の点に一番近い切り口。初めは一番広い所
        let next = match now.last() {
            Some(l) => cuts.min_by(|a, b| (a.0 - l[1]).abs().total_cmp(&(b.0 - l[1]).abs())).filter(|c| (c.0 - l[1]).abs() < gap * 2.5),
            None => cuts.max_by(|a, b| a.1.total_cmp(&b.1)),
        };
        match next {
            Some(c) => now.push([x, c.0]),
            None => out.push(std::mem::take(&mut now)),
        }
    }
    out.push(now);
    out.retain(|l| l.len() > 3);
    for l in &mut out {
        // 両岸のでこぼこをならす
        for _ in 0..2 {
            let y: Vec<f32> = l.iter().map(|p| p[1]).collect();
            for i in 1..y.len() - 1 {
                l[i][1] = (y[i - 1] + 2.0 * y[i] + y[i + 1]) / 4.0;
            }
        }
        for p in l {
            *p = [a[0] + p[0] * e[0] - p[1] * e[1], a[1] + p[0] * e[1] + p[1] * e[0]];
        }
    }
    out
}
fn cjk(c: char) -> bool {
    matches!(c as u32, 0x3040..=0x30ff | 0x3400..=0x9fff | 0xf900..=0xfaff)
}
/// 縦に組む時も線に沿って寝かせる字（数字・英字・長音・括弧）
fn lies(c: char) -> bool {
    (c as u32) < 0x250 || "ー〜～（）「」・−".contains(c)
}
/// 1 枚のタイルの、名前を持つ線
pub fn build(data: &Data, id: Id, lang: &str, plates: bool) -> Res<Vec<Street>> {
    let found = data.named(id, lang)?;
    if found.is_empty() {
        return Ok(vec![]);
    }
    let dem = data.heights(id)?;
    type Group = (Names, Vec<Sign>, Vec<Vec<[f32; 2]>>);
    let mut groups: HashMap<(usize, String, String), Group> = HashMap::new();
    let (lon, lat) = id.lon_lat(0.5, 0.5);
    let japan = in_japan(lon, lat);
    for NamedLine { layer, kind, names, tunnel, refs, detail, parts } in found {
        let Some(k) = style().streets.iter().position(|s| s.layer == layer && (s.kinds.is_empty() || s.kinds.contains(&kind))) else { continue };
        // 地中のトンネルは、口の組ごとに別の線にする
        let parts = parts.into_iter().filter(|p| p.len() > 1);
        let signs = if plates && (kind == "highway" || kind == "major_road") { signs(&refs, &detail, japan) } else { vec![] };
        if !signs.is_empty() {
            let key = signs.iter().fold("#".to_string(), |s, q| s + &format!("{:?}{} ", q.kind, q.text));
            groups.entry((k, key, tunnel.clone())).or_insert_with(|| (Names::default(), signs, vec![])).2.extend(parts.clone());
        }
        if !names.local.is_empty() {
            groups.entry((k, names.local.clone(), tunnel)).or_insert_with(|| (names, vec![], vec![])).2.extend(parts);
        }
    }
    let mut out = vec![];
    for ((kind, key, tunnel), (names, signs, lines)) in groups {
        let text = if signs.is_empty() { say(&names, lang, None).trim().to_string() } else { key };
        if text.is_empty() {
            continue;
        }
        for l in chain(lines) {
            let line: Vec<V3> = l.iter().map(|p| (p[0] as f64, p[1] as f64)).map(|(u, v)| id.point(u, v, dem.at(u, v).max(0.0))).collect();
            let mut run = vec![0.0];
            for w in line.windows(2) {
                run.push(run.last().unwrap() + len(sub(w[1], w[0])));
            }
            let (mut lo, mut hi) = ([f64::MAX; 3], [f64::MIN; 3]);
            for p in &line {
                for k in 0..3 {
                    (lo[k], hi[k]) = (lo[k].min(p[k]), hi[k].max(p[k]));
                }
            }
            let chars: Vec<char> = if signs.is_empty() { text.chars().collect() } else { vec![] };
            // 標識は、線が画面で 60 より長ければ立てる
            let least = if signs.is_empty() { chars.iter().map(|&c| if (c as u32) < 0x1100 { 0.5 } else { 1.0 }).sum() } else { 60.0 / style().streets[kind].size };
            out.push(Street { name: 0, glyphs: vec![], least, signs: signs.clone(), kind, upright: chars.iter().any(|&c| cjk(c)), chars, text: text.clone(), deep: !tunnel.is_empty(), line, run, center: mul(along(lo, hi, 1.0), 0.5), r: len(sub(hi, lo)) / 2.0, spots: Map::default(), idle: 0 });
        }
    }
    Ok(out)
}
impl Street {
    fn keep(&mut self, m: f64, spot: Spot, f: u64) {
        if self.spots.len() > 64 {
            self.spots.retain(|_, q| q.seen.max(q.failed) + 30 > f);
        }
        self.spots.insert(m.to_bits(), spot);
    }
    fn total(&self) -> f64 {
        *self.run.last().unwrap()
    }
    /// 頭から m メートルの所の、前の頂点の番号
    fn before(&self, m: f64) -> usize {
        self.run.partition_point(|&r| r <= m).clamp(1, self.run.len() - 1) - 1
    }
    fn point(&self, m: f64) -> V3 {
        let i = self.before(m);
        let t = (m - self.run[i]) / (self.run[i + 1] - self.run[i]).max(1e-9);
        along(self.line[i], sub(self.line[i + 1], self.line[i]), t)
    }
    /// 線の m の所を真ん中に、字を画面の線に沿って並べる：字ごとの x・y・角度。収まらない・折れ過ぎなら None
    fn layout(&self, m: f64, mid: (f64, f64), eye: &Eye, size: f64, widths: &[f64], back: &mut bool, known: bool) -> Option<Vec<(f64, f64, f64)>> {
        let i0 = self.before(m);
        let high = |i: usize| (if lies(self.chars[i]) { widths[i] } else { 1.08 }) * size;
        let tall: f64 = (0..self.chars.len()).map(high).sum();
        let wide = widths.iter().sum::<f64>() * size;
        let need = (if self.upright { tall.max(wide) } else { wide }) / 2.0 + size * 0.8;
        // 真ん中から片側へ、画面の長さが足りるまで頂点をたどる
        let walk = |at: &mut dyn Iterator<Item = usize>| -> Option<Vec<(f64, f64)>> {
            let (mut out, mut sum) = (Vec::with_capacity(32), 0.0);
            out.push(mid);
            for i in at {
                let (x, y, _) = eye.screen(self.line[i])?;
                let p = *out.last().unwrap();
                let l = (x - p.0).hypot(y - p.1);
                if l < 0.01 {
                    continue;
                }
                out.push((x, y));
                sum += l;
                if sum >= need {
                    return Some(out);
                }
            }
            None
        };
        let mut p = walk(&mut (0..=i0).rev())?;
        let b = walk(&mut (i0 + 1..self.line.len()))?;
        p.reverse();
        let middle = p.len() - 1;
        p.extend_from_slice(&b[1..]);
        let mut cum = Vec::with_capacity(p.len());
        cum.push(0.0);
        for w in p.windows(2) {
            cum.push(cum.last().unwrap() + (w[1].0 - w[0].0).hypot(w[1].1 - w[0].1));
        }
        let zero = cum[middle];
        let on = |q: f64| {
            let i = cum.partition_point(|&c| c < q).clamp(1, cum.len() - 1);
            let t = (q - cum[i - 1]) / (cum[i] - cum[i - 1]).max(1e-6);
            (p[i - 1].0 + (p[i].0 - p[i - 1].0) * t, p[i - 1].1 + (p[i].1 - p[i - 1].1) * t)
        };
        let (a, b) = (on(zero - wide / 2.0), on(zero + wide / 2.0));
        let (dx, dy) = (b.0 - a.0, b.1 - a.1);
        let down = self.upright && dy.abs() > dx.abs();
        // 読む向き：縦書きは上から下・横は左から右。縦に近い線では、前のコマの向きを保つ（小さな揺れで裏返らない）
        let (main, side) = if down { (dy, 0.0) } else { (dx, dy.abs() * 0.11) };
        *back = if known { main < if *back { side } else { -side } } else { main < 0.0 };
        let sign = if *back { -1.0 } else { 1.0 };
        let mut s = -(if down { tall } else { wide }) / 2.0;
        let mut prev: Option<f64> = None;
        let mut out = Vec::with_capacity(self.chars.len());
        for i in 0..self.chars.len() {
            let w = if down { high(i) } else { widths[i] * size };
            let c = s + w / 2.0;
            let o = w.max(size * 1.5) / 2.0;
            let (at, u, v) = (on(zero + sign * c), on(zero + sign * (c - o)), on(zero + sign * (c + o)));
            let a = (v.1 - u.1).atan2(v.0 - u.0);
            if prev.is_some_and(|p| ((a - p + PI).rem_euclid(2.0 * PI) - PI).abs() > BEND) {
                return None;
            }
            prev = Some(a);
            s += w;
            out.push((at.0, at.1, if down && !lies(self.chars[i]) { a - PI / 2.0 } else { a }));
        }
        Some(out)
    }
}
/// このコマの様子
pub struct Scene<'a> {
    /// 太陽の向き（夜の所の字を明るくする）
    pub sun: Option<V3>,
    pub eye: &'a Eye,
    pub zoom: f64,
    pub pitch: f64,
    pub dpr: f64,
    pub frame: u64,
    /// 1 コマで濃くなる分・全体の濃さ
    pub step: f64,
    pub veil: f64,
    /// 前のコマから目が動いたか
    pub moving: bool,
    /// 隠れているか（どれか 1 点でも, 足元の周りの数えない広さ m, 前の答え）。傾けていなければ None
    pub behind: Option<&'a dyn Fn(&[V3], f64, Look) -> Look>,
}
#[derive(Default)]
pub struct Streets {
    /// 直近のコマ：要るタイルの線の数・置けそうな所の数・実際に試した数
    pub work: [usize; 3],
    glyphs: Vec<Glyph>,
    /// 前のコマに立っていた標識：名前の印・画面の場所・濃さ
    stood: Vec<(u32, (f64, f64), f64)>,
    /// 標識と、その絵・描けなかった印
    plates: Vec<(Sign, Option<Cell>, bool)>,
    index: Map<char, u32>,
    names: HashMap<String, u32>,
    bad: HashSet<(char, u32)>,
}
impl Streets {
    fn number(&mut self, c: char) -> u32 {
        *self.index.entry(c).or_insert_with(|| {
            self.glyphs.push(Glyph { c, width: None, cells: vec![] });
            self.glyphs.len() as u32 - 1
        })
    }
    /// 届いた線の字に番号を付ける
    pub fn welcome(&mut self, l: &mut [Street]) {
        if self.names.len() > 20000 {
            self.names.clear(); // 前からの線と印が違っても、同じ名前が近くに 2 つ出るだけ
        }
        for s in l {
            let n = self.names.len() as u32;
            s.name = *self.names.entry(s.text.clone()).or_insert(n);
            if !s.signs.is_empty() {
                let of = |q: &Sign| {
                    self.plates.iter().position(|p| p.0 == *q).unwrap_or_else(|| {
                        self.plates.push((q.clone(), None, false));
                        self.plates.len() - 1
                    }) as u32
                };
                s.glyphs = s.signs.iter().map(of).collect();
                continue;
            }
            s.glyphs = s.chars.iter().map(|&c| self.number(c)).collect();
        }
    }
    pub fn take_sign(&mut self, n: u32, made: Option<Cell>) {
        let p = &mut self.plates[n as usize];
        (p.1, p.2) = (made, made.is_none());
    }
    /// 絵になった字を受け取る
    pub fn take(&mut self, c: char, step: u32, made: Option<(Cell, f64)>) {
        match made {
            Some((cell, width)) => {
                let n = self.number(c) as usize;
                let g = &mut self.glyphs[n];
                g.width = Some(width);
                g.cells.retain(|(s, _)| *s != step);
                g.cells.push((step, cell));
            }
            None => {
                self.bad.insert((c, step));
            }
        }
    }
    /// 地名が取った所を避けて、線の名前を置く。戻り＝出した数と、まだ動いている途中か
    pub fn place(&mut self, gpu: &mut Gpu, v: &Scene, tiles: &mut [&mut Vec<Street>], taken: &mut Taken, out: &mut Vec<Stamp>, asks: &mut Vec<Ask>) -> (usize, bool) {
        let (eye, f, st) = (v.eye, v.frame, &style().streets);
        let (tx, ty) = (eye.w / 2.0 / eye.focal, eye.h / 2.0 / eye.focal);
        // 遠くの道は溶けて消える（ground.wgsl）＝その上に名前だけを残さない
        let far = eye.dist * (6.0 - 4.5 * smoothstep(30.0, 60.0, v.pitch)).min(1.6);
        // 地中のトンネルの線が薄くなったら、名前も消す
        let (a, b) = style().bore;
        let sunk = smoothstep(a, b, -dot(eye.fwd, unit(eye.pos))) < 0.5;
        struct Try {
            tile: usize,
            at: usize,
            m: f64,
            p: V3,
            z: f64,
            here: (f64, f64),
            alpha: f64,
            length: usize,
            /// 小さいほど先に置く
            kind: usize,
            /// 標識：前のコマに立っていた同じ標識からの近さ（遠ければ 60）と、その濃さ
            near: f64,
        }
        let stood = std::mem::take(&mut self.stood);
        let mut list: Vec<Try> = vec![];
        for (tile, t) in tiles.iter_mut().enumerate() {
            for (at, s) in t.iter_mut().enumerate() {
                if v.moving && s.idle > f {
                    continue;
                }
                let look = &st[s.kind];
                if v.zoom < look.from || (s.deep && sunk) {
                    continue;
                }
                let d = sub(s.center, eye.pos);
                let z = dot(d, eye.fwd);
                let (near, total) = (len(d) - s.r, s.total());
                if total * eye.focal / eye.dist.max(near) < s.least * look.size
                    || z < -s.r
                    || near > far
                    || dot(d, eye.right).abs() - s.r * 1.5 > (z + s.r) * tx
                    || dot(d, eye.up).abs() - s.r * 1.5 > (z + s.r) * ty
                {
                    s.idle = f + 5 + at as u64 % 4; // 短すぎるか画面の外＝少し休む
                    continue;
                }
                // 置く所は線の 2 等分・4 等分…の点。寄るほど間の点が増えるだけ＝前からの名前は動かない
                let n = (total * eye.focal / eye.dist / GAP).log2().round().clamp(1.0, 12.0).exp2() as u32;
                // 標識は 4 倍細かい点で、空いた所を探す（Web 版は名前と同じ点で競う＝名前の有る道では、ほとんど出ない）
                let n = if s.signs.is_empty() { n } else { n * 4 };
                for i in 1..n {
                    let m = i as f64 / n as f64;
                    let old = s.spots.get(&m.to_bits());
                    if v.moving && old.is_some_and(|q| q.failed > 0 && q.failed + REST > f && !(q.seen + 1 == f && q.alpha > 0.0)) {
                        continue;
                    }
                    let p = s.point(m * total);
                    let Some((x, y, z)) = eye.screen(p) else { continue };
                    if x < 0.0 || x > eye.w || y < 0.0 || y > eye.h || z > far {
                        continue;
                    }
                    let mut alpha = old.filter(|q| q.seen + 1 == f).map_or(0.0, |q| q.alpha);
                    // 標識：地図の段が替わって線が新しくなっても、立っていた所のすぐ側に、同じ濃さで残す
                    let mut near = 60.0;
                    if !s.signs.is_empty() {
                        for o in stood.iter().filter(|o| o.0 == s.name) {
                            let d = (o.1.0 - x).hypot(o.1.1 - y);
                            if d < near {
                                near = d;
                                alpha = f64::max(alpha, o.2);
                            }
                        }
                    }
                    // 立っている標識は、同じ種類の道の新しい名前に場所を譲らない
                    let kind = if s.signs.is_empty() { s.kind * 3 + 1 } else if alpha > 0.0 { s.kind * 3 } else { s.kind * 3 + 2 };
                    list.push(Try { near, tile, at, m, p, z, here: (x, y), alpha, length: s.line.len(), kind });
                }
            }
        }
        let found = list.len();
        list.sort_unstable_by(|a, b| a.kind.cmp(&b.kind).then(a.near.total_cmp(&b.near)).then(b.alpha.total_cmp(&a.alpha)).then(b.length.cmp(&a.length)).then(a.m.total_cmp(&b.m)).then((a.tile, a.at).cmp(&(b.tile, b.at))));
        let mut placed: Map<u32, Vec<(f64, f64)>> = Map::default();
        let mut wanted: HashSet<(char, u32)> = HashSet::new();
        let (mut count, mut tries, mut fading) = (0, 0, false);
        let (mut widths, mut cells) = (vec![], vec![]);
        for t in list {
            if count >= MOST || tries >= TRIES {
                break;
            }
            let s = &mut tiles[t.tile][t.at];
            if placed.get(&s.name).is_some_and(|l| l.iter().any(|p| (p.0 - t.here.0).hypot(p.1 - t.here.1) < GAP * 0.8)) {
                continue;
            }
            let old = s.spots.get(&t.m.to_bits()).copied().unwrap_or_default();
            let known = old.seen > 0 && old.seen + 1 == f && old.alpha > 0.0;
            let (x, y) = t.here;
            if !known && ((v.moving && old.failed > 0 && old.failed + REST > f) || !taken.free([x - 1.0, y - 1.0, x + 1.0, y + 1.0])) {
                continue;
            }
            tries += 1;
            if !s.signs.is_empty() {
                // 標識：線の上に、横に並べて立てる（道が傾いても寝かせない）
                let (mut cells, mut wait) = (vec![], false);
                for &n in &s.glyphs {
                    let (sign, cell, bad) = &self.plates[n as usize];
                    match cell.filter(|c| gpu.fresh(c)) {
                        Some(c) => cells.push((n, c)),
                        None if !bad => {
                            wait = true;
                            if !asks.iter().any(|a| a.key == Key::Sign(n)) {
                                asks.push(Ask { key: Key::Sign(n), step: 0, text: String::new(), bold: true, sign: Some(sign.clone()) });
                            }
                        }
                        None => {}
                    }
                }
                if wait || cells.is_empty() {
                    continue;
                }
                let wide = cells.iter().map(|c| self.plates[c.0 as usize].0.size().0 + 2.0).sum::<f64>() - 2.0;
                let b = [x - wide / 2.0 - 3.0, y - 13.0, x + wide / 2.0 + 3.0, y + 13.0];
                let mut spot = old;
                let mut fits = b[0] > 0.0 && b[1] > 0.0 && b[2] < eye.w && b[3] < eye.h && taken.free(b);
                let mut unsure = false;
                if fits && let Some(behind) = v.behind {
                    spot.look = behind(&[t.p], 8.0, spot.look);
                    fits = spot.look.seen();
                    unsure = spot.look.pending();
                    fading |= unsure;
                }
                if fits {
                    taken.put(b);
                    count += 1;
                }
                if fits || known {
                    placed.entry(s.name).or_default().push(t.here);
                }
                spot.alpha = ((if known { old.alpha } else if fits { t.alpha } else { 0.0 }) + if fits { v.step } else { -v.step }).clamp(0.0, 1.0);
                if fits {
                    self.stood.push((s.name, t.here, spot.alpha));
                }
                spot.seen = f;
                spot.failed = if fits || unsure { 0 } else { f - (s.name as u64) % 4 };
                s.keep(t.m, spot, f);
                if spot.alpha <= 0.0 {
                    continue;
                }
                fading |= spot.alpha < 1.0;
                let mut left = x - wide / 2.0;
                for (n, cell) in &cells {
                    let sign = &self.plates[*n as usize].0;
                    let (w, (ink, base)) = (sign.size().0, sign.colors());
                    gpu.touch(cell);
                    let (cw, ch) = (cell.w as f64, cell.h as f64);
                    let (mut px, mut py) = ((left + w / 2.0) * v.dpr, y * v.dpr);
                    if !v.moving {
                        // 止まっている時は画素に合わせる＝にじまない
                        (px, py) = ((px - cw / 2.0).round() + cw / 2.0, (py - ch / 2.0).round() + ch / 2.0);
                    }
                    out.push(Stamp::text(cell, [px, py, cw, ch], 0.0, ink, (base, 1.0), (spot.alpha * v.veil) as f32));
                    left += w + 2.0;
                }
                continue;
            }
            // 字がそろうまで待つ
            let size = st[s.kind].size;
            let step = (size * 2.0).round() as u32;
            widths.clear();
            cells.clear();
            for &n in &s.glyphs {
                let g = &self.glyphs[n as usize];
                let c = g.c;
                match g.cells.iter().find(|g| g.0 == step && gpu.fresh(&g.1)) {
                    Some(&(_, cell)) => {
                        widths.push(g.width.unwrap_or(1.0));
                        cells.push(cell);
                    }
                    None if !self.bad.contains(&(c, step)) && wanted.insert((c, step)) => asks.push(Ask { key: Key::Glyph(c), step, text: c.to_string(), bold: false, sign: None }),
                    None => {}
                }
            }
            if cells.len() < s.chars.len() {
                continue;
            }
            let mut spot = old;
            let Some(line) = s.layout(t.m * s.total(), t.here, eye, size, &widths, &mut spot.back, known) else {
                spot.failed = f - t.m.to_bits().count_ones() as u64 % 4; // また試すコマをずらす
                s.spots.insert(t.m.to_bits(), Spot { alpha: 0.0, ..spot });
                continue;
            };
            let h = size * 0.55;
            let mine = || line.iter().map(|c| [c.0 - h, c.1 - h, c.0 + h, c.1 + h]);
            let mut fits = mine().all(|b| b[0] >= 0.0 && b[1] >= 0.0 && b[2] <= eye.w && b[3] <= eye.h && taken.free(b));
            if fits && let Some(behind) = v.behind {
                // 真ん中と両端の 3 点で見る
                let half = widths.iter().sum::<f64>() * size / 2.0 * t.z / eye.focal;
                let m = t.m * s.total();
                spot.look = behind(&[t.p, s.point((m - half).max(0.0)), s.point((m + half).min(s.total()))], 8.0, spot.look);
                fits = spot.look.seen();
                fading |= spot.look.pending();
            }
            if fits {
                mine().for_each(|b| taken.put(b));
                count += 1;
            }
            if fits || known {
                // 消えていく途中の名前の隣へも、同じ名前を出さない（上りと下りの線の間で、一瞬二重に見える）
                placed.entry(s.name).or_default().push(t.here);
            }
            spot.alpha = ((if known { old.alpha } else { 0.0 }) + if fits { v.step } else { -v.step }).clamp(0.0, 1.0);
            spot.seen = f;
            spot.failed = if fits || spot.look.pending() && v.behind.is_some() { 0 } else { f - (s.name as u64) % 4 };
            s.keep(t.m, spot, f);
            if spot.alpha <= 0.0 {
                continue;
            }
            fading |= spot.alpha < 1.0;
            let dark = v.sun.is_some_and(|s| dot(unit(t.p), s) < style().night.words);
            let (ink, halo) = if dark { (style().night.text, style().night.halo) } else { (st[s.kind].color, style().halo) };
            for (&(x, y, a), cell) in line.iter().zip(&cells) {
                gpu.touch(cell);
                out.push(Stamp::text(cell, [x * v.dpr, y * v.dpr, cell.w as f64, cell.h as f64], a, ink, halo, (spot.alpha * v.veil) as f32));
            }
        }
        self.work = [tiles.iter().map(|t| t.len()).sum(), found, tries];
        (count, fading)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wide_rivers_get_a_line_down_the_middle() {
        // 緩く曲がる、幅 0.04 の帯
        let y = |x: f32| 0.5 + 0.1 * (x * 4.0).sin();
        let xs: Vec<f32> = (0..=30).map(|i| i as f32 / 30.0).collect();
        let ring: Vec<[f32; 2]> = xs.iter().map(|&x| [x, y(x) - 0.02]).chain(xs.iter().rev().map(|&x| [x, y(x) + 0.02])).collect();
        let l = spine(&ring);
        assert_eq!(l.len(), 1);
        assert!(l[0].len() > 30 && l[0].iter().all(|p| (p[1] - y(p[0])).abs() < 0.015));
        assert!(spine(&[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]).is_empty());
    }
    #[test]
    fn lines_join_where_only_two_meet() {
        let l = |p: &[[f32; 2]]| p.to_vec();
        // 3 本が 1 列（真ん中は逆向き）→ 1 本
        let one = chain(vec![l(&[[0.0, 0.0], [0.1, 0.0]]), l(&[[0.2, 0.0], [0.1, 0.0]]), l(&[[0.2, 0.0], [0.3, 0.0]])]);
        assert_eq!(one.len(), 1);
        assert_eq!(one[0].len(), 4);
        // 3 本が出会う辻ではつながない・輪は壊れない
        assert_eq!(chain(vec![l(&[[0.0, 0.0], [0.1, 0.1]]), l(&[[0.1, 0.1], [0.2, 0.0]]), l(&[[0.1, 0.1], [0.2, 0.2]])]).len(), 3);
        assert_eq!(chain(vec![l(&[[0.0, 0.0], [0.1, 0.1]]), l(&[[0.1, 0.1], [0.0, 0.0]])]).len(), 1);
    }
}
