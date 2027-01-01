//! EqualTiles の束を読む（PMTiles v3）。置き場は、手元のフォルダか URL。Web 版と同じファイルを、同じ頼み方で読む。
use crate::math::Id;
use flate2::read::{DeflateDecoder, GzDecoder};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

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
}
impl Source {
    fn new(at: &str) -> Source {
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
        Source { place, made: String::new(), bytes: HashMap::new() }
    }
    fn catalog(&self) -> Res<Vec<u8>> {
        let b = match &self.place {
            Place::Dir(d) => std::fs::read(d.join("index.json")).map_err(|e| format!("{}: {e}", d.display()))?,
            Place::Web { base, agent } => {
                let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
                get(agent, &format!("{base}index.json?t={}", now / 300), None)?
            }
        };
        if b.starts_with(&[0x1f, 0x8b]) { gunzip(&b) } else { Ok(b) }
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
                let name = file.rsplit('/').next().unwrap_or(file);
                let v = format!("{}-{}", self.made, self.bytes.get(name).unwrap_or(&0)).replace(':', "%3A").replace('+', "%2B");
                get(agent, &format!("{base}{file}?v={v}"), Some((from, len)))
            }
        }
    }
}
/// 途切れた・混んでいる（429・5xx）なら、少し待って 1 度だけ取り直す
fn get(agent: &ureq::Agent, url: &str, range: Option<(u64, u64)>) -> Res<Vec<u8>> {
    let once = || {
        let mut q = agent.get(url);
        if let Some((a, n)) = range {
            q = q.header("Range", format!("bytes={a}-{}", a + n - 1));
        }
        let mut r = q.call()?;
        let partial = r.status().as_u16() == 206;
        let b = r.body_mut().with_config().limit(256 << 20).read_to_vec()?;
        Ok::<_, ureq::Error>(match range {
            // Range を知らないサーバーは全部を返す
            Some((a, n)) if !partial => b.get(a as usize..).map_or(vec![], |s| s[..s.len().min(n as usize)].to_vec()),
            _ => b,
        })
    };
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
pub fn whole(at: &str, file: &str) -> Res<Vec<u8>> {
    let b = match Source::new(at).place {
        Place::Dir(d) => std::fs::read(d.join(file)).map_err(err)?,
        Place::Web { base, agent } => get(&agent, &format!("{base}{file}"), None)?,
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
            let b = src.range(&self.file, h.data + e.offset, e.length)?;
            if b.len() as u64 != e.length {
                return Err(format!("{}: cut short", self.file));
            }
            return Ok(Some(if h.gz_tile { gunzip(&b)? } else { b }));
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
}
impl Bundle {
    pub fn open(at: &str, kind: &str) -> Res<Bundle> {
        let mut src = Source::new(at);
        let c: Value = serde_json::from_slice(&src.catalog()?).map_err(|e| format!("{at}: {e}"))?;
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
        Ok(Bundle { src, catalog: c, orders, root, faces, parts, open: Mutex::new(HashMap::new()) })
    }
    pub fn attribution(&self) -> &str {
        self.catalog["attribution"].as_str().or(self.catalog["source"].as_str()).unwrap_or("")
    }
    /// 番地のタイルの中身。束に無ければ None
    pub fn tile(&self, id: Id) -> Res<Option<Vec<u8>>> {
        let (face, x, y) = id.cell();
        let a = match &self.parts {
            Some(p) if id.order >= p.from.max(p.order) => {
                let d = id.order - p.order;
                let Some(file) = p.at.get(&(face, x >> d, y >> d)) else { return Ok(None) };
                self.open.lock().unwrap().entry(file.clone()).or_insert_with(|| Arc::new(Archive::new(file))).clone()
            }
            _ => match self.faces.get(&face) {
                Some(a) => a.clone(),
                None => return Ok(None),
            },
        };
        a.tile(&self.src, id.order, x, y)
    }
}
impl Source {
    fn know(&mut self, file: &str, entry: &Value) {
        let name = file.rsplit('/').next().unwrap_or(file).to_string();
        self.bytes.insert(name, entry["bytes"].as_u64().unwrap_or(0));
    }
}
