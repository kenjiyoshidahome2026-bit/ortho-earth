//! 取りに行った物の控え（端末のフォルダ）。一度見た所は、次から通信を待たずに、通信なしでも出る。
//! 1 つの頼み＝1 つのファイル（名前は鍵から作る）。上限を超えたら、長く使っていない物から捨てる。
use crate::bundle::{Res, err};
use flate2::Crc;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

/// 在るファイルの大きさと、使った順
#[derive(Default)]
struct Shelf {
    files: HashMap<u128, (u64, u64)>,
    total: u64,
    /// 前からの分を数え終えた
    counted: bool,
}
pub struct Keep {
    dir: PathBuf,
    /// 上限（バイト）
    most: u64,
    /// 通信をしない（控えに在る物だけで描く）
    pub alone: bool,
    shelf: Mutex<Shelf>,
    clock: AtomicU64,
    /// 配信元に届かなかった＝次の束は待たずに控えから開く
    pub down: AtomicBool,
    /// ここに無い時に見る、次の置き場（控え → 保存した範囲。保存の時は逆）
    pub behind: Option<Arc<Keep>>,
    /// 保存の時だけ：使った物の鍵と大きさ。次の置き場に在った物は、こちらへ写す
    used: Option<Mutex<HashMap<u128, u64>>>,
}
/// 中身の前に置く印：途中で切れた・壊れたファイルを使わない
const HEAD: usize = 4;
/// 使った日時を書き直す間（書き込みを増やさない）
const TOUCH: Duration = Duration::from_secs(3600);

