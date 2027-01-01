//! 地名：大事な物から置き、重なる物は置かない（v3/src/labels.ts から）。
//! 字は端末の機能（Ink）で 1 語ずつ絵にして、GPU の 1 枚の版に並べる。絵にするのは別の糸＝描くコマを待たせない。
use crate::bundle::Res;
use crate::camera::{Eye, View};
use crate::data::Data;
use crate::gpu::{Cell, Gpu, Stamp};
use crate::math::*;
use crate::names::{Words, say};
use crate::style::{PlaceStyle, Rgb, at, style};
use std::collections::{HashMap, HashSet};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// 字を絵にする、端末の機能。別の糸から呼ぶ
pub trait Ink: Send {
    /// text を 1 em＝px 画素で書く。halo＝縁取りの線の太さ（画素・字の輪郭の両側の合計）。行は改行で分ける
    fn draw(&self, text: &str, px: f32, bold: bool, halo: f32) -> Option<Inked>;
}
/// 絵にした 1 語。data＝1 画素 2 バイト（字の濃さ・縁取りの濃さ）。字は絵の真ん中
pub struct Inked {
    pub w: u32,
    pub h: u32,
    /// 一番長い行の幅（画素）
    pub width: f32,
    pub data: Vec<u8>,
}
/// 位置を試す順（字の高さの倍）。国名だけ、ぶつかったら上下へ逃がす
const SLOTS: [f64; 3] = [0.0, -1.3, 1.3];
/// 一度に出す字の数
const MOST: usize = 250;
/// 縁取りの太さ（目盛り px）
const HALO: f64 = 3.0;
/// 現れて消える時間
const FADE: f64 = 0.18;
/// これより多く名前を持ったら、使っていないタイルの分を捨てる
const KEEP: usize = 6000;
/// 持っておく、地名のタイルの数
const TILES: usize = 300;
/// 地名のタイルを読む糸の数
const READERS: usize = 3;
/// 同じ名前を、この近さ（目盛り px）に 2 つ出さない（路線ごとの駅・粗い段と細かい段で場所の違う都市）
const TWIN: f64 = 160.0;
/// 山に隠れているかを調べる傾き（度）と、調べ直すコマの間
const TILTED: f64 = 12.0;
const AGAIN: u64 = 10;

