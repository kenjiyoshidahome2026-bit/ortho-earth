//! 粗い建物：足形を高さの分だけ持ち上げた箱。屋根の形・窓・影は持たない（v3/src/buildings.ts から）。
//! 別の糸で作り、高い棟から並べておく＝画面で小さく見える棟は、描く数を減らすだけで抜ける。
use crate::bundle::Res;
use crate::camera::Eye;
use crate::data::{Blocks, Data};
use crate::gpu::{Loader, TownMesh};
use crate::math::*;
use crate::sun::{Patch, Reach};
use crate::tiles::Cull;
use std::collections::HashSet;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

/// 頂点の目盛り（m）。段 12 のタイル（1 辺 約 1.6 km）の端から端までが 16 bit に入る
pub const UNIT: f64 = 1.0 / 15.0;
/// 地面の格子と足元のずれを隠すため、壁を下へ延ばす（m）
const SINK: f64 = 4.0;
/// 升の数（縦横）。升ごとにまとめて並べる＝画面の外を描かずに済む
const CELLS: usize = 8;
/// 棟の高さの段（m）
pub const STEPS: [f32; 12] = [3.0, 5.0, 7.0, 9.0, 12.0, 16.0, 22.0, 30.0, 42.0, 60.0, 90.0, 140.0];
/// 出し始める zoom・一度に描くタイルの数・GPU に置いてよい大きさ（バイト）
pub const FROM: f64 = 13.0;
const MOST: usize = 90;
const BUDGET: u64 = 64 << 20;
/// 遠いタイルは、今要る高さのこの割合までの棟だけを作る＝近づいて足りなくなったら作り直す
const SPARE: f32 = 0.5;
/// 描く数を合わせる時に、下限を最大で何倍まで上げるか
const RAISE: f32 = 40.0;
/// 目からこれより近いタイルは、細かい形の束から作る（m）。多すぎて数が収まらない眺めでは、この FINE_LEAST 倍まで縮める
const FINE: f64 = 500.0;
const FINE_LEAST: f64 = 0.3;
/// 注視点までの何倍まで、最大でも何 m まで
const RANGE: f64 = 4.0;
const FARTHEST: f64 = 24000.0;
/// 届いてから立ち上がるまでの秒
const GROW: f32 = 0.4;

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub struct Corner {
    /// タイルの中心から・足元からの高さ（UNIT 刻み）
    pub at: [i16; 4],
    /// 棟の高さ（m）
    pub tall: f32,
}
#[derive(Clone, Copy)]
pub struct Chunk {
    first: u32,
    /// STEPS の各段以上の棟の、三角形の頂点の数。最後は全部
    steps: [u32; STEPS.len() + 1],
    center: [f32; 3],
    r: f32,
}
impl Chunk {
    /// この高さ（m）以上の棟の、三角形の頂点の数
    fn count(&self, least: f32) -> u32 {
        self.steps[STEPS.partition_point(|&s| s <= least).checked_sub(1).unwrap_or(STEPS.len())]
    }
}
#[derive(Default)]
pub struct Town {
    pub corners: Vec<Corner>,
    pub indices: Vec<u32>,
    pub chunks: Vec<Chunk>,
    /// 升（TOPS×TOPS・約 12 m）ごとの、一番高い棟の高さ（1/8 m）＝後ろの地名を隠すのに使う
    pub tops: Vec<u16>,
}
const TOPS: usize = 128;
/// 輪の中に真ん中が入る升を、高さ tall で埋める
fn cap(tops: &mut [u16], ring: &[[f32; 2]], tall: f32) {
    let n = TOPS as f32;
    let (mut lo, mut hi) = ([f32::MAX; 2], [f32::MIN; 2]);
    for p in ring {
        for k in 0..2 {
            (lo[k], hi[k]) = (lo[k].min(p[k] * n), hi[k].max(p[k] * n));
        }
    }
    let span = |k: usize| ((lo[k] - 0.5).ceil().max(0.0) as usize, (hi[k] - 0.5).floor().min(n - 1.0));
    let ((x0, x1), (y0, y1)) = (span(0), span(1));
    if x1 < 0.0 || y1 < 0.0 {
        return;
    }
    let v = (tall * 8.0) as u16;
    for y in y0..=y1 as usize {
        for x in x0..=x1 as usize {
            let (cx, cy) = ((x as f32 + 0.5) / n, (y as f32 + 0.5) / n);
            let mut inside = false;
            for i in 0..ring.len() {
                let (a, b) = (ring[i], ring[(i + 1) % ring.len()]);
                if (a[1] > cy) != (b[1] > cy) && cx < a[0] + (b[0] - a[0]) * (cy - a[1]) / (b[1] - a[1]) {
                    inside = !inside;
                }
            }
            let t = &mut tops[y * TOPS + x];
            if inside {
                *t = (*t).max(v);
            }
        }
    }
}
/// 輪の角を、外れが tol（タイルの 1 辺＝1）に満たない所だけ間引く（Douglas-Peucker）。3 つ未満になるなら、そのまま
fn thinned(ring: &[[f32; 2]], tol: f32) -> Vec<[f32; 2]> {
    let n = ring.len();
    let far = |a: [f32; 2], b: [f32; 2], p: [f32; 2]| {
        let d = [b[0] - a[0], b[1] - a[1]];
        let l = d[0].hypot(d[1]);
        if l > 0.0 { ((p[0] - a[0]) * d[1] - (p[1] - a[1]) * d[0]).abs() / l } else { (p[0] - a[0]).hypot(p[1] - a[1]) }
    };
    if n <= 4 || tol <= 0.0 {
        return ring.to_vec();
    }
    let Some(half) = (1..n).max_by(|&i, &j| far(ring[0], ring[0], ring[i]).total_cmp(&far(ring[0], ring[0], ring[j]))) else { return ring.to_vec() };
    let mut keep = vec![false; n];
    (keep[0], keep[half]) = (true, true);
    let mut todo = vec![(0, half), (half, n)];
    while let Some((a, b)) = todo.pop() {
        let Some(m) = (a + 1..b).max_by(|&i, &j| far(ring[a], ring[b % n], ring[i]).total_cmp(&far(ring[a], ring[b % n], ring[j]))) else { continue };
        if far(ring[a], ring[b % n], ring[m]) >= tol {
            keep[m] = true;
            todo.extend([(a, m), (m, b)]);
        }
    }
    let out: Vec<_> = ring.iter().zip(&keep).filter(|k| *k.1).map(|k| *k.0).collect();
    if out.len() < 3 { ring.to_vec() } else { out }
}
/// 輪の広さ（タイル＝1）
fn area(ring: &[[f32; 2]]) -> f32 {
    (0..ring.len()).map(|i| (ring[i], ring[(i + 1) % ring.len()])).map(|(a, b)| a[0] * b[1] - a[1] * b[0]).sum::<f32>().abs() / 2.0
}
/// 遠いタイルの形を、どれだけ粗くしてよいか（least に対する割合）。作り直すまでに一番近づいた時で、画面の約 0.7 px
const ROUGH: f32 = 0.25;
/// least＝これより低い棟は作らない（m）
pub fn build(data: &Data, id: Id, least: f32, fine: bool) -> Res<Option<Town>> {
    let Some(blocks) = data.blocks(id, fine, false)? else { return Ok(None) };
    let blocks = if fine { blocks } else { simpler(blocks, ROUGH * least / tile_side(id.order) as f32) };
    Ok(raise(&blocks, &data.heights(id)?, id, least, &mut |_, _| {}))
}
/// 遠くの棟の角と、小さい中庭を省く＝同じ三角形の数で、より多くの棟が立つ
fn simpler(mut blocks: Blocks, tol: f32) -> Blocks {
    for p in &mut blocks.prisms {
        let mut first = true;
        p.rings.retain(|r| std::mem::take(&mut first) || area(r) > 16.0 * tol * tol);
        p.rings.iter_mut().for_each(|r| *r = thinned(r, tol));
    }
    blocks
}
/// 棟を立てる。each＝1 棟ごとに、その番号（箱、立体の順）と三角形の始まり
pub fn raise(blocks: &Blocks, dem: &crate::data::Heights, id: Id, least: f32, each: &mut dyn FnMut(usize, usize)) -> Option<Town> {
    let center = id.center();
    let Blocks { prisms, meshes } = blocks;
    // 升の並びは Morton 順＝隣の升が続く
    let mut cells: Vec<Vec<(f32, usize)>> = vec![vec![]; CELLS * CELLS];
    let cell = |x: f32, y: f32| {
        let i = |v: f32| ((v * CELLS as f32) as usize).min(CELLS - 1);
        let spread = |i: usize| (i & 1) | ((i & 2) << 1) | ((i & 4) << 2);
        spread(i(x)) | (spread(i(y)) << 1)
    };
    for (i, p) in prisms.iter().enumerate().filter(|(_, p)| p.tall >= least) {
        cells[cell(p.rings[0][0][0], p.rings[0][0][1])].push((p.tall, i));
    }
    for (i, m) in meshes.iter().enumerate() {
        let tall = m.z.iter().fold(0.0f32, |a, &b| a.max(b));
        if tall < least {
            continue;
        }
        cells[cell(m.xy[0][0], m.xy[0][1])].push((tall, prisms.len() + i));
    }
    let mut t = Town { tops: vec![0; TOPS * TOPS], ..Default::default() };
    let mut cut = earcut::Earcut::new();
    let (mut flat, mut holes, mut roof): (Vec<[f32; 2]>, Vec<u32>, Vec<u32>) = (vec![], vec![], vec![]);
    for list in &mut cells {
        list.sort_by(|a, b| b.0.total_cmp(&a.0));
        let (first, from) = (t.indices.len(), t.corners.len());
        let mut steps = [0; STEPS.len() + 1];
        for &(tall, i) in list.iter() {
            each(i, t.indices.len());
            let mut put = |q: [f32; 2], foot: f64, above: f64| {
                let p = sub(id.point(q[0] as f64, q[1] as f64, foot + above), center);
                let s = |v: f64| (v / UNIT).round() as i16;
                t.corners.push(Corner { at: [s(p[0]), s(p[1]), s(p[2]), s(above)], tall });
            };
            // 坂の下の側でも宙に浮かない
            let under = |foot: f64, q: [f32; 2]| (dem.at(q[0] as f64, q[1] as f64) - foot).clamp(-60.0, 0.0) - SINK;
            let foot = |g: Option<f32>, q: [f32; 2]| g.map_or_else(|| dem.at(q[0] as f64, q[1] as f64), f64::from);
            if let Some(p) = prisms.get(i) {
                flat.clear();
                holes.clear();
                for r in &p.rings {
                    if !flat.is_empty() {
                        holes.push(flat.len() as u32);
                    }
                    flat.extend(r);
                }
                let n = flat.len() as u32;
                cap(&mut t.tops, &p.rings[0], p.top);
                let f = foot(p.ground, flat[0]);
                flat.iter().for_each(|&q| put(q, f, if p.base > 0.0 { p.base as f64 } else { under(f, q) }));
                flat.iter().for_each(|&q| put(q, f, p.top as f64));
                let first = t.corners.len() as u32 - 2 * n;
                let mut a = first;
                for r in &p.rings {
                    let m = r.len() as u32;
                    for i in 0..m {
                        let (p, q) = (a + i, a + (i + 1) % m);
                        t.indices.extend([p, q, q + n, p, q + n, p + n]);
                    }
                    a += m;
                }
                cut.earcut(flat.iter().copied(), &holes, &mut roof);
                t.indices.extend(roof.iter().map(|i| first + n + i));
            } else {
                let m = &meshes[i - prisms.len()];
                m.tris.chunks_exact(3).for_each(|k| cap(&mut t.tops, &[0, 1, 2].map(|i| m.xy[k[i] as usize]), k.iter().map(|&i| m.z[i as usize]).fold(0.0, f32::max)));
                let f = foot(m.ground, m.xy[0]);
                m.xy.iter().zip(&m.z).for_each(|(&q, &z)| put(q, f, if z <= 0.0 { z as f64 + under(f, q) } else { z as f64 }));
                let first = (t.corners.len() - m.z.len()) as u32;
                t.indices.extend(m.tris.iter().map(|i| first + i));
            }
            let n = (t.indices.len() - first) as u32;
            for (s, &least) in steps.iter_mut().zip(&STEPS) {
                if tall >= least {
                    *s = n;
                }
            }
            steps[STEPS.len()] = n;
        }
        if t.indices.len() == first {
            continue;
        }
        let (mut lo, mut hi) = ([f32::MAX; 3], [f32::MIN; 3]);
        for c in &t.corners[from..] {
            for k in 0..3 {
                let v = c.at[k] as f32 * UNIT as f32;
                (lo[k], hi[k]) = (lo[k].min(v), hi[k].max(v));
            }
        }
        let center = [0, 1, 2].map(|k| (lo[k] + hi[k]) / 2.0);
        let r = (0..3).map(|k| (hi[k] - lo[k]).powi(2)).sum::<f32>().sqrt() / 2.0 + 1.0;
        t.chunks.push(Chunk { first: first as u32, steps, center, r });
    }
    (!t.indices.is_empty()).then_some(t)
}

