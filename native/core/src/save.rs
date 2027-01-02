//! 選んだ範囲を、前もって端末に入れる（v3/save と同じ決まり）。
//! 地図と同じ読み手に同じ所を読ませ、その時の答えを全部取っておく＝通信なしの地図は、同じ頼みに同じ答えが返るだけ。
//! 置き場：bytes/（中身。範囲どうしで共に使う）・areas/<id>.json（説明）・areas/<id>.keys（使う中身の鍵）。
use crate::bundle::{Bundle, Res, Spot, err, whole};
use crate::camera::meters_per_pixel;
use crate::data::Sources;
use crate::keep::{Keep, hash};
use crate::math::{Id, wrap_lon};
use crate::names::WORDED;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// 段 12（一番細かい段・1 枚は約 1.6 km 角）で、1 度に保存できる枚数
const LIMIT: usize = 3000;
/// 同時に取りに行く数
const LANES: usize = 8;
/// 途切れた時に取り直す回数
const TRIES: u32 = 5;

/// 範囲の中心と、中心から端まで（度）
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Area {
    pub lon: f64,
    pub lat: f64,
    pub dx: f64,
    pub dy: f64,
    pub zoom: f64,
}
impl Area {
    /// 画面の範囲：中心の真上から北を上に見た時の大きさ（傾けていても、地平線までは入れない）。w・h は dp
    pub fn of_view(lon: f64, lat: f64, zoom: f64, w: f64, h: f64) -> Area {
        let m = meters_per_pixel(zoom) / 2.0;
        let dx = (w * m / 111320.0 / lat.to_radians().cos().max(0.02)).min(180.0);
        Area { lon, lat, dx, dy: (h * m / 111320.0).min(90.0), zoom }
    }
    fn near(&self, id: Id) -> bool {
        // 中心から角まで（実際より少し大きい）
        let far = 0.9 * (4.0 * std::f64::consts::PI / 12.0).sqrt() / (1u64 << id.order) as f64;
        let (lon, lat) = id.lon_lat(0.5, 0.5);
        let east = wrap_lon(lon - self.lon).clamp(-self.dx, self.dx) + self.lon;
        let north = lat.clamp((self.lat - self.dy).max(-90.0), (self.lat + self.dy).min(90.0));
        let (s, t) = (((lat - north).to_radians() / 2.0).sin(), ((lon - east).to_radians() / 2.0).sin());
        let d = 2.0 * (s * s + lat.to_radians().cos() * north.to_radians().cos() * t * t).sqrt().min(1.0).asin();
        d <= far
    }
    /// 段 order で範囲に掛かるタイル。縁の 1 枚は余分に入る（標高は隣のタイルも見る）。max 枚を超えたら None
    fn cells(&self, order: u32, max: usize) -> Option<Vec<Id>> {
        let mut at: Vec<Id> = (0..12).map(|i| Id::new(0, i)).filter(|i| self.near(*i)).collect();
        for _ in 0..order {
            at = at.into_iter().flat_map(Id::kids).filter(|i| self.near(*i)).collect();
            if at.len() > max {
                return None;
            }
        }
        Some(at)
    }
    /// 1 つの束から要るタイル。world＝範囲の外でも、地球が抜けないように全部置く粗い段
    fn wanted(&self, orders: &[u32], world: Option<u32>) -> Vec<Id> {
        let all = |k: u32| (0..12 << (2 * k)).map(move |i| Id::new(k, i)).collect();
        orders.iter().flat_map(|&k| if world.is_some_and(|w| k <= w) { all(k) } else { self.cells(k, usize::MAX).unwrap() }).collect()
    }
}