impl Keep {
    fn new(dir: &str, most: u64, alone: bool, behind: Option<Arc<Keep>>) -> Keep {
        Keep { dir: dir.into(), most, alone, shelf: Mutex::default(), clock: AtomicU64::new(1 << 32), down: AtomicBool::new(false), behind, used: None }
    }
    /// 範囲を保存した所。勝手には捨てない（save.rs が片付ける）
    pub fn saved(dir: &str) -> Arc<Keep> {
        Arc::new(Keep::new(dir, u64::MAX, false, None))
    }
    /// 保存の書き手。控え near に在る物は、取りに行かずに写す
    pub fn saver(dir: &str, near: Arc<Keep>) -> Arc<Keep> {
        let alone = near.alone;
        Arc::new(Keep { used: Some(Mutex::default()), ..Keep::new(dir, u64::MAX, alone, Some(near)) })
    }
    /// 保存で使った物の鍵と大きさ
    pub fn used(&self) -> HashMap<u128, u64> {
        self.used.as_ref().map_or_else(HashMap::new, |u| u.lock().unwrap().clone())
    }
    pub fn dir(&self) -> &Path {
        &self.dir
    }
    pub fn open(dir: &str, most: u64, alone: bool, behind: Option<Arc<Keep>>) -> Arc<Keep> {
        let k = Arc::new(Keep::new(dir, most, alone, behind));
        let count = k.clone();
        // 何万個も在りうる＝数え終えるのを待たない。捨てるのは、数え終えてから
        let _ = std::thread::Builder::new().name("keep".into()).spawn(move || count.count());
        k
    }
    /// 前からのファイルを、使った日時の古い順に数える
    fn count(&self) {
        let mut old = vec![];
        for d in std::fs::read_dir(&self.dir).into_iter().flatten().flatten() {
            for f in std::fs::read_dir(d.path()).into_iter().flatten().flatten() {
                let Ok(m) = f.metadata() else { continue };
                match f.file_name().to_str().filter(|n| n.len() == 32).and_then(|n| u128::from_str_radix(n, 16).ok()) {
                    Some(key) => old.push((m.modified().unwrap_or(SystemTime::UNIX_EPOCH), key, m.len())),
                    // 書きかけで終わった物
                    None if m.modified().is_ok_and(|t| t.elapsed().is_ok_and(|e| e > TOUCH)) => drop(std::fs::remove_file(f.path())),
                    None => {}
                }
            }
        }
        old.sort();
        let mut s = self.shelf.lock().unwrap();
        for (i, (_, key, size)) in old.into_iter().enumerate() {
            if let std::collections::hash_map::Entry::Vacant(e) = s.files.entry(key) {
                e.insert((size, i as u64));
                s.total += size;
            }
        }
        s.counted = true;
        self.sweep(&mut s);
    }
    /// 鍵の一覧に無いファイルを全部捨てる
    pub fn only(&self, keys: &std::collections::HashSet<u128>) {
        for d in std::fs::read_dir(&self.dir).into_iter().flatten().flatten() {
            for f in std::fs::read_dir(d.path()).into_iter().flatten().flatten() {
                let key = f.file_name().to_str().filter(|n| n.len() == 32).and_then(|n| u128::from_str_radix(n, 16).ok());
                if !key.is_some_and(|k| keys.contains(&k)) {
                    let _ = std::fs::remove_file(f.path());
                }
            }
        }
    }
    /// 取りに行かずに済むか（中身の傷みまでは見ない）
    pub fn has(&self, key: &str) -> bool {
        self.placed(key) || self.behind.as_ref().is_some_and(|b| b.has(key))
    }
    /// ここに確かに置けたか
    pub fn placed(&self, key: &str) -> bool {
        self.path(hash(key)).exists()
    }
    fn path(&self, key: u128) -> PathBuf {
        let name = format!("{key:032x}");
        self.dir.join(&name[..2]).join(&name)
    }
    pub fn get(&self, key: &str) -> Option<Vec<u8>> {
        if let Some(b) = self.own(hash(key)) {
            self.note(key, b.len());
            return Some(b);
        }
        let b = self.behind.as_ref()?.get(key)?;
        if self.used.is_some() {
            self.put(key, &b);
        }
        Some(b)
    }
    fn note(&self, key: &str, size: usize) {
        if let Some(u) = &self.used {
            u.lock().unwrap().insert(hash(key), (size + HEAD) as u64);
        }
    }
    fn own(&self, key: u128) -> Option<Vec<u8>> {
        let path = self.path(key);
        let mut f = std::fs::File::open(&path).ok()?;
        let mut b = vec![];
        f.read_to_end(&mut b).ok()?;
        if b.len() < HEAD || b[..HEAD] != sum(&b[HEAD..]) {
            self.forget(key, &path);
            return None;
        }
        if let Some(e) = self.shelf.lock().unwrap().files.get_mut(&key) {
            e.1 = self.clock.fetch_add(1, Ordering::Relaxed);
        }
        if f.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|e| e > TOUCH)) {
            let _ = std::fs::File::options().append(true).open(&path).and_then(|f| f.set_modified(SystemTime::now()));
        }
        b.drain(..HEAD);
        Some(b)
    }
    fn forget(&self, key: u128, path: &Path) {
        let _ = std::fs::remove_file(path);
        let mut s = self.shelf.lock().unwrap();
        if let Some(e) = s.files.remove(&key) {
            s.total -= e.0;
        }
    }
    /// 置く。置けなくても（空きが無いなど）地図は出せる
    pub fn put(&self, key: &str, body: &[u8]) {
        if let Err(e) = self.place(key, body) {
            log::warn!("keep: {e}");
        }
    }
    /// 置く。置けなければ、そのわけ
    pub fn place(&self, key: &str, body: &[u8]) -> Res<()> {
        self.note(key, body.len());
        let key = hash(key);
        let now = self.clock.fetch_add(1, Ordering::Relaxed);
        self.write(key, now, body)?;
        let size = (body.len() + HEAD) as u64;
        let mut s = self.shelf.lock().unwrap();
        s.total += size;
        if let Some(old) = s.files.insert(key, (size, now)) {
            s.total -= old.0;
        }
        self.sweep(&mut s);
        Ok(())
    }
    /// 別の名前で書いてから替える＝途中で落ちても、半端な物が残らない
    fn write(&self, key: u128, now: u64, body: &[u8]) -> Res<()> {
        let to = self.path(key);
        let part = to.with_extension(format!("{}-{now}", std::process::id()));
        std::fs::create_dir_all(to.parent().unwrap()).map_err(err)?;
        let whole = [&sum(body)[..], body].concat();
        std::fs::write(&part, whole).and_then(|_| std::fs::rename(&part, &to)).map_err(|e| {
            let _ = std::fs::remove_file(&part);
            err(e)
        })
    }
    /// 上限を超えたら、9 割になるまで古い順に捨てる
    fn sweep(&self, s: &mut Shelf) {
        if !s.counted || s.total <= self.most {
            return;
        }
        let mut old: Vec<(u64, u128)> = s.files.iter().map(|(k, e)| (e.1, *k)).collect();
        old.sort();
        for (_, key) in old {
            if s.total <= self.most / 10 * 9 {
                break;
            }
            let _ = std::fs::remove_file(self.path(key));
            s.total -= s.files.remove(&key).unwrap().0;
        }
    }
    /// 今の大きさ（バイト）
    pub fn size(&self) -> u64 {
        self.shelf.lock().unwrap().total
    }
}
fn sum(b: &[u8]) -> [u8; HEAD] {
    let mut c = Crc::new();
    c.update(b);
    c.sum().to_le_bytes()
}
/// FNV-1a（128 ビット）。Rust の版が変わっても同じ名前になる
pub fn hash(key: &str) -> u128 {
    key.bytes().fold(0x6c62272e07bb014262b821756295c58d, |h, b| (h ^ b as u128).wrapping_mul(0x0000000001000000000000000000013b))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fresh(name: &str) -> String {
        let d = std::env::temp_dir().join(format!("ortho-keep-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d.to_str().unwrap().into()
    }
    fn counted(k: &Keep) {
        while !k.shelf.lock().unwrap().counted {
            std::thread::sleep(Duration::from_millis(2));
        }
    }
    #[test]
    fn what_was_kept_comes_back_after_a_restart() {
        let d = fresh("back");
        let k = Keep::open(&d, 1 << 20, false, None);
        assert!(k.get("a").is_none());
        k.put("a", b"tile");
        k.put("none", b"");
        let k = Keep::open(&d, 1 << 20, false, None);
        counted(&k);
        assert_eq!((k.get("a").unwrap(), k.get("none").unwrap()), (b"tile".to_vec(), vec![]));
        assert_eq!(k.size(), 12);
        // 壊れた物は使わず、捨てる
        std::fs::write(k.path(hash("a")), b"xxxxtile").unwrap();
        assert!(k.get("a").is_none() && !k.path(hash("a")).exists());
        assert_eq!(k.size(), 4);
        std::fs::remove_dir_all(d).unwrap();
    }
    #[test]
    fn the_longest_unused_goes_first() {
        let d = fresh("old");
        let k = Keep::open(&d, 1000, false, None);
        counted(&k);
        for i in 0..9 {
            k.put(&i.to_string(), &[7; 96]);
        }
        k.get("0").unwrap();
        for i in 9..12 {
            k.put(&i.to_string(), &[7; 96]);
        }
        assert!(k.size() <= 1000);
        assert!(k.get("0").is_some() && k.get("11").is_some() && k.get("1").is_none());
        std::fs::remove_dir_all(d).unwrap();
    }
}