/// どの棟を立てるかの決まり（シェーダーと同じ式）
#[derive(Clone, Copy, Debug)]
pub struct Rule {
    /// 目からの 1 m につき、棟の高さの下限が何 m 上がるか（画面で小さい棟を描かない）
    pub per: f32,
    /// ここより遠くは立てない（m）。手前 3 割で低くなって消える
    pub range: f32,
    /// 真上から見た地図を隠さないための下限（m）。傾けると 0
    pub plain: f32,
    /// 描く数が多すぎる時に per へ掛ける倍率と、全部掛かり始める距離（m）。手前ほど掛けない＝近くの棟（駅の屋根など）を残し、遠くから省く
    pub raise: f32,
    pub full: f32,
    /// それでも多すぎる時に、近い棟にも掛ける倍率
    pub base: f32,
}
/// 遠くだけの倍率はここまで。これより上げると、高い塔しか残らない＝先に近くの低い棟を省く（BASE 倍まで）。それでも多ければ、上限を OVER 倍まで超えてよい
const FAR: f32 = 5.0;
const BASE: f32 = 3.0;
const OVER: f32 = 1.25;
impl Rule {
    /// 省く強さ 1 つ（1〜RAISE）から、遠くと近くの倍率を決める
    fn cut(self, k: f32) -> Rule {
        Rule { raise: k.min(FAR).max(k / BASE), base: (k / FAR).clamp(1.0, BASE), ..self }
    }
    /// small＝この高さ（画面の目盛り px）に満たない棟は描かない
    pub fn new(eye: &Eye, zoom: f64, pitch: f64, small: f64) -> Rule {
        let usual = 150.0 * ((16.6 - zoom) / 1.6).clamp(0.0, 1.0).powf(1.12);
        Rule {
            per: (small / eye.focal) as f32,
            range: (eye.dist * RANGE).min(FARTHEST) as f32,
            plain: (usual * (1.0 - smoothstep(20.0, 45.0, pitch))) as f32,
            raise: 1.0,
            full: (eye.dist * 2.2) as f32,
            base: 1.0,
        }
    }
    pub fn least(&self, d: f32) -> f32 {
        let t = ((d / self.range - 0.7) / 0.3).clamp(0.0, 1.0);
        let raise = (self.raise * (d / self.full).min(1.0).powi(2)).max(self.base);
        (self.per * raise * d).max(self.plain) / (1.0 - t * t * (3.0 - 2.0 * t)).max(1e-3)
    }
}
/// 描く 1 枚
pub struct Lot {
    pub id: Id,
    pub grown: f32,
    /// 三角形の [始まり, 数]
    pub runs: Vec<[u32; 2]>,
}
struct Kept {
    /// 建物が無い番地も覚えておく
    mesh: Option<TownMesh>,
    tops: Vec<u16>,
    least: f32,
    fine: bool,
    used: u64,
    born: Instant,
}
#[derive(Default)]
struct Queue {
    wanted: Vec<(Id, f32, bool)>,
    busy: HashSet<Id>,
    stop: bool,
}
type Shared = Arc<(Mutex<Queue>, Condvar)>;
#[derive(Clone, Debug, Default)]
pub struct Stats {
    pub drawn: usize,
    pub missing: usize,
    pub triangles: u32,
    pub bytes: u64,
    pub failed: u64,
    /// 今の、描く棟の下限（画面の目盛り px）
    pub small: f32,
}
pub struct Towns {
    order: u32,
    kept: Map<Id, Kept>,
    shared: Shared,
    done: Receiver<(Id, f32, bool, Res<Option<(TownMesh, Vec<u16>)>>)>,
    /// 描く三角形の数を合わせるための、下限の倍率
    raise: f32,
    /// 今の FINE と、縮めた時の注視点までの距離（大きく変わったら戻す）
    fine: f64,
    fine_at: f64,
    most: u32,
    retry: Map<Id, (Instant, u32)>,
    frame: u64,
    pub stats: Stats,
}
impl Drop for Towns {
    fn drop(&mut self) {
        self.shared.0.lock().unwrap().stop = true;
        self.shared.1.notify_all();
    }
}
impl Towns {
    /// 建物の束が無ければ None
    /// most＝一度に描く三角形のおよその上限
    pub fn new(data: Arc<Data>, loader: Loader, most: u32, arrived: Arc<dyn Fn() + Send + Sync>) -> Option<Towns> {
        let order = data.block_order()?;
        let shared = Shared::default();
        let (send, done) = channel();
        for n in 0..2 {
            let (shared, send, data, loader, arrived) = (shared.clone(), send.clone(), data.clone(), loader.clone(), arrived.clone());
            let work = move || {
                loop {
                    let (id, least, fine) = {
                        let mut q = shared.0.lock().unwrap();
                        loop {
                            if q.stop {
                                return;
                            }
                            if let Some((id, least, fine)) = q.wanted.pop() {
                                q.busy.insert(id);
                                break (id, least, fine);
                            }
                            q = shared.1.wait(q).unwrap();
                        }
                    };
                    let made = catch_unwind(AssertUnwindSafe(|| build(&data, id, least, fine).map(|t| t.map(|mut t| (std::mem::take(&mut t.tops), t)).map(|(tops, t)| (loader.town(t), tops))))).unwrap_or_else(|_| Err("the buildings could not be built".into()));
                    if send.send((id, least, fine, made)).is_err() {
                        return;
                    }
                    arrived();
                }
            };
            std::thread::Builder::new().name(format!("towns-{n}")).spawn(move || crate::yielding(work)).expect("a thread");
        }
        Some(Towns { order, kept: Map::default(), shared, done, raise: 0.0, fine: FINE, fine_at: 0.0, most, retry: Map::default(), frame: 0, stats: Stats::default() })
    }
    pub fn raised(&self) -> f32 {
        self.raise
    }
    /// 今描いている物と同じ決まり
    pub fn same(&self, rule: Rule) -> Rule {
        rule.cut(self.raise.max(1.0))
    }
    pub fn mesh(&self, id: Id) -> &TownMesh {
        self.kept[&id].mesh.as_ref().unwrap()
    }
    /// 影の絵の 1 枚に入る棟：画面の外で影だけが入って来る物も（持っている分だけ）。least＝これより低い棟は影の絵で潰れる（m）。
    /// 2 つ目＝中身の印（同じなら、影の絵も同じ）
    pub fn cast(&self, reach: &Reach, patch: &Patch, eye: &Eye, rule: &Rule, least: f32) -> (Vec<Lot>, u64) {
        let now = Instant::now();
        // 低い棟を省く強さは、少しずつ動く間は同じと見る
        let mut sign = (self.raise.max(1.0).ln() * 4.0).round() as u64;
        let mut lots = vec![];
        let side = tile_side(self.order) + 300.0;
        for (&id, k) in &self.kept {
            let Some(m) = k.mesh.as_ref().filter(|_| reach.touches(patch, id.center(), side)) else { continue };
            let o = id.center();
            let grown = ((now - k.born).as_secs_f32() / GROW).min(1.0);
            let mut runs: Vec<[u32; 2]> = vec![];
            for c in &m.chunks {
                let p = [0, 1, 2].map(|i| o[i] + c.center[i] as f64);
                if !reach.touches(patch, p, c.r as f64) {
                    continue;
                }
                let d = (len(sub(p, eye.pos)) as f32 - c.r).max(0.0);
                let n = c.count((0.7 * rule.least(d)).max(least));
                match runs.last_mut() {
                    _ if n == 0 => {}
                    Some(r) if r[0] + r[1] == c.first => r[1] += n,
                    _ => runs.push([c.first, n]),
                }
            }
            if runs.is_empty() {
                continue;
            }
            let one = id.npix.wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ (k.least.to_bits() as u64) << 20 ^ grown.to_bits() as u64 ^ (k.fine as u64) << 60;
            sign = sign.wrapping_add(one.wrapping_mul(0xbf58_476d_1ce4_e5b9));
            lots.push(Lot { id, grown, runs });
        }
        (lots, sign)
    }
    pub fn order(&self) -> u32 {
        self.order
    }
    /// その場所に立っている棟の高さ（m）。d＝目からの距離（遠くて描いていない低い棟は数えない）
    pub fn top_at(&self, lon: f64, lat: f64, d: f64, rule: &Rule) -> f64 {
        let (face, x, y) = lon_lat_to_xyf(lon, lat);
        let n = (1u64 << self.order) as f64;
        let (x, y) = (x * n, y * n);
        let Some(k) = self.kept.get(&Id::of(self.order, face, x as u32, y as u32)).filter(|k| !k.tops.is_empty()) else { return 0.0 };
        let c = |v: f64| ((v.fract() * TOPS as f64) as usize).min(TOPS - 1);
        let h = k.tops[c(y) * TOPS + c(x)] as f32 / 8.0;
        if h >= rule.least(d as f32) { h as f64 } else { 0.0 }
    }
    /// 届いた物を受け取る。まだ残っていれば true
    pub fn land(&mut self, until: Instant) -> bool {
        let mut first = true;
        // 遅れているコマでも 1 枚は進める
        while std::mem::take(&mut first) || Instant::now() < until {
            let Ok((id, least, fine, made)) = self.done.try_recv() else { return false };
            self.shared.0.lock().unwrap().busy.remove(&id);
            match made {
                Ok(t) => {
                    self.retry.remove(&id);
                    let (mesh, tops) = t.map_or((None, vec![]), |(m, tops)| (Some(m), tops));
                    self.stats.bytes += mesh.as_ref().map_or(0, |m| m.bytes);
                    let mut new = Kept { mesh, tops, least, fine, used: self.frame, born: Instant::now() };
                    if let Some(old) = self.kept.remove(&id) {
                        self.stats.bytes -= old.mesh.as_ref().map_or(0, |m| m.bytes);
                        new.born = old.born;
                    }
                    self.kept.insert(id, new);
                }
                Err(e) => {
                    log::warn!("buildings {}/{}: {e}", id.order, id.npix);
                    self.stats.failed += 1;
                    let n = self.retry.get(&id).map_or(0, |r| r.1) + 1;
                    self.retry.insert(id, (Instant::now() + Duration::from_secs(1 << n.min(6)), n));
                }
            }
        }
        true
    }
    /// 描く物を近い順に。rule の下限は、描く数に合わせて上げる。2 つ目＝まだ動いている途中
    pub fn pick(&mut self, eye: &Eye, zoom: f64, rule: &mut Rule, mut sphere: impl FnMut(Id) -> (V3, f64)) -> (Vec<Lot>, bool) {
        self.frame += 1;
        let mut found: Vec<(Id, f64)> = vec![];
        let cull = Cull::new(eye);
        if zoom >= FROM {
            let mut todo: Vec<Id> = (0..12).map(|f| Id::new(0, f)).collect();
            while let Some(id) = todo.pop() {
                let (c, r) = sphere(id);
                let r = r + 300.0;
                let d = len(sub(c, eye.pos)) - r;
                if d > rule.range as f64 || cull.hidden(c, r) {
                    continue;
                }
                if id.order < self.order { todo.extend(id.kids()) } else { found.push((id, d)) }
            }
        }
        found.sort_by(|a, b| a.1.total_cmp(&b.1));
        found.truncate(MOST);
        let (mut lots, mut wants, mut growing) = (vec![], vec![], false);
        let now = Instant::now();
        self.stats.triangles = 0;
        // 画面に入る升と、目からの近い方の距離
        let mut seen: Vec<(Id, Vec<(Chunk, f32)>)> = vec![];
        for &(id, d) in &found {
            let need = rule.per * d.max(0.0) as f32; // 傾きや端の決まりでは変えない＝何度も作り直さない
            let Some(k) = self.kept.get_mut(&id) else {
                wants.push((id, need * SPARE, d < self.fine));
                continue;
            };
            k.used = self.frame;
            // 近づいた時に細かくしたタイルは、離れたら粗く戻す＝戻さないと、通って来た道で、同じ眺めの建物の数が変わる
            if k.least > need * 0.7 || (d < self.fine && !k.fine) || (d > self.fine * 1.1 && k.fine) {
                wants.push((id, need * SPARE, d < self.fine));
            }
            let Some(m) = &k.mesh else { continue };
            let o = sub(id.center(), eye.pos);
            let near = |c: &Chunk| {
                let p = [0, 1, 2].map(|i| o[i] + c.center[i] as f64);
                (!cull.outside(p, c.r as f64)).then(|| (*c, (len(p) as f32 - c.r).max(0.0)))
            };
            seen.push((id, m.chunks.iter().filter_map(near).collect()));
        }
        let count = |c: &Chunk, d: f32, rule: &Rule| c.count(0.7 * rule.least(d));
        let plain = *rule;
        let total = |k: f32| {
            let r = plain.cut(k);
            seen.iter().flat_map(|s| &s.1).map(|(c, d)| count(c, *d, &r) as u64 / 3).sum::<u64>()
        };
        let (mut lo, mut hi) = (1.0f32, RAISE);
        let mut most = self.most as u64;
        if total(lo) <= most {
            hi = lo;
        } else if total(FAR * BASE) > most {
            (lo, most) = (FAR * BASE, (most as f32 * OVER) as u64);
            if total(lo) <= most {
                hi = lo;
            }
        }
        while hi / lo > 1.03 {
            let k = (lo * hi).sqrt();
            if total(k) > most { lo = k } else { hi = k }
        }
        // 近くの細かい形だけで溢れる：遠い方から 1 枚ずつ粗く戻す。余裕が出るか、寄り引きしたら、元の範囲から試し直す
        if hi > RAISE * 0.95 {
            if self.stats.missing == 0 && self.fine > FINE * FINE_LEAST {
                (self.fine, self.fine_at) = (self.fine * 0.98, eye.dist);
                growing = true;
            }
        } else if hi < 2.0 || (eye.dist / self.fine_at.max(1.0)).ln().abs() > 0.22 {
            self.fine = FINE;
        }
        // 急に現れたり消えたりしないよう、ゆっくり合わせる
        self.raise = if self.raise == 0.0 { hi } else { self.raise + (hi - self.raise) * 0.12 };
        growing |= (hi / self.raise - 1.0).abs() > 0.04;
        *rule = plain.cut(self.raise);
        for (id, chunks) in &seen {
            let (id, k) = (*id, &self.kept[id]);
            let mut runs: Vec<[u32; 2]> = vec![];
            for (c, d) in chunks {
                let n = count(c, *d, rule);
                match runs.last_mut() {
                    _ if n == 0 => {}
                    Some(r) if r[0] + r[1] == c.first => r[1] += n,
                    _ => runs.push([c.first, n]),
                }
            }
            self.stats.triangles += runs.iter().map(|r| r[1] / 3).sum::<u32>();
            let grown = (k.born.elapsed().as_secs_f32() / GROW).min(1.0);
            growing |= grown < 1.0;
            if !runs.is_empty() {
                lots.push(Lot { id, grown, runs });
            }
        }
        self.stats.drawn = lots.len();
        wants.retain(|(id, ..)| self.retry.get(id).is_none_or(|r| r.0 <= now));
        wants.reverse();
        let mut q = self.shared.0.lock().unwrap();
        wants.retain(|(id, ..)| !q.busy.contains(id));
        q.wanted = wants;
        self.stats.missing = q.wanted.len() + q.busy.len();
        let idle = q.wanted.is_empty();
        drop(q);
        if !idle {
            self.shared.1.notify_all();
        }
        if self.stats.bytes > BUDGET {
            let mut old: Vec<(u64, Id)> = self.kept.iter().filter(|(_, k)| k.used < self.frame).map(|(id, k)| (k.used, *id)).collect();
            old.sort();
            for (_, id) in old {
                if self.stats.bytes <= BUDGET {
                    break;
                }
                self.stats.bytes -= self.kept.remove(&id).unwrap().mesh.map_or(0, |m| m.bytes);
            }
        }
        (lots, growing)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn far_outlines_lose_only_small_corners() {
        // 1 辺 0.1 の四角に、0.001 の出っ張りと、0.03 の切り欠き
        let ring = [[0.0, 0.0], [0.05, 0.0], [0.05, -0.001], [0.06, -0.001], [0.06, 0.0], [0.1, 0.0], [0.1, 0.1], [0.03, 0.1], [0.03, 0.07], [0.0, 0.07]];
        let t = thinned(&ring, 0.003);
        assert_eq!(t, [[0.0, 0.0], [0.1, 0.0], [0.1, 0.1], [0.03, 0.1], [0.03, 0.07], [0.0, 0.07]]);
        assert_eq!(thinned(&ring, 0.0).len(), ring.len());
    }
    /// 見本の町（v3/public/demo）：箱と立体の両方が読め、どの三角形も頂点の中を指す
    #[test]
    fn the_demo_town_stands() {
        let at = |n: &str| format!("{}/../../v3/public/demo/{n}", env!("CARGO_MANIFEST_DIR"));
        let s = crate::data::Sources { map: at("map"), dem: Some(at("dem")), buildings: vec![at("buildings")], ..Default::default() };
        let data = Data::open(&s).unwrap();
        let (face, x, y) = lon_lat_to_xyf(139.767, 35.681);
        let n = (1u32 << 12) as f64;
        let id = Id::of(12, face, (x * n) as u32, (y * n) as u32);
        let b = data.blocks(id, false, false).unwrap().unwrap();
        println!("{} prisms, {} meshes", b.prisms.len(), b.meshes.len());
        assert!(b.prisms.len() > 50 && !b.meshes.is_empty());
        assert!(b.meshes.iter().all(|m| m.z.iter().all(|z| (-50.0..1000.0).contains(z)) && m.xy.iter().flatten().all(|v| (-0.5..1.5).contains(v))));
        let t = build(&data, id, 0.0, false).unwrap().unwrap();
        let tall = build(&data, id, 20.0, true).unwrap().unwrap();
        assert!(tall.indices.len() < t.indices.len() && tall.corners.iter().all(|c| c.tall >= 20.0));
        assert!(t.indices.iter().all(|&i| (i as usize) < t.corners.len()));
        assert!(t.chunks.iter().all(|c| c.steps[..STEPS.len()].is_sorted_by(|a, b| a >= b) && c.steps[0] <= c.steps[STEPS.len()]));
    }
}
