//! Swift（ios/globe の ortho.h）から芯を呼ぶ橋。描くのも呼ぶのも、いつも同じ 1 本の糸（GlobeView の描く糸）。
#![cfg(target_os = "ios")]
use ortho_core::here::Fix;
use ortho_core::host::{self, Window};
use ortho_core::overlay::Input;
use ortho_core::labels::{Ink, Inked};
use ortho_core::{Options, camera::View, gpu};
use std::cell::RefCell;
use std::ffi::{CStr, CString, c_char, c_void};
use wgpu::SurfaceTargetUnsafe;

/// CAMetalLayer と、その大きさ（画素）
struct Pane {
    layer: *mut c_void,
    size: (u32, u32),
}
impl Window for Pane {
    fn target(&self) -> SurfaceTargetUnsafe {
        SurfaceTargetUnsafe::CoreAnimationLayer(self.layer)
    }
    fn size(&self) -> (u32, u32) {
        self.size
    }
}
type App = host::Host<Pane>;

/// 字を絵にする端末の機能（Ink.swift）。書けたら、呼ばれている間に sink を付けて ortho_inked を呼ぶ
type Draw = extern "C" fn(text: *const c_char, px: f32, bold: bool, halo: f32, sink: *mut c_void);
struct Pen(Draw);
impl Ink for Pen {
    fn draw(&self, text: &str, px: f32, bold: bool, halo: f32) -> Option<Inked> {
        let text = CString::new(text).ok()?;
        let mut got: Option<Inked> = None;
        (self.0)(text.as_ptr(), px, bold, halo, (&raw mut got).cast());
        got
    }
}
#[unsafe(no_mangle)]
extern "C" fn ortho_inked(sink: *mut c_void, w: u32, h: u32, width: f32, data: *const u8) {
    // SAFETY: sink は Pen::draw の got・data は 1 画素 2 バイトの w×h
    unsafe { *sink.cast::<Option<Inked>>() = Some(Inked { w, h, width, data: std::slice::from_raw_parts(data, (w * h * 2) as usize).to_vec() }) }
}

thread_local!(static WRONG: RefCell<String> = const { RefCell::new(String::new()) });
/// 失敗したら、訳を残して or を返す（訳は ortho_error で読む）
fn guard<T>(or: T, f: impl FnOnce() -> Result<T, String>) -> T {
    host::safely(f).unwrap_or_else(|e| {
        log::error!("{e}");
        WRONG.set(e);
        or
    })
}
fn app<'a>(at: *mut App) -> Result<&'a mut App, String> {
    // SAFETY: at は ortho_create が返した番地で、ortho_destroy の後に Swift は呼ばない（どちらも同じ糸）
    unsafe { at.as_mut() }.ok_or_else(|| "the globe is closed".into())
}
/// to へ、終わりの 0 を付けて写す。入り切らない分は切る。返すのは元の長さ
fn copy(text: &str, to: *mut c_char, room: usize) -> usize {
    if room > 0 {
        let n = text.len().min(room - 1);
        // SAFETY: to は room バイトの置き場
        unsafe {
            std::ptr::copy_nonoverlapping(text.as_ptr(), to.cast(), n);
            *to.add(n) = 0;
        }
    }
    text.len()
}
fn text(at: *const c_char) -> String {
    // SAFETY: Swift の文字列（呼んでいる間は生きている）
    unsafe { CStr::from_ptr(at) }.to_string_lossy().into_owned()
}
/// 記録は標準のエラー出力へ＝Xcode と devicectl の --console で読める
struct Lines;
impl log::Log for Lines {
    fn enabled(&self, m: &log::Metadata) -> bool {
        m.level() <= log::Level::Info
    }
    fn log(&self, r: &log::Record) {
        if self.enabled(r.metadata()) {
            eprintln!("ortho {} {}", r.level(), r.args());
        }
    }
    fn flush(&self) {}
}