struct Item {
    text: String,
    p: V3,
    style: &'static PlaceStyle,
    size: f64,
    from: f64,
    weight: f64,
    rows: f64,
    /// 1 px の字での幅。まだ絵にしていなければ、字の数からの見積もり
    width: f64,
    known: bool,
    alpha: f64,
    seen: u64,
    slot: f64,
    hidden: bool,
    looked: u64,
    /// 前に描いた所
    last: (f64, f64),
    /// 絵：字の大きさ（0.5 px 刻みの番号）ごと
    cells: Vec<(u32, Cell)>,
}
struct Ask {
    item: u32,
    step: u32,
    text: String,
    bold: bool,
}
#[derive(Default)]
struct Queue {
    /// 急ぐ順の逆（後ろから取る）
    tiles: Vec<Id>,
    reading: HashSet<Id>,
    inks: Vec<Ask>,
    inking: Option<(u32, u32)>,
    stop: bool,
}
type Shared = Arc<(Mutex<Queue>, Condvar)>;
struct Kept {
    items: Vec<u32>,
    used: u64,
}
/// 別の糸で読んだ 1 件
struct Found {
    key: String,
    text: String,
    p: V3,
    style: &'static PlaceStyle,
    size: f64,
    from: f64,
    weight: f64,
}
#[derive(Clone, Debug, Default)]
pub struct Stats {
    /// 画面に出した字の数・絵を待っている字の数・持っている名前の数
    pub drawn: usize,
    pub waiting: usize,
    pub held: usize,
    pub missing: usize,
    /// 選んで並べるのに掛かった時間（ms）
    pub ms: f64,
    pub failed: u64,
}
pub struct Labels {
    orders: Vec<u32>,
    world: bool,
    dpr: f64,
    items: HashMap<u32, Item>,
    by_key: HashMap<String, u32>,
    next: u32,
    kept: HashMap<Id, Kept>,
    retry: HashMap<Id, (Instant, u32)>,
    shared: Shared,
    read: Receiver<(Id, Res<Vec<Found>>)>,
    inked: Receiver<(u32, u32, Option<Inked>)>,
    /// 絵にできなかった字（大きすぎる・端末が断った）
    bad: HashSet<(u32, u32)>,
    /// 前のコマの地面と、そこに要る名前。地面が同じで何も届いていなければ、そのまま使う
    ground: Vec<Id>,
    near: Vec<u32>,
    stale: bool,
    frame: u64,
    before: Option<Instant>,
    pub stats: Stats,
}
impl Drop for Labels {
    fn drop(&mut self) {
        self.shared.0.lock().unwrap().stop = true;
        self.shared.1.notify_all();
    }
}
/// 1 枚のタイルの地名
fn read(data: &Data, id: Id, lang: &str, words: Option<&Words>) -> Res<Vec<Found>> {
    let places = data.places(id, lang)?;
    if places.is_empty() {
        return Ok(vec![]);
    }
    let dem = data.heights(id)?;
    Ok(places
        .into_iter()
        .filter_map(|p| {
            let style = style().places.get(&p.kind)?;
            let text = say(&p.names, lang, words).trim().to_string();
            if text.is_empty() {
                return None;
            }
            let (u, v) = (p.at[0] as f64, p.at[1] as f64);
            let (lon, lat) = id.lon_lat(u, v);
            Some(Found {
                // 同じ地名が粗い段と細かい段の両方のタイルに在る＝1 つにまとめる
                key: format!("{}|{}|{lon:.2}|{lat:.2}", p.kind, p.names.local),
                text,
                p: ecef(lon, lat, dem.at(u, v).max(0.0)),
                style,
                size: p.size,
                from: style.from.max(p.minzoom),
                weight: (style.rank + p.order) * 1e9 - p.population.min(9e8),
            })
        })
        .collect())
}
/// 幅の見積もり（1 px の字）：全角 1、他は 0.55
fn guess(text: &str) -> f64 {
    text.lines().map(|l| l.chars().map(|c| if c as u32 >= 0x1100 { 1.0 } else { 0.55 }).sum()).fold(0.0, f64::max)
}
impl Labels {
    /// 地名の束が無ければ None。lang＝見せる言語（"ja" など・"local"＝土地の名前）
    pub fn new(data: Arc<Data>, lang: String, ink: Box<dyn Ink>, dpr: f64, arrived: Arc<dyn Fn() + Send + Sync>) -> Option<Labels> {
        let (orders, world) = data.place_orders();
        if orders.is_empty() && !world {
            return None;
        }
        let shared = Shared::default();
        let (send, read_) = channel();
        let (lang, words) = (Arc::new(lang), Arc::new(OnceLock::new()));
        for n in 0..READERS {
            let (s, a, data, send, lang, words) = (shared.clone(), arrived.clone(), data.clone(), send.clone(), lang.clone(), words.clone());
            let work = move || {
                let words: &Option<Words> = words.get_or_init(|| {
                    data.words(&lang).unwrap_or_else(|e| {
                        log::warn!("names in {lang}: {e}");
                        None
                    })
                });
                loop {
                let id = {
                    let mut q = s.0.lock().unwrap();
                    loop {
                        if q.stop {
                            return;
                        }
                        if let Some(id) = q.tiles.pop() {
                            q.reading.insert(id);
                            break id;
                        }
                        q = s.1.wait(q).unwrap();
                    }
                };
                let made = catch_unwind(AssertUnwindSafe(|| read(&data, id, &lang, words.as_ref()))).unwrap_or_else(|_| Err("the names could not be read".into()));
                if send.send((id, made)).is_err() {
                    return;
                }
                a();
            }
            };
            std::thread::Builder::new().name(format!("names-{n}")).spawn(work).expect("a thread");
        }
        let (send, inked) = channel();
        let s = shared.clone();
        let work = move || {
            loop {
                let ask = {
                    let mut q = s.0.lock().unwrap();
                    loop {
                        if q.stop {
                            return;
                        }
                        if let Some(a) = q.inks.pop() {
                            q.inking = Some((a.item, a.step));
                            break a;
                        }
                        q = s.1.wait(q).unwrap();
                    }
                };
                let px = (ask.step as f64 / 2.0 * dpr) as f32;
                let made = catch_unwind(AssertUnwindSafe(|| ink.draw(&ask.text, px, ask.bold, (HALO * dpr) as f32))).unwrap_or(None);
                if send.send((ask.item, ask.step, made)).is_err() {
                    return;
                }
                arrived();
            }
        };
        std::thread::Builder::new().name("ink".into()).spawn(work).expect("a thread");
        Some(Labels {
            orders,
            world,
            dpr,
            items: HashMap::new(),
            by_key: HashMap::new(),
            next: 0,
            kept: HashMap::new(),
            retry: HashMap::new(),
            shared,
            read: read_,
            inked,
            bad: HashSet::new(),
            ground: vec![],
            near: vec![],
            stale: true,
            frame: 0,
            before: None,
            stats: Stats::default(),
        })
    }
    /// 届いた地名と字の絵を受け取る。まだ残っていれば true
    pub fn land(&mut self, gpu: &mut Gpu) -> bool {
        while let Ok((id, made)) = self.read.try_recv() {
            self.shared.0.lock().unwrap().reading.remove(&id);
            self.stale = true;
            match made {
                Ok(found) => {
                    self.retry.remove(&id);
                    let items = found.into_iter().map(|f| self.take(f)).collect();
                    self.kept.insert(id, Kept { items, used: self.frame });
                }
                Err(e) => {
                    log::warn!("names {}/{}: {e}", id.order, id.npix);
                    self.stats.failed += 1;
                    let n = self.retry.get(&id).map_or(0, |r| r.1) + 1;
                    self.retry.insert(id, (Instant::now() + Duration::from_secs(1 << n.min(6)), n));
                }
            }
        }
        for _ in 0..32 {
            let Ok((item, step, made)) = self.inked.try_recv() else { return false };
            let mut q = self.shared.0.lock().unwrap();
            if q.inking == Some((item, step)) {
                q.inking = None;
            }
            drop(q);
            let Some(it) = self.items.get_mut(&item) else { continue };
            let px = step as f64 / 2.0 * self.dpr;
            match made.and_then(|i| Some((gpu.stamp(&i)?, i.width))) {
                Some((cell, width)) => {
                    (it.width, it.known) = (width as f64 / px, true);
                    it.cells.retain(|(s, c)| *s != step && gpu.fresh(c));
                    it.cells.push((step, cell));
                }
                None => {
                    self.bad.insert((item, step));
                }
            }
        }
        true
    }
    fn take(&mut self, f: Found) -> u32 {
        if let Some(&n) = self.by_key.get(&f.key) {
            return n;
        }
        let n = self.next;
        self.next += 1;
        let (rows, width) = (f.text.lines().count().max(1) as f64, guess(&f.text));
        self.by_key.insert(f.key, n);
        let Found { text, p, style, size, from, weight, .. } = f;
        self.items.insert(n, Item { text, p, style, size, from, weight, rows, width, known: false, alpha: 0.0, seen: 0, slot: 0.0, hidden: false, looked: 0, last: (f64::NAN, f64::NAN), cells: vec![] });
        n
    }
    /// 要る地名のタイル：描く地面の祖先のうち、束が持つ段の物
    fn tiles(&mut self, ground: &[Id]) -> Vec<u32> {
        let shift = self.dpr.log2().round() as i64;
        let mut want: Vec<Id> = vec![];
        let mut seen = HashSet::new();
        for g in ground {
            for &k in self.orders.iter().filter(|&&k| k <= g.order && k as i64 <= (g.order as i64 - shift).max(self.orders[0] as i64)) {
                if seen.insert(g.up(g.order - k)) {
                    want.push(g.up(g.order - k));
                }
            }
            if self.world && seen.insert(g.up(g.order)) {
                want.push(g.up(g.order));
            }
        }
        let now = Instant::now();
        let mut items = vec![];
        let mut ask: Vec<Id> = vec![];
        for id in want {
            match self.kept.get_mut(&id) {
                Some(k) => {
                    k.used = self.frame;
                    items.extend(&k.items);
                }
                None if self.retry.get(&id).is_none_or(|r| r.0 <= now) => ask.push(id),
                None => {}
            }
        }
        items.sort_unstable();
        items.dedup();
        self.stats.missing = ask.len();
        ask.sort_by(|a, b| b.order.cmp(&a.order)); // 粗い段（大事な名前）を先に
        let mut q = self.shared.0.lock().unwrap();
        ask.retain(|id| !q.reading.contains(id));
        q.tiles = ask;
        drop(q);
        items
    }
    fn evict(&mut self) {
        if self.kept.len() > TILES || self.items.len() > KEEP {
            let mut old: Vec<(u64, Id)> = self.kept.iter().filter(|(_, k)| k.used < self.frame).map(|(id, k)| (k.used, *id)).collect();
            if old.is_empty() {
                return;
            }
            old.sort();
            old.truncate(old.len().div_ceil(2));
            for (_, id) in old {
                self.kept.remove(&id);
            }
            let live: HashSet<u32> = self.kept.values().flat_map(|k| k.items.iter().copied()).collect();
            self.items.retain(|n, _| live.contains(n));
            self.by_key.retain(|_, n| live.contains(n));
            self.bad.retain(|(n, _)| live.contains(n));
        }
    }
    /// 置く字を決めて、GPU へ渡す形にする。2 つ目＝まだ薄れていく途中か、待っている物が在る
    pub fn place(&mut self, gpu: &mut Gpu, eye: &Eye, view: View, ground: &[Id], height: impl Fn(f64, f64) -> f64) -> (Vec<Stamp>, bool) {
        self.frame += 1;
        let f = self.frame;
        let now = Instant::now();
        let step = self.before.replace(now).map_or(1.0, |t| ((now - t).as_secs_f64() / FADE).min(0.5));
        let s = style();
        let zoom = view.zoom;
        // 街を深く傾けたら、字を消して街並みを見せる
        let veil = if zoom >= s.feet { 1.0 - smoothstep(s.tilt_fade.0, s.tilt_fade.1, view.pitch) } else { 1.0 };
        // 読めずに待っている物が在る間は、頼み直すために毎コマ見る
        let mut ground = ground.to_vec();
        ground.sort_unstable_by_key(|i| (i.order, i.npix)); // 近い順のままだと、動くたびに並びが変わる
        if self.stale || self.stats.missing > 0 || !self.retry.is_empty() || self.ground != ground {
            self.near = self.tiles(&ground);
            self.ground = ground;
            self.stale = false;
            self.evict();
        }
        let near = std::mem::take(&mut self.near);
        self.stats.held = self.items.len();
        if veil <= 0.01 {
            self.near = near;
            self.shared.1.notify_all();
            (self.stats.drawn, self.stats.waiting, self.stats.ms) = (0, 0, 0.0);
            return (vec![], false);
        }
        let low = A * (1.0 - F) - 3e4;
        let d = len(eye.pos);
        let horizon = (d * d - low * low).max(0.0).sqrt();
        let mut list: Vec<(f64, f64, u32, f64, f64)> = vec![];
        for &n in &near {
            let it = self.items.get_mut(&n).unwrap();
            if zoom < it.from || zoom > it.style.to {
                it.alpha = 0.0;
                continue;
            }
            let v = sub(it.p, eye.pos);
            let z = dot(v, eye.fwd);
            if z <= 1.0 || z > eye.dist * 6.0 {
                continue; // 奥の遠い字は出さない
            }
            let (x, y) = (eye.w / 2.0 + eye.focal * dot(v, eye.right) / z, eye.h / 2.0 - eye.focal * dot(v, eye.up) / z);
            if x < -80.0 || x > eye.w + 80.0 || y < -20.0 || y > eye.h + 20.0 {
                continue;
            }
            let top = len(it.p);
            if len(v) > horizon + (top * top - low * low).max(0.0).sqrt() * 0.5 || (it.style.world && dot(unit(it.p), unit(mul(v, -1.0))) < 0.35) {
                continue;
            }
            if view.pitch < TILTED {
                it.hidden = false;
            } else if it.seen + 1 < f || it.looked + AGAIN <= f {
                it.hidden = behind(eye, it.p, &height);
                it.looked = f - n as u64 % 3; // 調べ直すコマをずらす
            }
            list.push((it.weight, it.alpha, n, x, y));
        }
        self.near = near;
        list.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then(b.1.total_cmp(&a.1)).then(a.2.cmp(&b.2)));
        let mut said: HashMap<String, Vec<(f64, f64)>> = HashMap::new();
        let mut boxes: Vec<[f64; 4]> = vec![];
        let mut out: Vec<Stamp> = vec![];
        let mut asks: Vec<Ask> = vec![];
        let (mut fading, mut drawn) = (false, 0);
        for (_, _, n, x, y) in list {
            let it = self.items.get_mut(&n).unwrap();
            let steps = ((if it.size > 0.0 { it.size } else { at(&it.style.size, zoom) }) * 2.0).round();
            let (size, steps) = (steps / 2.0, steps as u32);
            let tall = (it.rows - 1.0) * 1.2;
            let (w, h) = (it.width * size / 2.0 + 6.0, size * (1.0 + tall) / 2.0 + 5.0);
            let cx = it.style.dot.as_ref().map_or(x, |d| x + d.r + w);
            let left = it.style.dot.as_ref().map_or(cx - w, |d| x - d.r - 2.0);
            let space = |slot: f64| [left, y - h + slot * size, cx + w, y + h + slot * size];
            let free = |b: [f64; 4]| !boxes.iter().any(|o| o[0] < b[2] && o[2] > b[0] && o[1] < b[3] && o[3] > b[1]);
            // 国名は前のコマの位置から試す＝動かしても上下に跳ねない
            let twin = said.get(&it.text).is_some_and(|l| l.iter().any(|p| (p.0 - x).hypot(p.1 - y) < TWIN));
            let slot = if boxes.len() >= MOST || it.hidden || twin {
                None
            } else if it.style.world && it.style.dot.is_none() {
                [it.slot].into_iter().chain(SLOTS).find(|&s| free(space(s)))
            } else {
                Some(0.0).filter(|&s| free(space(s)))
            };
            if let Some(s) = slot {
                boxes.push(space(s));
                it.slot = s;
                said.entry(it.text.clone()).or_default().push((x, y));
            }
            // 絵：この大きさの物が無ければ頼み、届くまでは近い大きさの物を伸び縮みさせる
            it.cells.retain(|(_, c)| gpu.fresh(c));
            let exact = it.cells.iter().any(|c| c.0 == steps);
            if slot.is_some() && !exact && !self.bad.contains(&(n, steps)) {
                asks.push(Ask { item: n, step: steps, text: it.text.clone(), bold: it.style.bold });
            }
            let cell = it.cells.iter().min_by_key(|c| c.0.abs_diff(steps)).copied();
            let shown = slot.is_some() && cell.is_some();
            it.alpha = ((if it.seen + 1 == f { it.alpha } else { 0.0 }) + if shown { step } else { -step }).clamp(0.0, 1.0);
            it.seen = f;
            fading |= it.alpha > 0.0 && it.alpha < 1.0;
            let Some((drew, cell)) = cell.filter(|_| it.alpha * veil > 0.01) else { continue };
            drawn += 1;
            let alpha = (it.alpha * veil) as f32;
            let still = it.last == (x, y);
            it.last = (x, y);
            fading |= !still; // 止まった後にもう 1 コマ＝画素に合わせる
            let k = self.dpr;
            let (st, ty) = (it.style, y + it.slot * size);
            if let Some(d) = &st.dot {
                let mut disc = |r: f64, c: Rgb, a: f64| out.push(Stamp::disc(x * k, y * k, r * k, c, a as f32 * alpha));
                disc(d.r + HALO / 2.0, s.halo.0, s.halo.1);
                match d.ring {
                    Some(ring) => {
                        disc(d.r + 0.65, ring, 1.0);
                        disc(d.r - 0.65, d.color, 1.0);
                    }
                    None => disc(d.r, d.color, 1.0),
                }
            }
            let ratio = steps as f64 / drew as f64;
            let (w, h) = (cell.w as f64 * ratio, cell.h as f64 * ratio);
            let (mut l, mut t) = (cx * k - w / 2.0, ty * k - h / 2.0);
            if still {
                // 止まっている時は画素に合わせる＝にじまない。動いている間は合わせない＝震えない
                (l, t) = (l.round(), t.round());
            }
            out.push(Stamp::text(&cell, [l, t, w, h], st.color, s.halo, alpha));
            gpu.touch(&cell);
        }
        self.stats.drawn = drawn;
        self.stats.waiting = asks.len();
        self.stats.ms = now.elapsed().as_secs_f64() * 1e3;
        asks.reverse();
        let mut q = self.shared.0.lock().unwrap();
        asks.retain(|a| q.inking != Some((a.item, a.step)));
        q.inks = asks;
        drop(q);
        self.shared.1.notify_all();
        (out, fading)
    }
    /// 全部そろったか（絵を撮る時）
    pub fn ready(&self) -> bool {
        self.stats.missing == 0 && self.stats.waiting == 0
    }
}
/// 山の後ろに在るか：目との間の何点かで、地面の方が高ければ隠れている。建物はまだ見ない
fn behind(eye: &Eye, p: V3, height: &impl Fn(f64, f64) -> f64) -> bool {
    let to = sub(eye.pos, p);
    let d = len(to);
    let mut k = 0.03;
    while k < 0.8 {
        let (lon, lat, h) = to_lon_lat(along(p, to, k));
        if h > 9000.0 {
            return false;
        }
        if height(lon, lat) > h + 20.0 + d * 0.002 {
            return true;
        }
        k *= 1.3;
    }
    false
}
