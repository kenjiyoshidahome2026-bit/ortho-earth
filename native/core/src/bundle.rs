//! EqualTiles の束を読む（PMTiles v3）。置き場は、手元のフォルダか URL。Web 版と同じファイルを、同じ頼み方で読む。
use crate::keep::Keep;
use crate::math::Id;
use flate2::read::{DeflateDecoder, GzDecoder};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub type Res<T> = Result<T, String>;
pub fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// 束の置き場
enum Place {
    Dir(PathBuf),
    Web { base: String, agent: ureq::Agent },
}
struct Source {
    place: Place,
    /// URL に付ける版の印（data.ts の versioned と同じ形＝配信側の控えを Web 版と共に使う）
    made: String,
    bytes: HashMap<String, u64>,
    keep: Option<Arc<Keep>>,
    /// 配信元に届かず、控えの目録で開いた。今の目録と同じと分かるまで、通信で中身を取らない＝上げ直した束の別の所を読まない
    old: Mutex<Option<Old>>,
    /// 保存した時の目録で読む束。置き場の物だけを使い、通信しない
    frozen: bool,
}
struct Old {
    catalog: Vec<u8>,
    /// 次に確かめてよい時
    next: Instant,
    changed: bool,
}
const ALONE: &str = "not kept on this device, and the network is off";
/// 控えが在る時に、配信元の返事を待つ長さ
const PATIENCE: Duration = Duration::from_secs(4);
/// 届かなかった後、次に確かめるまで
const PAUSE: Duration = Duration::from_secs(5);
impl Source {
    fn new(at: &str, keep: Option<&Arc<Keep>>) -> Source {
        let place = if at.starts_with("http://") || at.starts_with("https://") {
            // 暗号は ring＝C の大きな部品（aws-lc）を持ち込まない。2 つ目からの束では、もう決まっている
            #[allow(deprecated)]
            let _ = rustls::crypto::ring::default_provider().install_default();
            let config = ureq::Agent::config_builder()
                .timeout_global(Some(Duration::from_secs(30)))
                .max_idle_connections_per_host(16)
                .build();
            Place::Web { base: format!("{}/", at.trim_end_matches('/')), agent: config.into() }
        } else {
            Place::Dir(at.into())
        };
        Source { place, made: String::new(), bytes: HashMap::new(), keep: keep.cloned(), old: Mutex::new(None), frozen: false }
    }
    fn catalog(&self) -> Res<Vec<u8>> {
        let b = match &self.place {
            Place::Dir(d) => std::fs::read(d.join("index.json")).map_err(|e| format!("{}: {e}", d.display()))?,
            Place::Web { base, .. } => {
                let (b, old) = self.latest(&format!("{base}index.json"), &format!("?t={}", five_minutes()))?;
                if old {
                    *self.old.lock().unwrap() = Some(Old { catalog: b.clone(), next: Instant::now() + PAUSE, changed: false });
                }
                b
            }
        };
        if b.starts_with(&[0x1f, 0x8b]) { gunzip(&b) } else { Ok(b) }
    }
    /// 変わりうる物：まず配信元へ。届かなければ控え（その時は true）
    fn latest(&self, url: &str, mark: &str) -> Res<(Vec<u8>, bool)> {
        let Place::Web { agent, .. } = &self.place else { return Err(format!("{url}: not on the web")) };
        let Some(k) = &self.keep else { return Ok((get(agent, &format!("{url}{mark}"), None)?, false)) };
        let kept = k.get(url);
        if (k.alone || k.down.load(Ordering::Relaxed))
            && let Some(b) = kept
        {
            return Ok((b, true));
        }
        // 控えには無くても、保存した範囲が目録を持っていれば開ける
        let stored = || crate::save::catalogs(k, url).into_iter().next().map(|b| (b, true));
        if k.alone {
            return stored().ok_or_else(|| format!("{url}: {ALONE}"));
        }
        let got = match &kept {
            Some(_) => once(agent, &format!("{url}{mark}"), None, Some(PATIENCE)).map_err(|e| (reached(&e), format!("{url}: {e}"))),
            None => get(agent, &format!("{url}{mark}"), None).map_err(|e| (true, e)),
        };
        match (got, kept) {
            (Ok(b), kept) => {
                if kept.as_ref() != Some(&b) {
                    k.put(url, &b);
                }
                Ok((b, false))
            }
            (Err((reached, e)), Some(b)) => {
                log::warn!("{e}; opened from what was kept");
                k.down.store(!reached, Ordering::Relaxed);
                Ok((b, true))
            }
            (Err((reached, e)), None) => {
                let b = stored().ok_or(e)?;
                k.down.store(!reached, Ordering::Relaxed);
                Ok(b)
            }
        }
    }
    /// 控えの目録で開いた束は、今の目録と同じかを確かめてから通信する
    fn sure(&self) -> Res<()> {
        if self.frozen || self.keep.as_ref().is_some_and(|k| k.alone) {
            return Err(ALONE.into());
        }
        let mut slot = self.old.lock().unwrap();
        let (Some(o), Place::Web { base, agent }) = (&mut *slot, &self.place) else { return Ok(()) };
        if o.changed {
            return Err(format!("{base}: a newer version is out; open the globe again"));
        }
        if Instant::now() < o.next {
            return Err(format!("{base}: out of reach"));
        }
        match once(agent, &format!("{base}index.json?t={}", five_minutes()), None, Some(PATIENCE)) {
            Err(e) => {
                o.next = Instant::now() + PAUSE;
                return Err(format!("{base}: {e}"));
            }
            Ok(b) if b != o.catalog => {
                o.changed = true;
                return Err(format!("{base}: a newer version is out; open the globe again"));
            }
            Ok(_) => {}
        }
        if let Some(k) = &self.keep {
            k.down.store(false, Ordering::Relaxed);
        }
        *slot = None;
        Ok(())
    }
    /// ファイルの from から len バイトまで（終わりに届けば短い）
    fn range(&self, file: &str, from: u64, len: u64) -> Res<Vec<u8>> {
        match &self.place {
            Place::Dir(d) => {
                let mut f = std::fs::File::open(d.join(file)).map_err(err)?;
                f.seek(SeekFrom::Start(from)).map_err(err)?;
                let mut out = Vec::new();
                f.take(len).read_to_end(&mut out).map_err(err)?;
                Ok(out)
            }
            Place::Web { base, agent } => {
                let url = self.url(base, file);
                // 焼いた時刻の無い束は、中身が変わっても URL が同じ＝控えない
                let keep = self.keep.as_ref().filter(|_| !self.made.is_empty()).map(|k| (k, format!("{url}|{from}-{len}")));
                if let Some(b) = keep.as_ref().and_then(|(k, key)| k.get(key)) {
                    return Ok(b);
                }
                self.sure()?;
                let b = get(agent, &url, Some((from, len)))?;
                if let Some((k, key)) = keep {
                    k.put(&key, &b);
                }
                Ok(b)
            }
        }
    }
    fn url(&self, base: &str, file: &str) -> String {
        let name = file.rsplit('/').next().unwrap_or(file);
        let v = format!("{}-{}", self.made, self.bytes.get(name).unwrap_or(&0)).replace(':', "%3A").replace('+', "%2B");
        format!("{base}{file}?v={v}")
    }
}
/// 目録の URL に付ける、5 分ごとに変わる印
fn five_minutes() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs()) / 300
}
/// 配信元が返事をした上での失敗か
fn reached(e: &ureq::Error) -> bool {
    matches!(e, ureq::Error::StatusCode(_))
}
fn once(agent: &ureq::Agent, url: &str, range: Option<(u64, u64)>, patience: Option<Duration>) -> Result<Vec<u8>, ureq::Error> {
    let mut q = agent.get(url);
    if let Some((a, n)) = range {
        q = q.header("Range", format!("bytes={a}-{}", a + n - 1));
    }
    let mut r = match patience {
        Some(t) => q.config().timeout_global(Some(t)).build().call()?,
        None => q.call()?,
    };
    let partial = r.status().as_u16() == 206;
    let b = r.body_mut().with_config().limit(256 << 20).read_to_vec()?;
    Ok(match range {
        // Range を知らないサーバーは全部を返す
        Some((a, n)) if !partial => b.get(a as usize..).map_or(vec![], |s| s[..s.len().min(n as usize)].to_vec()),
        _ => b,
    })
}
/// 途切れた・混んでいる（429・5xx）なら、少し待って 1 度だけ取り直す
fn get(agent: &ureq::Agent, url: &str, range: Option<(u64, u64)>) -> Res<Vec<u8>> {
    let once = || once(agent, url, range, None);
    match once() {
        Err(ureq::Error::StatusCode(s)) if s != 429 && s < 500 => Err(format!("{url}: HTTP {s}")),
        Err(_) => {
            std::thread::sleep(Duration::from_millis(900));
            once().map_err(|e| format!("{url}: {e}"))
        }
        Ok(b) => Ok(b),
    }
}
/// 束ではない 1 つのファイルを丸ごと読む（gzip のまま返す置き場も在る）
pub fn whole(at: &str, file: &str, keep: Option<&Arc<Keep>>) -> Res<Vec<u8>> {
    let src = Source::new(at, keep);
    let b = match &src.place {
        Place::Dir(d) => std::fs::read(d.join(file)).map_err(err)?,
        Place::Web { base, .. } => {
            let url = format!("{base}{file}");
            match keep.filter(|k| !k.alone).and_then(|k| k.get(&url)) {
                // 控えが在れば返事を待たない。新しい物は裏で取り、次に開いた時に使う
                Some(b) => {
                    let later = move || drop(src.latest(&url, ""));
                    let _ = std::thread::Builder::new().name("fresh".into()).spawn(later);
                    b
                }
                None => src.latest(&url, "")?.0,
            }
        }
    };
    if b.starts_with(&[0x1f, 0x8b]) { gunzip(&b) } else { Ok(b) }
}
pub fn gunzip(b: &[u8]) -> Res<Vec<u8>> {
    let mut out = Vec::new();
    GzDecoder::new(b).read_to_end(&mut out).map_err(err)?;
    Ok(out)
}
pub fn inflate(b: &[u8]) -> Res<Vec<u8>> {
    let mut out = Vec::new();
    DeflateDecoder::new(b).read_to_end(&mut out).map_err(err)?;
    Ok(out)
}

