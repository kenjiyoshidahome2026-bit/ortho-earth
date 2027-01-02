//! 地名：大事な物から置き、重なる物は置かない（v3/src/labels.ts から）。
//! 字は端末の機能（Ink）で 1 語ずつ絵にして、GPU の 1 枚の版に並べる。絵にするのは別の糸＝描くコマを待たせない。
use crate::bundle::Res;
use crate::camera::{Eye, View};
use crate::data::Data;
use crate::gpu::{Cell, Gpu, Stamp};
use crate::math::*;
use crate::names::{Words, say};
use crate::signs::Sign;
use crate::streets::{self, Scene, Street, Streets};
use crate::style::{PlaceStyle, Rgb, at, style};
use std::collections::{HashMap, HashSet};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// 字を絵にする、端末の機能。別の糸から呼ぶ
pub trait Ink: Send {
    /// text を 1 em＝px 画素で書く。halo＝縁取りの線の太さ（画素・字の輪郭の両側の合計）。0 なら縁取りは要らない。行は改行で分ける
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
pub const AGAIN: u64 = 10;
/// 視点が止まった後、隠れ方を調べ直し続けるコマ数
const SETTLE: u64 = AGAIN * 6;
/// 止まってからこれだけ描いても落ち着かなければ、待つ物が無い限り描くのをやめる（電池と熱のための最後の守り）
const ENOUGH: u64 = 600;
/// 動いている間、置けなかった名前をまた試すまでのコマの数（止まれば、すぐ全部を試す）
pub const REST: u64 = 12;
/// 足元の周りの、隠す物に数えない広さ（m）：地名は棟の中に在る事が多い
const FOOT: f64 = 50.0;
/// 持っておく、線の名前のタイルの数
const LINES: usize = 60;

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
    alpha: f64,
    seen: u64,
    slot: f64,
    /// 置けなかったコマ（0＝無い）
    failed: u64,
    look: Look,
    /// 前に描いた所
    last: (f64, f64),
    /// 絵：字の大きさ（0.5 px 刻みの番号）ごと
    cells: Vec<(u32, Cell)>,
}
/// 絵にする物：地名 1 つか、線の名前の 1 字
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum Key {
    Name(u32),
    Glyph(char),
    /// 道路番号の標識（Streets が付けた番号）
    Sign(u32),
}
pub struct Ask {
    pub key: Key,
    /// 字の大きさ（0.5 px 刻みの番号）
    pub step: u32,
    pub text: String,
    pub bold: bool,
    /// 字ではなく標識
    pub sign: Option<Sign>,
}
/// 読む物：地名のタイルか、線の名前のタイル
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
enum Job {
    Places(Id),
    Streets(Id),
}
enum Made {
    Places(Vec<Found>),
    Streets(Vec<Street>),
}
/// 隠れているかの、覚えている答え。調べるのは手間＝1 コマの数を限り、残りは次のコマへ
#[derive(Clone, Copy, Default)]
pub struct Look {
    hidden: bool,
    /// 調べたコマ（0＝まだ）
    at: u64,
    /// 今の答えと違う結果が続いた回数
    odd: u32,
}
impl Look {
    pub fn seen(&self) -> bool {
        self.at > 0 && !self.hidden
    }
    pub fn pending(&self) -> bool {
        self.at == 0
    }
    /// このコマで調べるか。quiet＝視点が止まってからのコマ数。止まってしばらくしたら、答えのある物は調べ直さない
    /// ＝名前が多い時、前の方だけが何度も調べ直され、後ろの方が待ったまま、いつまでも描き続けるのを防ぐ
    fn due(&self, f: u64, quiet: u64) -> bool {
        self.pending() || (f >= self.at + AGAIN && quiet <= SETTLE)
    }
    /// 調べた結果を受け取る。答えは、違う結果が続いた時だけ変える＝棟の間を通る名前が点滅しない（隠すのは 3 回、また出すのは 6 回）
    fn heard(self, hidden: bool, at: u64) -> Look {
        let odd = if hidden == self.hidden { 0 } else { self.odd + 1 };
        if self.at == 0 || odd >= if hidden { 3 } else { 6 } { Look { hidden, at, odd: 0 } } else { Look { at, odd, ..self } }
    }
}
/// 1 コマに調べる数（点）
const LOOKS: i32 = 30;
/// 字が取った所。升に分けて持つ＝重なりを近くの物とだけ比べる
pub struct Taken {
    cells: Vec<Vec<[f64; 4]>>,
    cols: usize,
    rows: usize,
}
impl Taken {
    const SIDE: f64 = 64.0;
    fn new(w: f64, h: f64) -> Taken {
        let n = |v: f64| (v / Taken::SIDE).ceil().max(1.0) as usize;
        Taken { cells: vec![vec![]; n(w) * n(h)], cols: n(w), rows: n(h) }
    }
    fn over(&self, b: [f64; 4]) -> impl Iterator<Item = usize> + use<> {
        // 画面の外は縁の升に入れる
        let i = |v: f64, n: usize| ((v / Taken::SIDE).max(0.0) as usize).min(n - 1);
        let (x, y, cols) = (i(b[0], self.cols)..=i(b[2], self.cols), i(b[1], self.rows)..=i(b[3], self.rows), self.cols);
        y.flat_map(move |r| x.clone().map(move |c| r * cols + c))
    }
    pub fn free(&self, b: [f64; 4]) -> bool {
        !self.over(b).any(|c| self.cells[c].iter().any(|o| o[0] < b[2] && o[2] > b[0] && o[1] < b[3] && o[3] > b[1]))
    }
    pub fn put(&mut self, b: [f64; 4]) {
        for c in self.over(b) {
            self.cells[c].push(b);
        }
    }
}
#[derive(Default)]
struct Queue {
    /// 急ぐ順の逆（後ろから取る）
    tiles: Vec<Job>,
    reading: HashSet<Job>,
    inks: Vec<Ask>,
    /// 捨てる線の名前。片付けるのも手間＝別の糸で
    junk: Vec<Vec<Street>>,
    /// 絵にしている途中か、出来て受け取りを待つ字＝もう頼まない（頼み直すと、同じ字で版があふれる）
    inking: HashSet<(Key, u32)>,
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
    /// 出した線の名前の数
    pub streets: usize,
    pub waiting: usize,
    pub held: usize,
    pub missing: usize,
    /// 選んで並べるのに掛かった時間（ms）
    pub ms: f64,
    /// そのうち、線の名前の分
    pub street_ms: f64,
    /// 線の数・置けそうな所の数・実際に試した数
    pub work: [usize; 3],
    pub failed: u64,
}
pub struct Labels {
    /// 太陽の向き（夜の所の字を明るくする）。None＝どこも昼
    pub sun: Option<V3>,
    orders: Vec<u32>,
    world: bool,
    dpr: f64,
    items: Map<u32, Item>,
    by_key: HashMap<String, u32>,
    next: u32,
    kept: Map<Id, Kept>,
    retry: HashMap<Job, (Instant, u32)>,
    data: Arc<Data>,
    /// 線の名前（タイルごと・最後に使ったコマ）と、今要るタイル
    lines: Map<Id, (Vec<Street>, u64)>,
    along: Vec<Id>,
    order: Option<u32>,
    streets: Streets,
    /// 目が止まってからのコマの数と、その目
    quiet: u64,
    eye: V3,
    fwd: V3,
    shared: Shared,
    read: Receiver<(Job, Res<Made>)>,
    inked: Receiver<(Key, u32, Option<Inked>)>,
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
    pub fn new(data: Arc<Data>, lang: String, ink: Box<dyn Ink>, dpr: f64, signs: bool, arrived: Arc<dyn Fn() + Send + Sync>) -> Option<Labels> {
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
                    let job = {
                        let mut q = s.0.lock().unwrap();
                        loop {
                            if q.stop {
                                return;
                            }
                            if let Some(job) = q.tiles.pop() {
                                q.reading.insert(job);
                                break job;
                            }
                            if let Some(old) = q.junk.pop() {
                                drop(q);
                                drop(old);
                                q = s.0.lock().unwrap();
                                continue;
                            }
                            q = s.1.wait(q).unwrap();
                        }
                    };
                    let make = || match job {
                        Job::Places(id) => read(&data, id, &lang, words.as_ref()).map(Made::Places),
                        Job::Streets(id) => streets::build(&data, id, &lang, signs).map(Made::Streets),
                    };
                    let made = catch_unwind(AssertUnwindSafe(make)).unwrap_or_else(|_| Err("the names could not be read".into()));
                    if send.send((job, made)).is_err() {
                        return;
                    }
                    a();
                }
            };
            std::thread::Builder::new().name(format!("names-{n}")).spawn(move || crate::yielding(work)).expect("a thread");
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
                            q.inking.insert((a.key, a.step));
                            break a;
                        }
                        q = s.1.wait(q).unwrap();
                    }
                };
                let px = (ask.step as f64 / 2.0 * dpr) as f32;
                let made = catch_unwind(AssertUnwindSafe(|| match &ask.sign {
                    Some(s) => s.draw(&*ink, dpr as f32),
                    None => ink.draw(&ask.text, px, ask.bold, (HALO * dpr) as f32),
                })).unwrap_or(None);
                if send.send((ask.key, ask.step, made)).is_err() {
                    return;
                }
                arrived();
            }
        };
        std::thread::Builder::new().name("ink".into()).spawn(work).expect("a thread");
        Some(Labels { sun: None,
            orders,
            world,
            dpr,
            items: Map::default(),
            by_key: HashMap::new(),
            next: 0,
            kept: Map::default(),
            retry: HashMap::new(),
            data,
            lines: Map::default(),
            along: vec![],
            order: None,
            streets: Streets::default(),
            quiet: 0,
            eye: [0.0; 3],
            fwd: [0.0; 3],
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
    pub fn land(&mut self, gpu: &mut Gpu, until: Instant) -> bool {
        let mut first = true;
        while std::mem::take(&mut first) || Instant::now() < until {
            let Ok((job, made)) = self.read.try_recv() else { break };
            self.shared.0.lock().unwrap().reading.remove(&job);
            self.stale = true;
            if made.is_ok() {
                self.retry.remove(&job);
            }
            match (job, made) {
                (Job::Places(id), Ok(Made::Places(found))) => {
                    let items = found.into_iter().map(|f| self.take(f)).collect();
                    self.kept.insert(id, Kept { items, used: self.frame });
                }
                (Job::Streets(id), Ok(Made::Streets(mut l))) => {
                    self.streets.welcome(&mut l);
                    self.lines.insert(id, (l, self.frame));
                }
                (_, Ok(_)) => unreachable!("each job makes its own kind"),
                (_, Err(e)) => {
                    log::warn!("names {job:?}: {e}");
                    self.stats.failed += 1;
                    let n = self.retry.get(&job).map_or(0, |r| r.1) + 1;
                    self.retry.insert(job, (Instant::now() + Duration::from_secs(1 << n.min(6)), n));
                }
            }
        }
        for n in 0..16 {
            if n >= 4 && Instant::now() >= until {
                break;
            }
            let Ok((key, step, made)) = self.inked.try_recv() else { return false };
            self.shared.0.lock().unwrap().inking.remove(&(key, step));
            let item = match key {
                Key::Name(n) if !self.items.contains_key(&n) => continue,
                Key::Name(n) => Some(n),
                Key::Glyph(_) | Key::Sign(_) => None,
            };
            let px = step as f64 / 2.0 * self.dpr;
            let made = made.and_then(|i| Some((gpu.stamp(&i)?, i.width as f64 / px)));
            match (key, item) {
                (Key::Glyph(c), _) => self.streets.take(c, step, made),
                (Key::Sign(n), _) => self.streets.take_sign(n, made.map(|m| m.0)),
                (_, Some(n)) => match made {
                    Some((cell, width)) => {
                        let it = self.items.get_mut(&n).unwrap();
                        it.width = width;
                        it.cells.retain(|(s, c)| *s != step && gpu.fresh(c));
                        it.cells.push((step, cell));
                    }
                    None => {
                        self.bad.insert((n, step));
                    }
                },
                _ => {}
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
        self.items.insert(n, Item { text, p, style, size, from, weight, rows, width, alpha: 0.0, seen: 0, slot: 0.0, failed: 0, look: Look::default(), last: (f64::NAN, f64::NAN), cells: vec![] });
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
        let mut ask: Vec<Job> = vec![];
        for id in want {
            match self.kept.get_mut(&id) {
                Some(k) => {
                    k.used = self.frame;
                    items.extend(&k.items);
                }
                None if self.retry.get(&Job::Places(id)).is_none_or(|r| r.0 <= now) => ask.push(Job::Places(id)),
                None => {}
            }
        }
        items.sort_unstable();
        items.dedup();
        // 粗い段（大事な名前）を先に・線の名前は最後に（後ろから取る）
        ask.sort_by_key(|j| if let Job::Places(id) = j { std::cmp::Reverse(id.order) } else { unreachable!() });
        // 線の名前：手前のタイルの分だけ（遠くの道の名は出さない）
        self.along.clear();
        if let Some(k) = self.order {
            let mut seen = HashSet::new();
            for g in ground.iter().filter(|g| g.order >= k) {
                let id = g.up(g.order - k);
                if seen.insert(id) {
                    if !self.lines.contains_key(&id) {
                        // 段が替わった所：新しい線が届くまで、前の段の線を使う＝名前と標識が一度に消えない
                        let old: Vec<Id> = match (1..=id.order.min(3)).map(|d| id.up(d)).find(|a| self.lines.contains_key(a)) {
                            Some(a) => vec![a],
                            None => id.kids().into_iter().filter(|k| self.lines.contains_key(k)).collect(),
                        };
                        for a in old {
                            if seen.insert(a) {
                                self.lines.get_mut(&a).unwrap().1 = self.frame;
                                self.along.push(a);
                            }
                        }
                    }
                    match self.lines.get_mut(&id) {
                        Some(l) => {
                            l.1 = self.frame;
                            self.along.push(id);
                        }
                        None if self.retry.get(&Job::Streets(id)).is_none_or(|r| r.0 <= now) => ask.insert(0, Job::Streets(id)),
                        None => {}
                    }
                }
            }
        }
        self.stats.missing = ask.len();
        let mut q = self.shared.0.lock().unwrap();
        ask.retain(|id| !q.reading.contains(id));
        q.tiles = ask;
        drop(q);
        items
    }
    fn evict(&mut self) {
        if self.lines.len() > LINES {
            let mut old: Vec<(u64, Id)> = self.lines.iter().filter(|(_, l)| l.1 < self.frame).map(|(id, l)| (l.1, *id)).collect();
            old.sort();
            for (_, id) in old.into_iter().take(self.lines.len() - LINES * 2 / 3) {
                let gone = self.lines.remove(&id).map(|l| l.0);
                self.shared.0.lock().unwrap().junk.extend(gone);
            }
            self.shared.1.notify_all();
        }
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
    /// height＝地面の高さ・top＝その場所に立つ棟の高さ（経度, 緯度, 目からの距離）。どちらも m
    /// 置く字を決めて、GPU へ渡す形にする。2 つ目＝まだ薄れていく途中か、待っている物が在る
    pub fn place(&mut self, gpu: &mut Gpu, eye: &Eye, view: View, ground: &[Id], height: impl Fn(f64, f64) -> f64, top: impl Fn(f64, f64, f64) -> f64) -> (Vec<Stamp>, bool) {
        self.frame += 1;
        let f = self.frame;
        let now = Instant::now();
        let step = self.before.replace(now).map_or(1.0, |t| ((now - t).as_secs_f64() / FADE).min(0.5));
        let s = style();
        let zoom = view.zoom;
        // 街を深く傾けたら、字を消して街並みを見せる
        let veil = if zoom >= s.feet { 1.0 - smoothstep(s.tilt_fade.0, s.tilt_fade.1, view.pitch) } else { 1.0 };
        let order = if veil > 0.01 { self.data.named_order(zoom) } else { None };
        // 読めずに待っている物が在る間は、頼み直すために毎コマ見る
        let mut ground = ground.to_vec();
        ground.sort_unstable_by_key(|i| (i.order, i.npix)); // 近い順のままだと、動くたびに並びが変わる
        if self.stale || self.stats.missing > 0 || !self.retry.is_empty() || self.ground != ground || self.order != order {
            self.order = order;
            self.near = self.tiles(&ground);
            self.ground = ground;
            self.stale = false;
            self.evict();
        }
        let near = std::mem::take(&mut self.near);
        self.stats.held = self.items.len();
        if veil <= 0.01 {
            self.near = near;
            if self.stats.missing > 0 {
                self.shared.1.notify_all();
            }
            (self.stats.drawn, self.stats.streets, self.stats.waiting, self.stats.ms) = (0, 0, 0, 0.0);
            (self.stats.street_ms, self.stats.work) = (0.0, [0; 3]);
            return (vec![], false);
        }
        let low = A * (1.0 - F) - 3e4;
        let d = len(eye.pos);
        let horizon = (d * d - low * low).max(0.0).sqrt();
        let moving = len(sub(self.eye, eye.pos)) > 1e-7 * eye.dist || len(sub(self.fwd, eye.fwd)) > 1e-7; // 計算の端数は動きと見ない
        let mut list: Vec<(f64, f64, u32, f64, f64)> = vec![];
        let mut was;
        for &n in &near {
            let it = self.items.get_mut(&n).unwrap();
            if zoom < it.from || zoom > it.style.to {
                it.alpha = 0.0;
                continue;
            }
            if moving && it.alpha <= 0.0 && it.failed > 0 && it.failed + REST > f {
                continue;
            }
            // 画面に無い物は、4 コマ休ませる（縁より 80 外で見始めるので、遅れて見えない）
            (it.failed, was) = (f.saturating_sub(REST - 4), std::mem::replace(&mut it.alpha, 0.0));
            // 奥の遠い字は出さない
            let Some((x, y, _)) = eye.screen(it.p).filter(|s| s.2 <= eye.dist * 6.0) else { continue };
            let v = sub(it.p, eye.pos);
            if x < -80.0 || x > eye.w + 80.0 || y < -20.0 || y > eye.h + 20.0 {
                continue;
            }
            let top = len(it.p);
            if len(v) > horizon + (top * top - low * low).max(0.0).sqrt() * 0.5 || (it.style.world && dot(unit(it.p), unit(mul(v, -1.0))) < 0.35) {
                continue;
            }
            (it.failed, it.alpha) = (0, was);
            list.push((it.weight, it.alpha, n, x, y));
        }
        self.near = near;
        list.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then(b.1.total_cmp(&a.1)).then(a.2.cmp(&b.2)));
        let mut said: HashMap<String, Vec<(f64, f64)>> = HashMap::new();
        let tilted = view.pitch >= TILTED;
        let quiet = if moving { 0 } else { self.quiet };
        let left = std::cell::Cell::new(LOOKS);
        let behind = |p: &[V3], foot: f64, old: Look| {
            if !old.due(f, quiet) || left.get() <= 0 {
                return old;
            }
            left.set(left.get() - p.len() as i32);
            old.heard(p.iter().any(|&p| behind(eye, p, foot, &height, &top)), f)
        };
        let mut taken = Taken::new(eye.w, eye.h);
        let mut count = 0;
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
            let free = |b: [f64; 4]| taken.free(b);
            // 国名は前のコマの位置から試す＝動かしても上下に跳ねない
            let twin = said.get(&it.text).is_some_and(|l| l.iter().any(|p| (p.0 - x).hypot(p.1 - y) < TWIN));
            let mut slot = if count >= MOST || twin {
                None
            } else if it.style.world && it.style.dot.is_none() {
                [it.slot].into_iter().chain(SLOTS).find(|&s| free(space(s)))
            } else {
                Some(0.0).filter(|&s| free(space(s)))
            };
            let mut unsure = false;
            if slot.is_some() && tilted {
                it.look = behind(&[it.p], FOOT, it.look);
                unsure = it.look.pending();
                fading |= unsure;
                slot = slot.filter(|_| it.look.seen());
            }
            if let Some(s) = slot {
                taken.put(space(s));
                count += 1;
                it.slot = s;
                said.entry(it.text.clone()).or_default().push((x, y));
            }
            if slot.is_none() && (it.alpha <= 0.0 || it.seen + 1 < f) {
                (it.alpha, it.seen) = (0.0, f);
                it.failed = if unsure { 0 } else { f.saturating_sub(n as u64 % 4) }; // また試すコマをずらす
                continue; // 出ていないし、出せない
            }
            // 絵：この大きさの物が無ければ頼み、届くまでは近い大きさの物を伸び縮みさせる
            it.cells.retain(|(_, c)| gpu.fresh(c));
            let exact = it.cells.iter().any(|c| c.0 == steps);
            if slot.is_some() && !exact && !self.bad.contains(&(n, steps)) {
                asks.push(Ask { key: Key::Name(n), step: steps, text: it.text.clone(), bold: it.style.bold, sign: None });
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
            let dark = self.sun.is_some_and(|s| dot(unit(it.p), s) < style().night.words);
            let (ink, halo) = if dark { (s.night.text, s.night.halo) } else { (st.color, s.halo) };
            if let Some(d) = &st.dot {
                let mut disc = |r: f64, c: Rgb, a: f64| out.push(Stamp::disc(x * k, y * k, r * k, c, a as f32 * alpha));
                disc(d.r + HALO / 2.0, halo.0, halo.1);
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
            let (mut x, mut y) = (cx * k, ty * k);
            if still {
                // 止まっている時は画素に合わせる＝にじまない。動いている間は合わせない＝震えない
                (x, y) = ((x - w / 2.0).round() + w / 2.0, (y - h / 2.0).round() + h / 2.0);
            }
            out.push(Stamp::text(&cell, [x, y, w, h], 0.0, ink, halo, alpha));
            gpu.touch(&cell);
        }
        // 線の名前は、地名が取った所を避ける
        let scene = Scene { sun: self.sun, eye, zoom, pitch: view.pitch, dpr: self.dpr, frame: f, step, veil, moving, behind: if tilted { Some(&behind) } else { None } };
        let before = Instant::now();
        let (along, mut lines) = (&self.along, vec![]);
        for (id, l) in &mut self.lines {
            if along.contains(id) {
                lines.push((*id, &mut l.0));
            }
        }
        lines.sort_by_key(|l| l.0);
        let mut lines: Vec<&mut Vec<Street>> = lines.into_iter().map(|l| l.1).collect();
        let (streets, more) = self.streets.place(gpu, &scene, &mut lines, &mut taken, &mut out, &mut asks);
        fading |= more;
        // 止まった後も、隠れ方を調べ直すまで描く
        self.quiet = if !scene.moving { self.quiet + 1 } else { 0 };
        (self.eye, self.fwd) = (eye.pos, eye.fwd);
        fading |= tilted && self.quiet <= SETTLE;
        fading |= self.quiet == 0; // 止まったら、もう 1 コマで全部を試す
        self.stats.streets = streets;
        self.stats.street_ms = before.elapsed().as_secs_f64() * 1e3;
        self.stats.work = self.streets.work;
        self.stats.drawn = drawn;
        self.stats.waiting = asks.len();
        self.stats.ms = now.elapsed().as_secs_f64() * 1e3;
        asks.reverse();
        let mut q = self.shared.0.lock().unwrap();
        asks.retain(|a| !q.inking.contains(&(a.key, a.step)));
        q.inks = asks;
        let idle = q.inks.is_empty() && q.tiles.is_empty();
        drop(q);
        if !idle {
            self.shared.1.notify_all();
        }
        (out, fading && (self.quiet < ENOUGH || self.stats.waiting > 0 || self.stats.missing > 0))
    }
    /// 地面か建物が届いた＝隠れ方が変わるので、調べ直す
    pub fn stir(&mut self) {
        self.quiet = self.quiet.min(1);
    }
    /// 全部そろったか（絵を撮る時）
    pub fn ready(&self) -> bool {
        self.stats.missing == 0 && self.stats.waiting == 0
    }
}
/// 山か建物の後ろに在るか：目との間の何点かで、地面か棟の方が高ければ隠れている。foot＝足元の周りの、棟を数えない広さ（水平に m）
fn behind(eye: &Eye, p: V3, foot: f64, height: &impl Fn(f64, f64) -> f64, top: &impl Fn(f64, f64, f64) -> f64) -> bool {
    let to = sub(eye.pos, p);
    let d = len(to);
    // 棟：地面から 300 m より上へ抜けるまで、升（約 12 m）より少し細かく
    let rise = dot(mul(to, 1.0 / d), unit(p)).clamp(0.02, 0.9999);
    let flat = (1.0 - rise * rise).sqrt();
    let mut at = foot;
    // 短い道のり＝経緯度は両端の間をまっすぐ分け、高さは地球の丸みの分だけ足す（1 点ごとに解き直さない）
    let end = (300.0 * flat / rise).min(600.0).min(d * 0.9 * flat);
    let (a, b) = (to_lon_lat(p), to_lon_lat(along(p, to, end / flat / d)));
    let turn = (b.0 - a.0 + 540.0).rem_euclid(360.0) - 180.0;
    while at < end {
        let s = at / flat;
        let k = at / end;
        let (lon, lat, h) = (a.0 + turn * k, a.1 + (b.1 - a.1) * k, a.2 + s * rise + at * at / (2.0 * A));
        let t = top(lon, lat, d - s);
        if t > 0.0 && height(lon, lat) + t > h + 2.0 {
            return true;
        }
        at += 10.0;
    }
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

#[cfg(test)]
mod tests {
    use super::*;
    /// 調べる名前が 1 巡の枠より多くても、止まっていれば全部に答えが出て、描くのをやめられる
    #[test]
    fn a_crowd_of_names_settles() {
        let mut looks = vec![Look::default(); 150]; // 3 点ずつ＝15 コマぶん
        let mut calm = None;
        for f in 1..400u64 {
            let mut left = LOOKS;
            let mut wait = false;
            for (i, l) in looks.iter_mut().enumerate() {
                if l.due(f, f) && left > 0 {
                    left -= 3;
                    *l = l.heard(i % 3 == 0, f);
                }
                wait |= l.pending();
            }
            if !wait && f > SETTLE {
                calm = Some(f);
                break;
            }
        }
        assert!(calm.is_some_and(|f| f < SETTLE * 3), "{calm:?}");
    }
    /// 棟を調べる点は、目へのまっすぐな線の上に在る（高さも）
    #[test]
    fn the_short_way_to_the_eye_is_straight() {
        let mut c = crate::camera::Camera::new(View { zoom: 16.0, lat: 35.68, lon: 139.767, pitch: 55.0, bearing: 40.0 });
        (c.w, c.h) = (800.0, 1200.0);
        let eye = c.eye();
        let p = ecef(139.768, 35.681, 20.0);
        let (seen, at) = (std::cell::Cell::new(0), std::cell::Cell::new((0.0, 0.0, 0.0)));
        let to = sub(eye.pos, p);
        let height = |lon: f64, lat: f64| {
            // 直前に聞かれた点の、本当の高さより 2 m 低い地面＋ 3.9 m の棟＝隠れない。高さが 0.1 m でも低ければ隠れる
            let (x, y, h) = at.get();
            if (x, y) == (lon, lat) { h - 2.0 } else { -1e4 }
        };
        let top = |lon: f64, lat: f64, d: f64| {
            let (x, y, h) = to_lon_lat(along(p, to, 1.0 - d / len(to)));
            assert!(len(sub(ecef(lon, lat, 0.0), ecef(x, y, 0.0))) < 0.1);
            at.set((lon, lat, h));
            seen.set(seen.get() + 1);
            3.9
        };
        assert!(!behind(&eye, p, 8.0, &height, &top));
        assert!(seen.get() > 10);
    }
    #[test]
    fn a_name_between_buildings_does_not_blink() {
        let first = Look::default().heard(false, 1);
        assert!(Look::default().pending() && first.seen());
        // 隠れる・見えるが入れ替わっても、出たまま
        let l = (2..20).fold(first, |l, i| l.heard(i % 2 == 0, i));
        assert!(l.seen());
        let l = (20..23).fold(l, |l, i| l.heard(true, i));
        assert!(!l.seen());
        assert!(!(23..28).fold(l, |l, i| l.heard(false, i)).seen());
        assert!((23..29).fold(l, |l, i| l.heard(false, i)).seen());
    }
}