/// 視点。ortho.h の OrthoView と同じ並び
#[repr(C)]
struct Spot {
    lon: f64,
    lat: f64,
    zoom: f64,
    pitch: f64,
    bearing: f64,
}
impl From<Spot> for View {
    fn from(s: Spot) -> View {
        View { lon: s.lon, lat: s.lat, zoom: s.zoom, pitch: s.pitch, bearing: s.bearing }
    }
}
/// 加減。ortho.h の OrthoTune と同じ並び
#[repr(C)]
struct Knobs {
    dpr: f64,
    far: f64,
    thin: f64,
    small: f64,
    budget: u64,
    samples: u32,
    aniso: u32,
    roads: i32,
    most: u32,
    lean: bool,
    trim: bool,
    ease: bool,
    signs: bool,
}
/// sources＝改行で区切った「名前=場所」・lang＝空なら地名を出さない。開けなければ null
#[unsafe(no_mangle)]
extern "C" fn ortho_create(layer: *mut c_void, w: u32, h: u32, sources: *const c_char, view: Spot, k: Knobs, lang: *const c_char, ink: Draw) -> *mut App {
    let _ = log::set_logger(&Lines);
    log::set_max_level(log::LevelFilter::Info);
    guard(std::ptr::null_mut(), || {
        let lang = text(lang);
        let names = (!lang.is_empty()).then(|| (lang, Box::new(Pen(ink)) as Box<dyn Ink>));
        let tune = gpu::Tune { samples: k.samples, aniso: k.aniso as u16, lean: k.lean, roads: host::roads(k.roads), trim: k.trim, thin: k.thin as f32 };
        let o = Options { dpr: k.dpr, workers: 0, budget: k.budget, far: k.far, small: k.small, most: k.most, bake: ortho_core::ground::Bake::Off, signs: k.signs };
        let mut a = App::new(Pane { layer, size: (w, h) }, host::sources(&text(sources))?, view.into(), tune, o, names)?;
        a.globe.ease = k.ease;
        Ok(Box::into_raw(Box::new(a)))
    })
}
#[unsafe(no_mangle)]
extern "C" fn ortho_destroy(at: *mut App) {
    guard((), || {
        if !at.is_null() {
            // SAFETY: ortho_create が返した番地を、1 度だけ返す
            drop(unsafe { Box::from_raw(at) });
        }
        Ok(())
    })
}
/// 画面の面か大きさが替わった。null＝無くなった（戻るまでに、もう触らない）
#[unsafe(no_mangle)]
extern "C" fn ortho_surface(at: *mut App, layer: *mut c_void, w: u32, h: u32) -> bool {
    guard(false, || app(at)?.replace((!layer.is_null()).then_some(Pane { layer, size: (w, h) })).map(|_| true))
}
/// 1＝描いた・0＝描く物が無い・-1＝失敗
#[unsafe(no_mangle)]
extern "C" fn ortho_frame(at: *mut App) -> i32 {
    guard(-1, || Ok(app(at)?.frame() as i32))
}
#[unsafe(no_mangle)]
extern "C" fn ortho_gesture(at: *mut App, x0: f64, y0: f64, x1: f64, y1: f64, scale: f64, turn: f64, tilt: f64) {
    guard((), || Ok(app(at)?.gesture((x0, y0), (x1, y1), scale, turn, tilt)))
}
#[unsafe(no_mangle)]
extern "C" fn ortho_held(at: *mut App, held: bool) {
    guard((), || Ok(app(at)?.held(held)))
}
#[unsafe(no_mangle)]
extern "C" fn ortho_look(at: *mut App, view: Spot) {
    guard((), || Ok(app(at)?.look(view.into())))
}
#[unsafe(no_mangle)]
extern "C" fn ortho_hot(at: *mut App, hot: bool) {
    guard((), || {
        app(at)?.globe.hot = hot;
        Ok(())
    })
}
#[unsafe(no_mangle)]
extern "C" fn ortho_fly(at: *mut App, view: Spot) {
    guard((), || Ok(app(at)?.fly(view.into())))
}
#[unsafe(no_mangle)]
extern "C" fn ortho_tap(at: *mut App, x: f64, y: f64) {
    guard((), || Ok(app(at)?.tap(x, y)))
}
#[unsafe(no_mangle)]
extern "C" fn ortho_untap(at: *mut App) {
    guard((), || Ok(app(at)?.untap()))
}
/// 起きた事の印（host.rs の MOVED など）
#[unsafe(no_mangle)]
extern "C" fn ortho_news(at: *mut App) -> i32 {
    guard(0, || Ok(app(at)?.news()))
}
#[unsafe(no_mangle)]
extern "C" fn ortho_tapped(at: *mut App, to: *mut c_char, room: usize) -> usize {
    guard(0, || Ok(copy(&app(at)?.tapped(), to, room)))
}
#[unsafe(no_mangle)]
extern "C" fn ortho_credits(at: *mut App, to: *mut c_char, room: usize) -> usize {
    guard(0, || Ok(copy(&app(at)?.attribution(), to, room)))
}
/// 数を to（5 つ分）へ書く。what＝0 眺め・1 地点 → 画面（a・b・c＝経度・緯度・高さ）・2 画面 → 地面（a・b＝画素）。無ければ false
#[unsafe(no_mangle)]
extern "C" fn ortho_ask(at: *mut App, what: i32, a: f64, b: f64, c: f64, to: *mut f64) -> bool {
    guard(false, || {
        let app = app(at)?;
        let v = app.view();
        let got = match what {
            0 => Some(vec![v.lon, v.lat, v.zoom, v.pitch, v.bearing]),
            1 => app.project(a, b, c).map(|p| vec![p.0, p.1]),
            _ => app.unproject(a, b).map(|p| vec![p.0, p.1, p.2]),
        };
        let Some(got) = got else { return Ok(false) };
        // SAFETY: 呼ぶ側が 5 つ分を用意する。got は 5 つまで
        unsafe { std::ptr::copy_nonoverlapping(got.as_ptr(), to, got.len()) };
        Ok(true)
    })
}
/// 現在地。accuracy が負＝分からなくなった
#[unsafe(no_mangle)]
extern "C" fn ortho_here(at: *mut App, lon: f64, lat: f64, accuracy: f64, time: f64) {
    guard((), || Ok(app(at)?.here((accuracy >= 0.0).then_some(Fix { lon, lat, accuracy, time }))))
}
#[unsafe(no_mangle)]
extern "C" fn ortho_head(at: *mut App, to: f64) {
    guard((), || Ok(app(at)?.head(to)))
}
#[unsafe(no_mangle)]
extern "C" fn ortho_follow(at: *mut App, how: i32) {
    guard((), || Ok(app(at)?.follow(how)))
}
#[unsafe(no_mangle)]
extern "C" fn ortho_following(at: *mut App) -> i32 {
    guard(0, || Ok(app(at)?.following()))
}
#[unsafe(no_mangle)]
extern "C" fn ortho_track(at: *mut App, what: i32) {
    guard((), || Ok(app(at)?.track(what)))
}
#[unsafe(no_mangle)]
extern "C" fn ortho_track_file(at: *mut App, path: *const c_char) {
    guard((), || Ok(app(at)?.track_file(&text(path))))
}
/// 跡を GPX で。返すのは元の長さ＝room が足りなければ、広げて呼び直す
#[unsafe(no_mangle)]
extern "C" fn ortho_gpx(at: *mut App, to: *mut c_char, room: usize) -> usize {
    guard(0, || Ok(copy(&app(at)?.globe.here.track.gpx(), to, room)))
}
/// 範囲の保存。返すのは失敗のわけの長さ（0＝受け付けた）
#[unsafe(no_mangle)]
extern "C" fn ortho_save_plan(at: *mut App, name: *const c_char, id: *const c_char, to: *mut c_char, room: usize) -> usize {
    guard(0, || Ok(copy(&app(at)?.save_plan(&text(name), &text(id)).err().unwrap_or_default(), to, room)))
}
#[unsafe(no_mangle)]
extern "C" fn ortho_save_go(at: *mut App, to: *mut c_char, room: usize) -> usize {
    guard(0, || Ok(copy(&app(at)?.save_go().err().unwrap_or_default(), to, room)))
}
#[unsafe(no_mangle)]
extern "C" fn ortho_save_drop(at: *mut App, id: *const c_char, to: *mut c_char, room: usize) -> usize {
    guard(0, || Ok(copy(&app(at)?.save_drop(&text(id)).err().unwrap_or_default(), to, room)))
}
#[unsafe(no_mangle)]
extern "C" fn ortho_save_stop(at: *mut App) {
    guard((), || Ok(app(at)?.save_stop()))
}
#[unsafe(no_mangle)]
extern "C" fn ortho_save_state(at: *mut App, to: *mut c_char, room: usize) -> usize {
    guard(0, || Ok(copy(&app(at)?.save_state(), to, room)))
}
#[unsafe(no_mangle)]
extern "C" fn ortho_save_list(at: *mut App, to: *mut c_char, room: usize) -> usize {
    guard(0, || Ok(copy(&app(at)?.save_list(), to, room)))
}
#[unsafe(no_mangle)]
extern "C" fn ortho_satellite(at: *mut App, on: bool) {
    guard((), || Ok(app(at)?.satellite(on)))
}
/// 太陽光と影。time＝1970 年からの秒（NaN＝今）
#[unsafe(no_mangle)]
extern "C" fn ortho_sunlight(at: *mut App, on: bool, time: f64) {
    guard((), || Ok(app(at)?.sunlight(on, time)))
}
/// データを重ねる。data が空なら、path のファイルを読む。data は写し取る
#[unsafe(no_mangle)]
extern "C" fn ortho_lay(at: *mut App, name: *const c_char, data: *const u8, size: usize, path: *const c_char, style: *const c_char) {
    guard((), || {
        // SAFETY: Swift の Data（呼んでいる間は生きている）
        let from = if data.is_null() { Input::File(text(path).into()) } else { Input::Bytes(unsafe { std::slice::from_raw_parts(data, size) }.to_vec()) };
        Ok(app(at)?.lay(&text(name), from, &text(style)))
    })
}
/// what＝0 見せ方を替える・1 外す・2 全体が見える所へ飛ぶ。返すのは失敗のわけの長さ（0＝できた）
#[unsafe(no_mangle)]
extern "C" fn ortho_layer(at: *mut App, what: i32, name: *const c_char, style: *const c_char, to: *mut c_char, room: usize) -> usize {
    guard(0, || {
        let (a, name) = (app(at)?, text(name));
        let t = match what {
            0 => a.restyle(&name, &text(style)),
            1 => Ok(a.unlay(&name)),
            _ => a.show(&name),
        };
        Ok(copy(&t.err().unwrap_or_default(), to, room))
    })
}
#[unsafe(no_mangle)]
extern "C" fn ortho_layers(at: *mut App, to: *mut c_char, room: usize) -> usize {
    guard(0, || Ok(copy(&app(at)?.layers(), to, room)))
}
/// 今の視点と、測った値。memory＝GPU のメモリも足す（数えるのに手間が掛かる＝毎コマは呼ばない）
#[unsafe(no_mangle)]
extern "C" fn ortho_stats(at: *mut App, memory: bool, to: *mut c_char, room: usize) -> usize {
    guard(0, || {
        let a = app(at)?;
        Ok(copy(&(a.stats() + &if memory { a.memory() } else { String::new() }), to, room))
    })
}
#[unsafe(no_mangle)]
extern "C" fn ortho_error(to: *mut c_char, room: usize) -> usize {
    WRONG.with_borrow(|e| copy(e, to, room))
}