#[derive(Clone, Copy)]
struct Entry {
    id: u64,
    offset: u64,
    length: u64,
    run: u64,
}
type Dir = Arc<Vec<Entry>>;
struct Head {
    root: (u64, u64),
    leaf: u64,
    data: u64,
    gz_dir: bool,
    gz_tile: bool,
    zooms: (u8, u8),
}
impl Spot {
    pub fn mark(&self) -> (String, u64) {
        (self.file.clone(), self.from)
    }
}
/// 1 つの書庫。頭と目次は、初めて要る時に読んで持っておく
struct Archive {
    file: String,
    head: Mutex<Option<Arc<Head>>>,
    dirs: Mutex<HashMap<u64, Dir>>,
}
impl Archive {
    fn new(file: &str) -> Archive {
        Archive { file: file.into(), head: Mutex::new(None), dirs: Mutex::new(HashMap::new()) }
    }
    fn head(&self, src: &Source) -> Res<Arc<Head>> {
        // 錠を持ったまま読む＝同じ書庫の頭を何本も取りに行かない
        let mut slot = self.head.lock().unwrap();
        if let Some(h) = &*slot {
            return Ok(h.clone());
        }
        let b = src.range(&self.file, 0, 16384)?;
        if b.len() < 127 || &b[..2] != b"PM" || b[7] != 3 {
            return Err(format!("not a PMTiles v3 archive: {}", self.file));
        }
        let u = |o: usize| u64::from_le_bytes(b[o..o + 8].try_into().unwrap());
        let gz = |k: u8| match k {
            0 | 1 => Ok(false),
            2 => Ok(true),
            _ => Err(format!("unsupported compression in {}", self.file)),
        };
        let h = Head { root: (u(8), u(16)), leaf: u(40), data: u(56), gz_dir: gz(b[97])?, gz_tile: gz(b[98])?, zooms: (b[100], b[101]) };
        let end = (h.root.0 + h.root.1) as usize;
        if end <= b.len() {
            let d = directory(&b[h.root.0 as usize..end], h.gz_dir)?;
            self.dirs.lock().unwrap().insert(h.root.0, d);
        }
        let h = Arc::new(h);
        *slot = Some(h.clone());
        Ok(h)
    }
    fn dir(&self, src: &Source, at: u64, len: u64, gz: bool) -> Res<Dir> {
        if let Some(d) = self.dirs.lock().unwrap().get(&at) {
            return Ok(d.clone());
        }
        let d = directory(&src.range(&self.file, at, len)?, gz)?;
        self.dirs.lock().unwrap().insert(at, d.clone());
        Ok(d)
    }
    fn tile(&self, src: &Source, z: u32, x: u32, y: u32) -> Res<Option<Vec<u8>>> {
        let Some((from, len, gz)) = self.find(src, z, x, y)? else { return Ok(None) };
        let b = src.range(&self.file, from, len)?;
        if b.len() as u64 != len {
            return Err(format!("{}: cut short", self.file));
        }
        Ok(Some(if gz { gunzip(&b)? } else { b }))
    }
    /// タイルの中身が在る所：始まり・長さ・gzip か
    fn find(&self, src: &Source, z: u32, x: u32, y: u32) -> Res<Option<(u64, u64, bool)>> {
        let h = self.head(src)?;
        if z < h.zooms.0 as u32 || z > h.zooms.1 as u32 {
            return Ok(None);
        }
        let id = tile_id(z, x, y);
        let (mut at, mut len) = h.root;
        for _ in 0..4 {
            let d = self.dir(src, at, len, h.gz_dir)?;
            let i = d.partition_point(|e| e.id <= id);
            let Some(e) = i.checked_sub(1).map(|i| d[i]) else { return Ok(None) };
            if e.run == 0 {
                (at, len) = (h.leaf + e.offset, e.length);
                continue;
            }
            if id - e.id >= e.run {
                return Ok(None);
            }
            return Ok(Some((h.data + e.offset, e.length, h.gz_tile)));
        }
        Err(format!("{}: directories too deep", self.file))
    }
}
fn directory(raw: &[u8], gz: bool) -> Res<Dir> {
    let plain;
    let b = if gz {
        plain = gunzip(raw)?;
        &plain[..]
    } else {
        raw
    };
    let mut p = 0;
    let mut next = || -> Res<u64> {
        let (mut v, mut s) = (0u64, 0);
        loop {
            let c = *b.get(p).ok_or("PMTiles directory: cut short")?;
            p += 1;
            v |= ((c & 127) as u64) << s;
            s += 7;
            if c & 128 == 0 {
                return Ok(v);
            }
            if s > 63 {
                return Err("PMTiles directory: bad number".into());
            }
        }
    };
    let n = next()? as usize;
    if n > b.len() {
        return Err("PMTiles directory: bad count".into());
    }
    let mut e = vec![Entry { id: 0, offset: 0, length: 0, run: 0 }; n];
    let mut id = 0u64;
    for x in &mut e {
        id = id.checked_add(next()?).ok_or("PMTiles directory: bad id")?;
        x.id = id;
    }
    for x in &mut e {
        x.run = next()?;
    }
    for x in &mut e {
        x.length = next()?;
    }
    for i in 0..n {
        let o = next()?;
        e[i].offset = match o {
            0 if i > 0 => e[i - 1].offset + e[i - 1].length,
            0 => return Err("PMTiles directory: bad offset".into()),
            _ => o - 1,
        };
    }
    Ok(Arc::new(e))
}
/// PMTiles の番地（段ごとのヒルベルト曲線）
fn tile_id(z: u32, x: u32, y: u32) -> u64 {
    let mut acc = ((1u64 << (2 * z)) - 1) / 3;
    let (mut a, mut b) = (x as u64, y as u64);
    let mut s = (1u64 << z) >> 1;
    while s > 0 {
        let (rx, ry) = ((a & s != 0) as u64, (b & s != 0) as u64);
        acc += ((3 * rx) ^ ry) * s * s;
        if ry == 0 {
            if rx == 1 {
                a = (2 * s - 1).wrapping_sub(a);
                b = (2 * s - 1).wrapping_sub(b);
            }
            (a, b) = (b, a);
        }
        a &= s - 1;
        b &= s - 1;
        s >>= 1;
    }
    acc
}