pub fn bytes(dir: &str) -> String {
    format!("{dir}/bytes")
}
/// 保存した範囲が持つ、この束の目録（新しい順）。控え k の次の置き場が、保存した所
pub fn catalogs(k: &Keep, url: &str) -> Vec<Vec<u8>> {
    let Some(store) = k.behind.as_ref().filter(|s| s.behind.is_none()) else { return vec![] };
    let Some(dir) = store.dir().parent() else { return vec![] };
    areas(&dir.join("areas")).iter().filter(|a| a["done"] == true).filter_map(|a| store.get(&format!("{}|{url}", a["id"].as_str()?))).collect()
}
/// 範囲の説明を、新しい順に
fn areas(dir: &Path) -> Vec<Value> {
    let files = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|f| f.path()).filter(|p| p.extension().is_some_and(|e| e == "json"));
    let mut out: Vec<Value> = files.filter_map(|p| serde_json::from_slice(&std::fs::read(p).ok()?).ok()).collect();
    out.sort_by_key(|a| std::cmp::Reverse(a["at"].as_u64()));
    out
}
fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

#[derive(Default)]
enum State {
    #[default]
    Idle,
    Planning,
    Planned(Box<Plan>),
    Saving,
    Saved(String),
    Failed(String),
}
/// 数え終えた仕事
struct Plan {
    area: Value,
    keep: Arc<Keep>,
    bundles: Vec<Bundle>,
    /// 取りに行く物（在る物も、写すために入れる）
    list: Vec<(usize, Spot)>,
    bytes: u64,
}
struct Shared {
    dir: PathBuf,
    sources: Sources,
    lang: String,
    near: Arc<Keep>,
    state: Mutex<State>,
    stop: AtomicBool,
    done: AtomicU64,
    total: AtomicU64,
}
pub struct Saver(Arc<Shared>);
impl Drop for Saver {
    fn drop(&mut self) {
        self.stop();
    }
}
impl Saver {
    pub fn new(sources: Sources, lang: String, near: Arc<Keep>) -> Option<Saver> {
        let dir = sources.keep.as_ref()?.saved.clone()?.into();
        Some(Saver(Arc::new(Shared { dir, sources, lang, near, state: Mutex::default(), stop: AtomicBool::new(false), done: 0.into(), total: 0.into() })))
    }
    /// 糸を立てて働く。失敗は state に残る
    fn work(&self, name: &str, job: impl FnOnce(&Shared) -> Res<State> + Send + 'static) -> Res<()> {
        let s = self.0.clone();
        s.stop.store(false, Ordering::Relaxed);
        s.done.store(0, Ordering::Relaxed);
        s.total.store(0, Ordering::Relaxed);
        let run = move || {
            let got = crate::host::safely(|| job(&s)).unwrap_or_else(|e| if s.stop.load(Ordering::Relaxed) { State::Idle } else { State::Failed(e) });
            *s.state.lock().unwrap() = got;
        };
        std::thread::Builder::new().name(name.into()).spawn(run).map(drop).map_err(err)
    }
    /// 要る物と、取りに行く大きさを数える。id が空でなければ、その範囲を今の版で保存し直す
    pub fn plan(&self, mut area: Area, name: &str, id: &str) -> Res<()> {
        let mut name = name.to_string();
        if !id.is_empty() {
            let old = areas(&self.0.dir.join("areas")).into_iter().find(|a| a["id"] == id).ok_or("no such area")?;
            let n = |k: &str| old[k].as_f64().unwrap_or(0.0);
            area = Area { lon: n("lon"), lat: n("lat"), dx: n("dx"), dy: n("dy"), zoom: n("zoom") };
            name = old["name"].as_str().unwrap_or("").into();
        }
        if area.cells(12, LIMIT).is_none() {
            return Err("too wide".into());
        }
        if self.0.near.alone {
            return Err("the network is off".into());
        }
        let id = if id.is_empty() { format!("{:x}", now()) } else { id.to_string() };
        let mut state = self.0.state.lock().unwrap();
        if matches!(*state, State::Planning | State::Saving) {
            return Err("busy".into());
        }
        *state = State::Planning;
        drop(state);
        self.work("save-plan", move |s| s.plan(area, name, id))
    }
    /// 数えた物を取りに行く
    pub fn go(&self) -> Res<()> {
        let mut state = self.0.state.lock().unwrap();
        match std::mem::take(&mut *state) {
            State::Planned(p) => {
                *state = State::Saving;
                drop(state);
                self.work("save", move |s| s.save(*p))
            }
            s => {
                *state = s;
                Err("nothing is planned".into())
            }
        }
    }
    /// やめる。取った分は残り、保存し直すと続きから
    pub fn stop(&self) {
        self.0.stop.store(true, Ordering::Relaxed);
        let mut state = self.0.state.lock().unwrap();
        if matches!(*state, State::Planned(_)) {
            *state = State::Idle;
        }
    }
    pub fn state(&self) -> String {
        let (done, total) = (self.0.done.load(Ordering::Relaxed), self.0.total.load(Ordering::Relaxed));
        match &*self.0.state.lock().unwrap() {
            State::Idle => json!({"state": "idle"}),
            State::Planning => json!({"state": "planning", "done": done, "total": total}),
            State::Planned(p) => json!({"state": "planned", "bytes": p.bytes}),
            State::Saving => json!({"state": "saving", "done": done, "total": total}),
            State::Saved(id) => json!({"state": "saved", "id": id}),
            State::Failed(e) => json!({"state": "error", "message": e}),
        }
        .to_string()
    }
    pub fn list(&self) -> String {
        Value::from(areas(&self.0.dir.join("areas"))).to_string()
    }
    pub fn drop_area(&self, id: &str) -> Res<()> {
        let mut state = self.0.state.lock().unwrap();
        if matches!(*state, State::Planning | State::Planned(_) | State::Saving) {
            return Err("busy".into());
        }
        if !areas(&self.0.dir.join("areas")).iter().any(|a| a["id"] == id) {
            return Ok(());
        }
        for e in ["json", "keys"] {
            std::fs::remove_file(self.0.at(id, e)).map_err(err)?;
        }
        // 中身は何千個も在りうる＝描く糸を待たせない
        *state = State::Planning;
        drop(state);
        self.work("save-sweep", |s| {
            s.sweep();
            Ok(State::Idle)
        })
    }
}
impl Shared {
    fn at(&self, id: &str, end: &str) -> PathBuf {
        self.dir.join("areas").join(format!("{id}.{end}"))
    }
    fn keys(&self, id: &str) -> HashSet<u128> {
        std::fs::read_to_string(self.at(id, "keys")).unwrap_or_default().lines().filter_map(|l| u128::from_str_radix(l, 16).ok()).collect()
    }
    /// どの範囲も使わない中身を捨てる
    fn sweep(&self) {
        let used = areas(&self.dir.join("areas")).iter().filter_map(|a| a["id"].as_str()).flat_map(|i| self.keys(i)).collect();
        Keep::saved(&bytes(&self.dir.to_string_lossy())).only(&used);
    }
    /// 書きかけで終わっても前の物が残るよう、別の名前で書いてから替える
    fn write(&self, id: &str, end: &str, body: &str) -> Res<()> {
        let (to, part) = (self.at(id, end), self.at(id, &format!("{end}-part")));
        std::fs::create_dir_all(self.dir.join("areas")).map_err(err)?;
        std::fs::write(&part, body).and_then(|_| std::fs::rename(&part, &to)).map_err(err)
    }
    fn put(&self, area: &Value, keys: impl Iterator<Item = u128>) -> Res<()> {
        let id = area["id"].as_str().unwrap();
        self.write(id, "keys", &keys.map(|k| format!("{k:032x}\n")).collect::<String>())?;
        self.write(id, "json", &area.to_string())
    }
    /// LANES 本の糸で、全部に work をする。1 つ失敗するか、止められたら終わる
    fn each<T: Sync>(&self, list: &[T], work: impl Fn(&T) -> Res<()> + Sync) -> Res<()> {
        let (next, bad) = (AtomicUsize::new(0), Mutex::new(None));
        std::thread::scope(|s| {
            for _ in 0..LANES {
                s.spawn(|| {
                    while let Some(t) = list.get(next.fetch_add(1, Ordering::Relaxed)) {
                        let got = if self.stop.load(Ordering::Relaxed) { Err("stopped".into()) } else { work(t) };
                        if let Err(e) = got {
                            next.store(list.len(), Ordering::Relaxed);
                            bad.lock().unwrap().get_or_insert(e);
                        }
                    }
                });
            }
        });
        bad.into_inner().unwrap().map_or(Ok(()), Err)
    }
    fn plan(&self, a: Area, name: String, id: String) -> Res<State> {
        self.sweep();
        let keep = Keep::saver(&bytes(&self.dir.to_string_lossy()), self.near.clone());
        let s = &self.sources;
        let mut bundles = vec![];
        let mut jobs = vec![];
        let urls = [(Some(&s.map), "vector", Some(2)), (s.patch.as_ref(), "vector", Some(2)), (s.coast.as_ref(), "vector", None), (s.dem.as_ref(), "raster-dem", Some(3)), (s.places.as_ref(), "vector", None), (s.satellite.as_ref(), "raster", Some(2))];
        let urls = urls.into_iter().chain(s.buildings.iter().map(|b| (Some(b), "vector", None)));
        for (i, (url, kind, world)) in urls.enumerate() {
            let Some(url) = url else { continue };
            let opened = Bundle::open(url, kind, Some(&keep)).and_then(|b| b.savable().map(|_| b));
            let b = match opened {
                Ok(b) => b,
                // 手元のフォルダの束は、もう端末に在る
                Err(_) if !url.starts_with("http") => continue,
                // 地図も、読めない束は無い物として動く。元の地図だけは要る
                Err(e) if i == 0 => return Err(e),
                Err(e) => {
                    log::warn!("save: {url}: {e}");
                    continue;
                }
            };
            jobs.extend(a.wanted(&b.orders, world).into_iter().map(|t| (bundles.len(), t)));
            bundles.push(b);
        }
        self.total.store(jobs.len() as u64, Ordering::Relaxed);
        let list = Mutex::new(vec![]);
        // 取りに行く大きさ。同じ中身を指すタイル（海など）は 1 度だけ
        let size = AtomicU64::new(0);
        let seen = Mutex::new(HashSet::new());
        self.each(&jobs, |(n, t)| {
            if let Some(spot) = retry(&self.stop, || bundles[*n].find(*t))?
                && seen.lock().unwrap().insert((*n, spot.mark()))
            {
                if !bundles[*n].held(&spot) {
                    size.fetch_add(spot.len, Ordering::Relaxed);
                }
                list.lock().unwrap().push((*n, spot));
            }
            self.done.fetch_add(1, Ordering::Relaxed);
            Ok(())
        })?;
        // 言葉の表。無くても地図は見える
        if let Some(w) = s.words.as_ref().filter(|_| WORDED.contains(&self.lang.as_str())) {
            let _ = whole(w, &format!("{}.json", self.lang), Some(&keep)).map_err(|e| log::warn!("save: {e}"));
        }
        let area = json!({"id": id, "name": name, "lon": a.lon, "lat": a.lat, "dx": a.dx, "dy": a.dy, "zoom": a.zoom, "at": now(), "done": false, "bytes": 0});
        let bytes = size.into_inner();
        Ok(State::Planned(Box::new(Plan { area, keep, bundles, list: list.into_inner().unwrap(), bytes })))
    }
    fn save(&self, p: Plan) -> Res<State> {
        let id = p.area["id"].as_str().unwrap().to_string();
        let before = areas(&self.dir.join("areas")).into_iter().find(|a| a["id"] == id.as_str());
        let old = self.keys(&id);
        // 途中で閉じても続きから取れるよう、これから取る物の鍵も先に書いておく。保存し直しでは、そろうまで前の物も残す
        let coming: Vec<u128> = p.list.iter().filter_map(|(n, s)| p.bundles[*n].key(s)).map(|k| hash(&k)).collect();
        let hold = |used: HashMap<u128, u64>| old.iter().chain(&coming).copied().chain(used.into_keys()).collect::<HashSet<_>>().into_iter();
        let part = before.unwrap_or_else(|| p.area.clone());
        self.put(&part, hold(p.keep.used()))?;
        self.total.store(p.list.iter().map(|(_, s)| s.len).sum(), Ordering::Relaxed);
        let got = self.each(&p.list, |(n, spot)| {
            retry(&self.stop, || p.bundles[*n].fetch(spot))?;
            self.done.fetch_add(spot.len, Ordering::Relaxed);
            Ok(())
        });
        if let Err(e) = got {
            self.put(&part, hold(p.keep.used()))?;
            return Err(e);
        }
        // 置けなかった物（空きが無い）が在れば、そろったとは言わない
        if !p.list.iter().all(|(n, s)| p.bundles[*n].placed(s)) {
            self.put(&part, hold(p.keep.used()))?;
            return Err("no room left on this device".into());
        }
        // 目録は最後：前の版の目録と新しい中身が混ざらない
        for (url, b) in p.bundles.iter().filter_map(Bundle::index) {
            p.keep.place(&format!("{id}|{url}"), &b)?;
        }
        let used = p.keep.used();
        let mut area = p.area;
        area["done"] = true.into();
        // 他の範囲と共に使う分（世界の粗い地図など）は数えない＝足すと、端末で使う大きさになる
        let others: HashSet<u128> = areas(&self.dir.join("areas")).iter().filter_map(|a| a["id"].as_str()).filter(|i| *i != id).flat_map(|i| self.keys(i)).collect();
        area["bytes"] = used.iter().filter(|(k, _)| !others.contains(k)).map(|(_, n)| n).sum::<u64>().into();
        self.put(&area, used.into_keys())?;
        self.sweep();
        Ok(State::Saved(id))
    }
}
/// 途切れたら、間をあけて取り直す
fn retry<T>(stop: &AtomicBool, f: impl Fn() -> Res<T>) -> Res<T> {
    let mut n = 0;
    loop {
        match f() {
            Err(_) if n < TRIES && !stop.load(Ordering::Relaxed) => {
                std::thread::sleep(Duration::from_millis(500 << n));
                n += 1;
            }
            r => return r,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bundle::tests::serve;
    use crate::data::{Data, Kept};
    use crate::math::lon_lat_to_xyf;

    fn until(s: &Saver, want: &str) -> Value {
        for _ in 0..2000 {
            let v: Value = serde_json::from_str(&s.state()).unwrap();
            if v["state"] == want {
                return v;
            }
            assert_ne!(v["state"], "error", "{v}");
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("{want}: {}", s.state());
    }
    fn files(dir: &str) -> usize {
        std::fs::read_dir(bytes(dir)).into_iter().flatten().flatten().map(|d| std::fs::read_dir(d.path()).unwrap().count()).sum()
    }
    #[test]
    fn a_screen_is_the_box_around_its_middle() {
        let a = Area::of_view(139.767, 35.681, 14.0, 400.0, 800.0);
        assert!(a.dy > a.dx && a.cells(12, LIMIT).unwrap().len() < 80);
        assert!(Area::of_view(139.767, 35.681, 6.0, 400.0, 800.0).cells(12, LIMIT).is_none());
        // 日付変更線をまたいでも、両側が入る
        let a = Area { lon: 179.99, lat: 0.0, dx: 0.2, dy: 0.2, zoom: 12.0 };
        let lons: Vec<f64> = a.cells(10, LIMIT).unwrap().iter().map(|i| i.lon_lat(0.5, 0.5).0).collect();
        assert!(lons.iter().any(|l| *l > 179.0) && lons.iter().any(|l| *l < -179.0));
    }
    /// 保存した範囲は、控えが消えても、通信なしで開く。束が上げ直されても、前の版で読める。消すと中身も消える
    #[test]
    fn a_saved_area_opens_without_the_network() {
        let demo = format!("{}/../../v3/public/demo", env!("CARGO_MANIFEST_DIR"));
        let (map, dem) = (serve(format!("{demo}/map")), serve(format!("{demo}/dem")));
        let made = |t| [&map, &dem].map(|s| *s.made.lock().unwrap() = Some(t));
        let up = |on| [&map, &dem].map(|s| s.up.store(on, Ordering::SeqCst));
        made("2027-01-01T00:00:00Z");
        let dir = std::env::temp_dir().join(format!("ortho-save-{}", std::process::id())).to_string_lossy().to_string();
        let _ = std::fs::remove_dir_all(&dir);
        let (cache, saved) = (format!("{dir}/cache"), format!("{dir}/saved"));
        let s = Sources { map: map.at.clone(), dem: Some(dem.at.clone()), keep: Some(Kept { dir: cache.clone(), most: 1 << 30, alone: false, saved: Some(saved.clone()) }), ..Default::default() };
        let forget = || drop(std::fs::remove_dir_all(&cache));
        let saver = |d: &Data| Saver::new(s.clone(), "ja".into(), d.keep.clone().unwrap()).unwrap();
        let (face, x, y) = lon_lat_to_xyf(139.767, 35.681);
        let at = |k: u32| Id::of(k, face, (x * (1u64 << k) as f64) as u32, (y * (1u64 << k) as f64) as u32);
        let read = |d: &Data| (d.layers(at(12)).unwrap().len(), d.heights(at(10)).unwrap().at(0.5, 0.5));

        let d = Data::open(&s).unwrap();
        let want = read(&d);
        let v = saver(&d);
        let area = Area::of_view(139.767, 35.681, 14.0, 400.0, 400.0);
        v.plan(area, "東京", "").unwrap();
        assert!(until(&v, "planned")["bytes"].as_u64().unwrap() > 0);
        v.go().unwrap();
        let id = until(&v, "saved")["id"].as_str().unwrap().to_string();
        let list: Value = serde_json::from_str(&v.list()).unwrap();
        assert!(list[0]["done"] == true && list[0]["name"] == "東京" && list[0]["bytes"].as_u64().unwrap() > 0);
        // もう一度数えると、取る物は無い
        v.plan(area, "", &id).unwrap();
        assert_eq!(until(&v, "planned")["bytes"], 0);
        assert!(v.drop_area(&id).is_err());
        v.stop();

        up(false);
        forget();
        assert_eq!(read(&Data::open(&s).unwrap()), want);
        // 束が上げ直された後に開き、そのまま通信が切れた
        up(true);
        forget();
        made("2027-01-02T00:00:00Z");
        drop(Data::open(&s).unwrap());
        up(false);
        let d = Data::open(&s).unwrap();
        assert_eq!(read(&d), want);
        // 保存し直すと、新しい版になり、前の版の中身は残らない
        let n = files(&saved);
        up(true);
        let v = saver(&d);
        v.plan(area, "", &id).unwrap();
        until(&v, "planned");
        v.go().unwrap();
        until(&v, "saved");
        assert_eq!(files(&saved), n);
        v.drop_area(&id).unwrap();
        until(&v, "idle");
        assert!(files(&saved) == 0);
        // 取っている途中で落ちる：取った分は残り、続きだけを取る
        forget();
        let d = Data::open(&s).unwrap();
        let v = saver(&d);
        v.plan(area, "途中", "").unwrap();
        let all = until(&v, "planned")["bytes"].as_u64().unwrap();
        let State::Planned(p) = std::mem::take(&mut *v.0.state.lock().unwrap()) else { panic!() };
        let n = p.list.len() / 2;
        let id = p.area["id"].as_str().unwrap().to_string();
        let keep = p.keep.clone();
        let half: Vec<String> = p.list[..n].iter().filter_map(|(b, s)| p.bundles[*b].key(s)).collect();
        up(false);
        v.0.stop.store(true, Ordering::Relaxed);
        assert!(v.0.save(*p).is_err());
        for k in &half {
            keep.put(k, b"x");
        }
        up(true);
        let v = saver(&d);
        v.plan(area, "", &id).unwrap();
        assert!(until(&v, "planned")["bytes"].as_u64().unwrap() < all);
        assert!(half.iter().all(|k| keep.placed(k)));
        v.stop();
        v.drop_area(&id).unwrap();
        until(&v, "idle");
        assert!(files(&saved) == 0 && v.list() == "[]");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
