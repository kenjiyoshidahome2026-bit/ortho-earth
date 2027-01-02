//! タイルの木（基底 12 面の四分木）：見えるタイルを選び、別の糸に作らせ、GPU の上に置き、古い物から捨てる（v3/src/tiles.ts から）。
use crate::camera::Eye;
use crate::data::Data;
use crate::gpu::{Copies, Gpu, Loader, Mesh, Skin};
use crate::ground::{self, Bake, GRID, TEX, tile_zoom};
use crate::math::*;
use crate::overlay::Scene;
use std::collections::HashSet;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

/// 絵をこの画素より大きく引き伸ばす前に、次の段へ割る
const SPLIT: f64 = 600.0;
/// この段までは、画面の全部を 1 つの段で描く
const EVEN: u32 = 3;
/// 一番細かい絵の段
const DEEPEST: u32 = 18;
/// 段 0 の絵は、この zoom より引いた時だけ
const WHOLE: f64 = 2.0;
/// 届いた物（地面・建物・地名の合計）を受け取るのに 1 コマで使ってよい時間＝着地で引っ掛からない
pub const LAND: Duration = Duration::from_millis(4);
const LOW: f64 = 11000.0;
const PEAK: f64 = 0.12;

/// この段の絵が画面に出なくなる zoom
pub fn last_zoom(order: u32, dpr: f64) -> f64 {
    tile_zoom(order, dpr) + (SPLIT / TEX as f64).log2() + 0.5
}
/// GPU に載った 1 枚
struct Tile {
    mesh: Mesh,
    heights: Vec<f32>,
    used: u64,
    /// どの重ね方で描いた絵か（Scene の stamp）
    stamp: u64,
}
/// 別の糸が作った 1 枚：もう GPU に在る
struct Made {
    mesh: Mesh,
    copies: Copies,
    heights: Vec<f32>,
    range: (f64, f64),
    stamp: u64,
}
enum Done {
    Ground(Made),
    /// 重ねるデータの絵だけ
    Skin(u64, Option<(Skin, Copies)>),
}
/// 番地で決まる形。作るのに手間が掛かるので取っておく
#[derive(Clone, Copy)]
struct Shape {
    center: V3,
    base: f64,
    range: Option<(f64, f64)>,
}
#[derive(Default)]
struct Queue {
    /// 急ぐ順の逆（後ろから取る）
    wanted: Vec<Id>,
    /// 地面は在り、重ねるデータの絵だけが古い物（同じ並び）
    stale: Vec<Id>,
    busy: HashSet<Id>,
    stop: bool,
}
type Shared = Arc<(Mutex<Queue>, Condvar)>;
#[derive(Clone, Debug, Default)]
pub struct Stats {
    pub drawn: usize,
    pub missing: usize,
    pub loading: usize,
    pub held: usize,
    pub bytes: u64,
    pub failed: u64,
}
pub struct Picked {
    /// 番地・重なりの順（大きい順に並ぶ）
    pub items: Vec<(Id, u32)>,
    pub missing: usize,
}
pub struct Tiles {
    tiles: Map<Id, Tile>,
    shapes: Map<Id, Shape>,
    shared: Shared,
    done: Receiver<(Id, Result<Done, String>)>,
    scene: Arc<Mutex<Arc<Scene>>>,
    loader: Loader,
    /// 失敗した物を、次に頼んでよい時刻と回数
    retry: Map<Id, (Instant, u32)>,
    frame: u64,
    dpr: f64,
    budget: u64,
    /// 注視点より遠い所を粗くする強さ（0＝しない）。Web 版の低スペックモード（LITE.far）と同じ式
    far: f64,
    pub stats: Stats,
}
impl Drop for Tiles {
    fn drop(&mut self) {
        self.shared.0.lock().unwrap().stop = true;
        self.shared.1.notify_all();
    }
}
impl Tiles {
    /// budget＝GPU に置いてよい大きさ（バイト）・arrived＝1 枚届くたびに、別の糸から呼ぶ
    pub fn new(data: Arc<Data>, loader: Loader, dpr: f64, workers: usize, budget: u64, far: f64, bake: Bake, scene: Arc<Mutex<Arc<Scene>>>, arrived: Arc<dyn Fn() + Send + Sync>) -> Tiles {
        let shared = Shared::default();
        let (send, done) = channel();
        for n in 0..workers {
            let (shared, send, data, loader, arrived, scene) = (shared.clone(), send.clone(), data.clone(), loader.clone(), arrived.clone(), scene.clone());
            let work = move || {
                loop {
                    let (id, whole) = {
                        let mut q = shared.0.lock().unwrap();
                        loop {
                            if q.stop {
                                return;
                            }
                            if let Some(id) = q.wanted.pop() {
                                q.busy.insert(id);
                                break (id, true);
                            }
                            if let Some(id) = q.stale.pop() {
                                q.busy.insert(id);
                                break (id, false);
                            }
                            q = shared.1.wait(q).unwrap();
                        }
                    };
                    // 壊れたタイル 1 枚で、アプリごと落とさない
                    let made = catch_unwind(AssertUnwindSafe(|| {
                        let scene = || {
                            let s = scene.lock().unwrap().clone();
                            (s.stamp, catch_unwind(AssertUnwindSafe(|| s.paint(id, dpr))).unwrap_or(None))
                        };
                        if !whole {
                            let (stamp, skin) = scene();
                            return Ok(Done::Skin(stamp, skin.map(|s| loader.skin(&s))));
                        }
                        ground::build(&data, id, dpr, bake).map(|g| {
                            let (stamp, skin) = scene();
                            let (mesh, copies) = loader.ground(&g, skin.as_deref());
                            Done::Ground(Made { mesh, copies, heights: g.heights, range: g.range, stamp })
                        })
                    })).unwrap_or_else(|_| Err("the tile could not be built".into()));
                    if send.send((id, made)).is_err() {
                        return;
                    }
                    arrived();
                }
            };
            std::thread::Builder::new().name(format!("tiles-{n}")).spawn(move || crate::yielding(work)).expect("a thread");
        }
        Tiles { tiles: Map::default(), shapes: Map::default(), shared, done, retry: Map::default(), scene, loader, frame: 0, dpr, budget, far, stats: Stats::default() }
    }
    /// 重ね方の from → to で絵の変わらないタイルは、描き直さない
    pub fn spare(&mut self, from: u64, to: u64, touched: impl Fn(Id) -> bool) {
        for (id, t) in self.tiles.iter_mut().filter(|t| t.1.stamp == from) {
            if !touched(*id) {
                t.stamp = to;
            }
        }
    }
    pub fn mesh(&self, id: Id) -> &Mesh {
        &self.tiles[&id].mesh
    }
    fn shape(&mut self, id: Id) -> Shape {
        *self.shapes.entry(id).or_insert_with(|| {
            let center = id.center();
            let rim = [(0., 0.), (1., 0.), (0., 1.), (1., 1.), (0.5, 0.), (0., 0.5), (1., 0.5), (0.5, 1.)];
            let base = rim.iter().map(|&(u, v)| len(sub(id.point(u, v, 0.0), center))).fold(0.0, f64::max);
            Shape { center, base, range: None }
        })
    }
    /// 包む球。標高の幅は、自分がまだなら、作り終えた一番近い祖先の物
    pub fn sphere(&mut self, id: Id) -> (V3, f64) {
        let s = self.shape(id);
        let (a, b) = (0..=id.order).find_map(|d| self.shapes.get(&id.up(d)).and_then(|s| s.range)).unwrap_or((0.0, 500.0));
        (along(s.center, unit(s.center), (a + b) / 2.0), s.base.hypot((b - a) / 2.0) + (b - a) * 0.1)
    }
    /// 届いた物を受け取る。まだ残っていれば true
    pub fn land(&mut self, gpu: &mut Gpu, until: Instant) -> bool {
        let mut first = true;
        while std::mem::take(&mut first) || Instant::now() < until {
            let Ok((id, made)) = self.done.try_recv() else { return false };
            self.shared.0.lock().unwrap().busy.remove(&id);
            match made {
                Ok(Done::Skin(stamp, skin)) => {
                    // 待つ間に捨てたタイルなら、要らない
                    let Some(t) = self.tiles.get_mut(&id) else { continue };
                    let skin = skin.map(|(s, c)| {
                        gpu.queue_copies(c);
                        s
                    });
                    self.stats.bytes -= t.mesh.bytes;
                    self.loader.dress(&mut t.mesh, skin);
                    self.stats.bytes += t.mesh.bytes;
                    t.stamp = stamp;
                }
                Ok(Done::Ground(g)) => {
                    self.shape(id);
                    self.shapes.get_mut(&id).unwrap().range = Some(g.range);
                    self.retry.remove(&id);
                    gpu.queue_copies(g.copies);
                    let t = Tile { mesh: g.mesh, heights: g.heights, used: self.frame, stamp: g.stamp };
                    self.stats.bytes += t.mesh.bytes;
                    if let Some(old) = self.tiles.insert(id, t) {
                        self.stats.bytes -= old.mesh.bytes;
                    }
                }
                Err(e) => {
                    log::warn!("tile {}/{}: {e}", id.order, id.npix);
                    self.stats.failed += 1;
                    let n = self.retry.get(&id).map_or(0, |r| r.1) + 1;
                    self.retry.insert(id, (Instant::now() + Duration::from_secs(1 << n.min(6)), n));
                }
            }
        }
        true
    }
    /// 目の場所から、描くタイルと頼むタイルを決める
    pub fn pick(&mut self, eye: &Eye, zoom: f64, clearance: f64) -> Picked {
        self.frame += 1;
        let px = eye.focal * self.dpr;
        let mut even = 0;
        while tile_side(even) * px / eye.dist > SPLIT {
            even += 1;
        }
        let mut p = Pick {
            cull: Cull::new(eye),
            px,
            dist: eye.dist,
            zoom,
            clearance,
            even: (even <= EVEN).then_some(even),
            aim: along(eye.pos, eye.fwd, eye.dist),
            ground: vec![],
            backs: HashSet::new(),
            wants: Map::default(),
            missing: 0,
            t: self,
        };
        for f in 0..12 {
            p.visit(Id::new(0, f));
        }
        let Pick { ground, backs, wants, missing, .. } = p;
        // 近い物から描く＝後ろの画素は深度で落ちる。下敷きより細かい段を先に描き、その画素に粗い段を重ねない
        let deep = backs.iter().map(|b| b.order as i64).max().unwrap_or(-1);
        let rank = |id: Id| if id.order as i64 <= deep { id.order + 1 } else { 255 };
        let mut items: Vec<(Id, u32, f64)> = ground.into_iter().chain(backs).map(|id| (id, rank(id), len(sub(self.shapes[&id].center, eye.pos)))).collect();
        items.sort_by(|a, b| b.1.cmp(&a.1).then(a.2.total_cmp(&b.2)));

        let now = Instant::now();
        let mut wants: Vec<(Id, f64)> = wants.into_iter().filter(|(id, _)| self.retry.get(id).is_none_or(|r| r.0 <= now)).collect();
        wants.sort_by(|a, b| b.1.total_cmp(&a.1));
        let stamp = self.scene.lock().unwrap().stamp;
        // 近い物ほど急ぐ＝後ろ
        let stale: Vec<Id> = items.iter().rev().map(|i| i.0).filter(|id| self.tiles[id].stamp != stamp).collect();
        let mut q = self.shared.0.lock().unwrap();
        q.stale = stale.into_iter().filter(|id| !q.busy.contains(id)).collect();
        q.wanted = wants.iter().map(|w| w.0).filter(|id| !q.busy.contains(id)).collect();
        self.stats.loading = q.wanted.len() + q.stale.len() + q.busy.len();
        let idle = q.wanted.is_empty() && q.stale.is_empty();
        drop(q);
        if !idle {
            self.shared.1.notify_all(); // 仕事が無いのに毎コマ起こさない
        }
        self.stats.drawn = items.len();
        self.stats.missing = missing;
        self.evict();
        Picked { items: items.into_iter().map(|(id, r, _)| (id, r)).collect(), missing }
    }
    fn evict(&mut self) {
        self.stats.held = self.tiles.len();
        if self.stats.bytes <= self.budget {
            return;
        }
        let mut old: Vec<(u64, Id)> = self.tiles.iter().filter(|(_, t)| t.used < self.frame).map(|(id, t)| (t.used, *id)).collect();
        old.sort();
        for (_, id) in old {
            if self.stats.bytes <= self.budget {
                break;
            }
            self.stats.bytes -= self.tiles.remove(&id).unwrap().mesh.bytes;
        }
        if self.shapes.len() > 20000 {
            let tiles = &self.tiles;
            self.shapes.retain(|id, _| tiles.contains_key(id) || id.order < 4);
        }
        self.stats.held = self.tiles.len();
    }
    /// 今持っている一番細かい格子から読む、地面の高さ（m）
    pub fn height_at(&self, lon: f64, lat: f64) -> f64 {
        let (face, x, y) = lon_lat_to_xyf(lon, lat);
        for k in (0..=DEEPEST).rev() {
            let n = (1u64 << k) as f64;
            let (ix, iy) = ((x * n).floor(), (y * n).floor());
            let Some(t) = self.tiles.get(&Id::of(k, face, ix as u32, iy as u32)) else { continue };
            let g = GRID as f64;
            let (u, v) = ((x * n - ix) * g, (y * n - iy) * g);
            let (c, r) = (u.floor().min(g - 1.0), v.floor().min(g - 1.0));
            let (fu, fv) = (u - c, v - r);
            let h = |c: f64, r: f64| t.heights[r as usize * (GRID + 1) + c as usize] as f64;
            return (h(c, r) * (1.0 - fu) + h(c + 1.0, r) * fu) * (1.0 - fv) + (h(c, r + 1.0) * (1.0 - fu) + h(c + 1.0, r + 1.0) * fu) * fv;
        }
        0.0
    }
}
struct Pick<'a> {
    t: &'a mut Tiles,
    cull: Cull,
    px: f64,
    /// 目から注視点まで
    dist: f64,
    zoom: f64,
    clearance: f64,
    even: Option<u32>,
    aim: V3,
    ground: Vec<Id>,
    /// まだ無い所の下に敷く、粗い祖先
    backs: HashSet<Id>,
    /// 頼む物と順（小さいほど急ぐ）＝画面の中心に近い順
    wants: Map<Id, f64>,
    missing: usize,
}
impl Pick<'_> {
    fn want(&mut self, id: Id, rank: f64) {
        self.missing += 1;
        let r = self.wants.entry(id).or_insert(rank);
        *r = r.min(rank);
    }
    /// 持っている物なら、使った印を付けて true
    fn has(&mut self, id: Id) -> bool {
        let f = self.t.frame;
        self.t.tiles.get_mut(&id).map(|t| t.used = f).is_some()
    }
    /// id の範囲を覆えたら true。覆えない所の下には、持っている一番近い祖先を敷く
    fn visit(&mut self, id: Id) -> bool {
        let (c, r) = self.t.sphere(id);
        if self.cull.hidden(c, r) {
            return true;
        }
        let center = self.t.shapes[&id].center;
        let eye = self.cull.pos;
        let d = (len(sub(c, eye)) - r).max(self.clearance).max(1.0);
        let slant = (dot(unit(sub(eye, center)), unit(center)).abs() + 0.02).min(1.0);
        let fine = id.order >= DEEPEST
            || ((id.order > 0 || self.zoom < WHOLE)
                && match self.even {
                    Some(k) => id.order >= k,
                    None => tile_side(id.order) * self.px / d * slant.powf(0.35) * (self.dist / d).min(1.0).powf(self.t.far) <= SPLIT,
                });
        if !fine {
            let mut all = true;
            for k in id.kids() {
                all &= self.visit(k);
            }
            if all {
                return true;
            }
            if self.has(id) {
                self.backs.insert(id);
                return true;
            }
            if id.order == 0 {
                self.want(id, -1.0);
            }
            return false;
        }
        if self.has(id) {
            self.ground.push(id);
            return true;
        }
        let rank = len(sub(center, self.aim));
        self.want(id, rank);
        // 近い祖先も 1 枚頼む（1 枚で広く埋まる）
        let a = id.up(id.order.min(3));
        if !self.has(a) {
            self.want(a, rank * 0.1);
        }
        // 引いた時＝前に描いた細かい子を、在るだけ使う
        self.kids(id, 3)
    }
    fn kids(&mut self, id: Id, depth: u32) -> bool {
        let mut all = true;
        for k in id.kids() {
            let (c, r) = self.t.sphere(k);
            if self.cull.hidden(c, r) {
                continue;
            }
            if self.has(k) {
                self.ground.push(k);
            } else if depth <= 1 || !self.kids(k, depth - 1) {
                all = false;
            }
        }
        all
    }
}
pub struct Cull {
    pos: V3,
    planes: [V3; 4],
    side: V3,
    reach: f64,
    horizon: f64,
    low: f64,
}
impl Cull {
    pub fn new(eye: &Eye) -> Cull {
        let (tx, ty) = (eye.w / 2.0 / eye.focal, eye.h / 2.0 / eye.focal);
        let (f, r, u) = (eye.fwd, eye.right, eye.up);
        let low = A * (1.0 - F) - LOW;
        let d = len(eye.pos);
        Cull {
            pos: eye.pos,
            planes: [along(r, f, tx), along(mul(r, -1.0), f, tx), along(u, f, ty), along(mul(u, -1.0), f, ty)].map(unit),
            side: unit(eye.pos),
            reach: (low / d).min(1.0).acos() + PEAK,
            horizon: (d * d - low * low).max(0.0).sqrt(),
            low,
        }
    }
    /// 画面の外か。p＝目からの差
    pub fn outside(&self, p: V3, r: f64) -> bool {
        self.planes.iter().any(|&n| dot(n, p) < -r)
    }
    /// 点が地平線の向こうか（画面の外でも調べる）
    pub fn beyond(&self, c: V3) -> bool {
        let top = len(c);
        len(sub(c, self.pos)) > self.horizon + (top * top - self.low * self.low).max(0.0).sqrt()
    }
    pub fn hidden(&self, c: V3, r: f64) -> bool {
        let p = sub(c, self.pos);
        if self.outside(p, r) {
            return true;
        }
        // 地球の中心から見た角で、地平線の向こうの大きいタイルを落とす
        let far = len(c);
        let wide = self.reach + (r / far).min(1.0).asin();
        if wide < std::f64::consts::PI && dot(c, self.side) < far * wide.cos() {
            return true;
        }
        let top = far + r; // 地平線の向こうでも、これだけ高ければ頭が見える
        len(p) - r > self.horizon + (top * top - self.low * self.low).max(0.0).sqrt()
    }
}