/// 小分けの束：段 order で分けた升ごとのファイル
struct Parts {
    order: u32,
    from: u32,
    at: HashMap<(usize, u32, u32), String>,
}
pub struct Bundle {
    src: Source,
    pub catalog: Value,
    /// 束が持つ段（粗い順）
    pub orders: Vec<u32>,
    pub root: u32,
    faces: HashMap<usize, Arc<Archive>>,
    parts: Option<Parts>,
    open: Mutex<HashMap<String, Arc<Archive>>>,
    /// 保存した範囲が持つ、今とは違う版。今の版で読めない時だけ使う（新しい順）
    pub older: Vec<Bundle>,
}
/// 保存する 1 枚：束の中のファイルと、読む所
pub struct Spot {
    file: String,
    from: u64,
    pub len: u64,
}
impl Bundle {
    pub fn open(at: &str, kind: &str, keep: Option<&Arc<Keep>>) -> Res<Bundle> {
        let src = Source::new(at, keep);
        let b = src.catalog()?;
        let mut older = vec![];
        if let (Some(k), Place::Web { base, .. }) = (keep, &src.place) {
            let mut seen = vec![b.clone()];
            for c in crate::save::catalogs(k, &format!("{base}index.json")) {
                let c = if c.starts_with(&[0x1f, 0x8b]) { gunzip(&c)? } else { c };
                if !seen.contains(&c) {
                    older.extend(Bundle::read(at, kind, Source { frozen: true, ..Source::new(at, keep) }, &c));
                    seen.push(c);
                }
            }
        }
        Ok(Bundle { older, ..Bundle::read(at, kind, src, &b)? })
    }
    fn read(at: &str, kind: &str, mut src: Source, catalog: &[u8]) -> Res<Bundle> {
        let c: Value = serde_json::from_slice(catalog).map_err(|e| format!("{at}: {e}"))?;
        let text = |k: &str| c[k].as_str();
        let num = |v: &Value, k: &str| v[k].as_u64().map(|n| n as u32);
        if text("lat") != Some("authalic") || !text("ellipsoid").unwrap_or("WGS84").eq_ignore_ascii_case("WGS84") {
            return Err(format!("{at}: not an EqualTiles bundle on WGS84"));
        }
        let is = text("kind").unwrap_or("vector");
        if is != kind {
            return Err(format!("{at}: kind is {is}, not {kind}"));
        }
        let min = num(&c, "minOrder").unwrap_or(0);
        let max = num(&c, "maxOrder").ok_or_else(|| format!("{at}: no maxOrder"))?;
        if max > 24 || min > max {
            return Err(format!("{at}: bad orders"));
        }
        let root = num(&c, "rootOrder").unwrap_or(min);
        let step = if is == "raster-dem" { num(&c, "orderStep") } else { num(&c["levels"], "step") }.unwrap_or(1).max(1);
        let orders = (min..=max)
            .filter(|&k| match is {
                "raster-dem" => k <= root || (k - root) % step == 0,
                "vector" => (k - min) % step == 0,
                _ => true,
            })
            .collect();
        src.made = text("made").unwrap_or("").into();
        let none = vec![];
        let list = |v: &Value| v.as_array().unwrap_or(&none).clone();
        let mut faces = HashMap::new();
        for f in list(&c["faces"]) {
            let (face, file) = match f.as_u64() {
                Some(n) => (n as usize, format!("face{n}.pmtiles")),
                None => (f["face"].as_u64().unwrap_or(99) as usize, f["file"].as_str().unwrap_or("").to_string()),
            };
            src.know(&file, &f);
            faces.insert(face, Arc::new(Archive::new(&file)));
        }
        let p = &c["parts"];
        let parts = p.is_object().then(|| {
            let mut at = HashMap::new();
            for f in list(&p["files"]) {
                let file = f["file"].as_str().unwrap_or("");
                src.know(file, &f);
                let n = |k: &str| num(&f, k).unwrap_or(u32::MAX);
                at.insert((n("face") as usize, n("ix"), n("iy")), file.to_string());
            }
            Parts { order: num(p, "order").unwrap_or(0), from: num(p, "minOrder").unwrap_or(0), at }
        });
        Ok(Bundle { src, catalog: c, orders, root, faces, parts, open: Mutex::new(HashMap::new()), older: vec![] })
    }
    pub fn attribution(&self) -> &str {
        self.catalog["attribution"].as_str().or(self.catalog["source"].as_str()).unwrap_or("")
    }
    /// 絵 1 枚の 1 辺（画素）
    pub fn width(&self) -> u32 {
        self.catalog["width"].as_u64().unwrap_or(256) as u32
    }
    /// 番地のタイルの中身。束に無ければ None
    pub fn tile(&self, id: Id) -> Res<Option<Vec<u8>>> {
        let (_, x, y) = id.cell();
        let Some(a) = self.archive(id) else { return Ok(None) };
        a.tile(&self.src, id.order, x, y).or_else(|e| self.older.iter().find_map(|b| b.tile(id).ok()).ok_or(e))
    }
    /// 今の版で通信して読めるか（保存の時）。焼いた時刻の無い束は、置いても後で見分けられない
    pub fn savable(&self) -> Res<()> {
        match &self.src.place {
            Place::Dir(_) => Err("already on this device".into()),
            _ if self.src.made.is_empty() => Err("no date in its catalog".into()),
            _ if self.src.old.lock().unwrap().is_some() => Err("out of reach".into()),
            _ => Ok(()),
        }
    }
    /// 目録の URL と、読んだままの中身
    pub fn index(&self) -> Option<(String, Vec<u8>)> {
        let Place::Web { base, .. } = &self.src.place else { return None };
        let url = format!("{base}index.json");
        let b = self.src.keep.as_ref()?.get(&url)?;
        Some((url, b))
    }
    /// タイルの在る所（目次は取りに行く・中身は取らない）
    pub fn find(&self, id: Id) -> Res<Option<Spot>> {
        let (_, x, y) = id.cell();
        let Some(a) = self.archive(id) else { return Ok(None) };
        Ok(a.find(&self.src, id.order, x, y)?.map(|(from, len, _)| Spot { file: a.file.clone(), from, len }))
    }
    /// 取りに行かずに済むか
    pub fn held(&self, s: &Spot) -> bool {
        self.ask(s, |k, key| k.has(key))
    }
    /// 保存する所に置けたか
    pub fn placed(&self, s: &Spot) -> bool {
        self.ask(s, |k, key| k.placed(key))
    }
    fn ask(&self, s: &Spot, f: impl Fn(&Keep, &str) -> bool) -> bool {
        let Some(key) = self.key(s) else { return true };
        self.src.keep.as_ref().is_some_and(|k| f(k, &key))
    }
    /// 置く時の鍵。手元のフォルダの束には無い
    pub fn key(&self, s: &Spot) -> Option<String> {
        let Place::Web { base, .. } = &self.src.place else { return None };
        Some(format!("{}|{}-{}", self.src.url(base, &s.file), s.from, s.len))
    }
    pub fn fetch(&self, s: &Spot) -> Res<()> {
        let n = self.src.range(&s.file, s.from, s.len)?.len() as u64;
        if n == s.len { Ok(()) } else { Err(format!("{}: cut short", s.file)) }
    }
    fn archive(&self, id: Id) -> Option<Arc<Archive>> {
        let (face, x, y) = id.cell();
        let a = match &self.parts {
            Some(p) if id.order >= p.from.max(p.order) => {
                let d = id.order - p.order;
                let file = p.at.get(&(face, x >> d, y >> d))?;
                self.open.lock().unwrap().entry(file.clone()).or_insert_with(|| Arc::new(Archive::new(file))).clone()
            }
            _ => self.faces.get(&face)?.clone(),
        };
        Some(a)
    }
}
impl Source {
    fn know(&mut self, file: &str, entry: &Value) {
        let name = file.rsplit('/').next().unwrap_or(file).to_string();
        self.bytes.insert(name, entry["bytes"].as_u64().unwrap_or(0));
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::math::lon_lat_to_xyf;
    use std::io::Write;
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicBool, AtomicUsize};

    /// 手元のフォルダを配る、試しのサーバー。数＝受けた頼み
    pub struct Server {
        pub at: String,
        pub asked: Arc<AtomicUsize>,
        pub up: Arc<AtomicBool>,
        pub made: Arc<Mutex<Option<&'static str>>>,
    }
    pub fn serve(dir: String) -> Server {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let s = Server { at: format!("http://{}", l.local_addr().unwrap()), asked: Default::default(), up: Arc::new(true.into()), made: Default::default() };
        let (asked, up, made) = (s.asked.clone(), s.up.clone(), s.made.clone());
        std::thread::spawn(move || {
            for c in l.incoming() {
                let mut c = c.unwrap();
                // 落ちた時は、返事をせずに切る
                if !up.load(Ordering::SeqCst) {
                    continue;
                }
                let (mut b, mut one) = (vec![], [0]);
                while !b.ends_with(b"\r\n\r\n") && c.read(&mut one).unwrap_or(0) > 0 {
                    b.push(one[0]);
                }
                asked.fetch_add(1, Ordering::SeqCst);
                let q = String::from_utf8(b).unwrap().to_lowercase();
                let file = q.split(['?', ' ']).nth(1).unwrap();
                let mut body = std::fs::read(format!("{dir}{file}")).unwrap();
                if let Some(m) = made.lock().unwrap().filter(|_| file.ends_with(".json")) {
                    let mut c: Value = serde_json::from_slice(&body).unwrap();
                    c["made"] = m.into();
                    body = c.to_string().into();
                }
                let range = q.lines().find_map(|l| l.strip_prefix("range: bytes=")).and_then(|r| r.trim().split_once('-'));
                let status = if let Some((a, z)) = range {
                    let z = z.parse::<usize>().unwrap().min(body.len() - 1);
                    body = body[a.parse().unwrap()..=z].to_vec();
                    "206 Partial Content"
                } else {
                    "200 OK"
                };
                let _ = write!(c, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                let _ = c.write_all(&body);
            }
        });
        s
    }
    /// 一度見た所は通信なしで出る・見ていない所は失敗として返る・上げ直した束を古い目録で読まない
    #[test]
    fn a_place_seen_once_opens_without_the_network() {
        let s = serve(format!("{}/../../v3/public/demo/map", env!("CARGO_MANIFEST_DIR")));
        *s.made.lock().unwrap() = Some("2027-01-01T00:00:00Z");
        let dir = std::env::temp_dir().join(format!("ortho-bundle-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let with = |alone| Bundle::open(&s.at, "vector", Some(&Keep::open(dir.to_str().unwrap(), 1 << 30, alone, None)));
        let open = || with(false);
        let asked = || s.asked.load(Ordering::SeqCst);
        let (face, x, y) = lon_lat_to_xyf(139.767, 35.681);
        let id = |order: u32| Id::of(order, face, (x * (1u64 << order) as f64) as u32, (y * (1u64 << order) as f64) as u32);

        let b = open().unwrap();
        let fine = *b.orders.last().unwrap();
        let seen = b.tile(id(fine)).unwrap().expect("the demo town");
        let n = asked();
        // つながっている時：目録だけを確かめ、中身は控えから
        assert_eq!(open().unwrap().tile(id(fine)).unwrap().as_ref(), Some(&seen));
        assert_eq!(asked(), n + 1);
        // 通信をしない設定
        let b = with(true).unwrap();
        assert_eq!(b.tile(id(fine)).unwrap().as_ref(), Some(&seen));
        assert!(b.orders.iter().any(|&o| b.tile(id(o)).is_err()));
        assert_eq!(asked(), n + 1);
        // 通信なし
        s.up.store(false, Ordering::SeqCst);
        let b = open().unwrap();
        assert_eq!(b.tile(id(fine)).unwrap().as_ref(), Some(&seen));
        let other = b.orders.iter().rev().map(|&o| id(o)).find(|i| i.order != fine && b.src.old.lock().unwrap().is_some() && matches!(b.tile(*i), Err(_)));
        let other = other.expect("a tile that was not kept");
        // つながり直すと、目録が同じなら続きを取れる
        s.up.store(true, Ordering::SeqCst);
        b.src.old.lock().unwrap().as_mut().unwrap().next = Instant::now();
        assert!(b.tile(other).is_ok() && b.src.old.lock().unwrap().is_none());
        // 通信なしで開いた間に束が上げ直されたら、古い目録のまま新しい中身を読まない
        s.up.store(false, Ordering::SeqCst);
        let b = open().unwrap();
        *s.made.lock().unwrap() = Some("2027-01-02T00:00:00Z");
        s.up.store(true, Ordering::SeqCst);
        b.src.old.lock().unwrap().as_mut().unwrap().next = Instant::now();
        let other = b.orders.iter().map(|&o| id(o)).find_map(|i| b.tile(i).err());
        assert!(other.is_some_and(|e| e.contains("newer version")));
        assert!(open().unwrap().tile(id(fine)).unwrap().is_some());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
