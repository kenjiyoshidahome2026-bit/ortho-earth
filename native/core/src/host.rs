//! 端末の画面に出す所：GPU を開き、画面の面を持ち、コマを出す。Android（android/rust）と iPhone（ios/rust）の橋で共通。
//! 描くのも呼ぶのも、いつも同じ 1 本の糸。
use crate::labels::Ink;
use crate::overlay::Input;
use crate::{Globe, Options, When, camera::View, here::{Fix, Follow, TURN}, pick::Tap, save::{self, Saver}, data::{Kept, Sources}, gpu, math};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use wgpu::*;

/// 描く先の窓。Host が面より長く持つ
pub trait Window {
    /// 面を作るための、生の番地
    fn target(&self) -> SurfaceTargetUnsafe;
    /// 大きさ（画素）
    fn size(&self) -> (u32, u32);
}
fn open<W: Window>(instance: &Instance, window: &W) -> Result<Surface<'static>, String> {
    // SAFETY: 窓は Screen が surface より長く持つ
    unsafe { instance.create_surface_unsafe(window.target()) }.map_err(|e| e.to_string())
}
/// 地球儀と、その出し先。Android と iPhone の橋が使う
pub struct Host<W> {
    pub globe: Globe,
    screen: Option<Screen<W>>,
    instance: Instance,
    adapter: Adapter,
    pub dpr: f64,
    /// 描き直しが要る印（指で動かした・タイルが届いた）
    pub dirty: Arc<AtomicBool>,
    /// 直近のコマの、CPU の仕事の時間（ms）
    cpu: f64,
    /// 前の絵が空くのを待った時間と、画面へ渡す時間（ms）
    wait: f64,
    show: f64,
    /// 範囲の保存。置く所が無ければ None
    saver: Option<Saver>,
    /// この時が来たら、描き直す
    wake: Option<Instant>,
    /// 前に知らせた眺め
    told: Option<View>,
    /// 押した所の答え。次に押すまで持つ
    tap: Option<Tap>,
    /// 飛んでいた
    flew: bool,
}
/// news が返す印
pub const MOVED: i32 = 1;
pub const TAPPED: i32 = 2;
pub const LANDED: i32 = 4;
pub const LAID: i32 = 8;
/// 並びの順に片付ける＝窓は、その上の面より後まで残す
struct Screen<W> {
    surface: Surface<'static>,
    config: SurfaceConfiguration,
    _window: W,
}
/// シェーダーが出す色はもう画面の値＝変換の付かない形を選ぶ
fn plain(formats: &[TextureFormat]) -> Option<TextureFormat> {
    [TextureFormat::Rgba8Unorm, TextureFormat::Bgra8Unorm].into_iter().find(|f| formats.contains(f))
}
impl<W: Window> Host<W> {
    /// o の workers と bake はここで決める
    pub fn new(window: W, sources: Sources, view: View, tune: gpu::Tune, o: Options, names: Option<(String, Box<dyn Ink>)>) -> Result<Host<W>, String> {
        let mut d = InstanceDescriptor::new_without_display_handle();
        d.backends = Backends::VULKAN | Backends::METAL;
        let instance = Instance::new(d);
        let surface = open(&instance, &window)?;
        let want = RequestAdapterOptions { compatible_surface: Some(&surface), ..Default::default() };
        let adapter = pollster::block_on(instance.request_adapter(&want)).map_err(|e| e.to_string())?;
        log::info!("{:?}", adapter.get_info());
        let want = DeviceDescriptor { required_features: gpu::features(&adapter), required_limits: Limits::downlevel_defaults().using_resolution(adapter.limits()), memory_hints: gpu::BLOCKS, ..Default::default() };
        let (device, queue) = pollster::block_on(adapter.request_device(&want)).map_err(|e| e.to_string())?;
        let format = plain(&surface.get_capabilities(&adapter).formats).ok_or("no plain 8-bit surface format")?;
        let dirty = Arc::new(AtomicBool::new(true));
        let d = dirty.clone();
        let workers = std::thread::available_parallelism().map_or(4, |n| n.get()).saturating_sub(3).clamp(2, 6);
        let dpr = o.dpr;
        let o = Options { workers, bake: tune.roads.bake(), ..o };
        let lang = names.as_ref().map_or(String::new(), |n| n.0.clone());
        let globe = Globe::new(gpu::Gpu::new(device, queue, format, tune), &sources, view, o, names, Arc::new(move || d.store(true, Ordering::Release)))?;
        globe.problems.iter().for_each(|p| log::warn!("{p}"));
        let saver = globe.keep.clone().and_then(|k| Saver::new(sources, lang, k));
        let mut host = Host { globe, screen: None, instance, adapter, dpr, dirty, cpu: 0.0, wait: 0.0, show: 0.0, saver, wake: None, told: None, flew: false, tap: None };
        host.attach(surface, window, format)?;
        Ok(host)
    }
    fn attach(&mut self, surface: Surface<'static>, window: W, format: TextureFormat) -> Result<(), String> {
        let (w, h) = window.size();
        let (w, h) = (w.max(1), h.max(1));
        let mut config = surface.get_default_config(&self.adapter, w, h).ok_or("the surface does not work with this GPU")?;
        config.format = format;
        config.view_formats = vec![];
        config.present_mode = PresentMode::Fifo;
        config.desired_maximum_frame_latency = 2;
        surface.configure(&self.globe.gpu.device, &config);
        self.screen = Some(Screen { surface, config, _window: window });
        self.dirty.store(true, Ordering::Release);
        Ok(())
    }
    /// 画面の面が替わった。None＝無くなった（戻るまでに、もう触らない）
    pub fn replace(&mut self, window: Option<W>) -> Result<(), String> {
        self.screen = None;
        let Some(w) = window else { return Ok(()) };
        let s = open(&self.instance, &w)?;
        let format = plain(&s.get_capabilities(&self.adapter).formats).ok_or("no plain 8-bit surface format")?;
        self.attach(s, w, format)
    }
    /// 1 コマを描く。描く物が無ければ false
    pub fn frame(&mut self) -> bool {
        let Some(s) = &mut self.screen else { return false };
        let due = self.wake.take_if(|t| *t <= Instant::now()).is_some();
        if !self.dirty.swap(false, Ordering::AcqRel) && !due {
            return false;
        }
        let before = Instant::now();
        let device = &self.globe.gpu.device;
        let _ = device.poll(PollType::Poll);
        use CurrentSurfaceTexture::*;
        let (to, stale) = match s.surface.get_current_texture() {
            Success(t) => (t, false),
            Suboptimal(t) => (t, true),
            Outdated | Lost => {
                s.surface.configure(device, &s.config);
                self.dirty.store(true, Ordering::Release);
                return false;
            }
            _ => {
                self.dirty.store(true, Ordering::Release);
                return false;
            }
        };
        let start = Instant::now();
        self.wait = (start - before).as_secs_f64() * 1e3;
        let more = self.globe.frame(&to.texture.create_view(&Default::default()), (s.config.width, s.config.height));
        self.cpu = start.elapsed().as_secs_f64() * 1e3;
        let done = Instant::now();
        self.globe.gpu.queue.present(to);
        self.show = done.elapsed().as_secs_f64() * 1e3;
        if stale {
            s.surface.configure(&self.globe.gpu.device, &s.config);
        }
        // 画面の書き換えの合図に少し早く合わせる＝1 つ後の合図まで待たない
        self.wake = self.globe.next.map(|n| start + n - Duration::from_millis(4));
        if more {
            self.dirty.store(true, Ordering::Release);
        }
        true
    }
    /// 指の動き（画素）：from に在った地面が to へ来る。tilt＝傾ける度（0 でなければ、傾けるだけ）
    pub fn gesture(&mut self, from: (f64, f64), to: (f64, f64), scale: f64, turn: f64, tilt: f64) {
        let k = 1.0 / self.dpr;
        if tilt != 0.0 {
            self.globe.tilt(tilt);
        } else {
            self.globe.gesture((from.0 * k, from.1 * k), (to.0 * k, to.1 * k), scale, turn);
        }
        self.dirty.store(true, Ordering::Release);
    }
    /// 引いた地図に衛星の絵を使うか
    pub fn satellite(&mut self, on: bool) {
        self.globe.satellite = on;
        self.dirty.store(true, Ordering::Release);
    }
    /// 太陽光と影。at＝1970 年からの秒（数でなければ今）
    pub fn sunlight(&mut self, on: bool, at: f64) {
        self.globe.sunlight = on.then(|| if at.is_finite() { When::At(at) } else { When::Now });
        self.dirty.store(true, Ordering::Release);
    }
    pub fn held(&mut self, held: bool) {
        self.globe.hold(held);
        self.dirty.store(true, Ordering::Release);
    }
    pub fn look(&mut self, v: View) {
        self.globe.look(v);
        self.dirty.store(true, Ordering::Release);
    }
    /// 飛んで行く
    pub fn fly(&mut self, v: View) {
        self.globe.fly(v);
        self.flew = true;
        self.dirty.store(true, Ordering::Release);
    }
    pub fn view(&self) -> View {
        self.globe.camera.view
    }
    /// 画面の点（画素）を押した
    pub fn tap(&mut self, x: f64, y: f64) {
        self.globe.tap(x / self.dpr, y / self.dpr);
    }
    /// 選んだ棟の印を消す
    pub fn untap(&mut self) {
        self.globe.chosen.building = None;
        self.globe.choose(None);
        self.dirty.store(true, Ordering::Release);
    }
    /// 前に聞いてから起きた事（MOVED・TAPPED・LANDED・LAID の和）。毎コマ聞ける軽さ
    pub fn news(&mut self) -> i32 {
        let mut n = 0;
        if self.told != Some(self.view()) {
            self.told = Some(self.view());
            n |= MOVED;
        }
        if self.globe.overlays.land() {
            self.dirty.store(true, Ordering::Release);
            n |= LAID;
        }
        if let Some(t) = self.globe.chosen.take() {
            self.globe.choose(t.feature.as_ref().map(|f| (f.layer.clone(), f.index)));
            self.tap = Some(t);
            self.dirty.store(true, Ordering::Release);
            n |= TAPPED;
        }
        if self.flew && !self.globe.flying() {
            self.flew = false;
            n |= LANDED;
        }
        n
    }
    /// 押した所の答え（JSON）。空を押したら lon が無い・建物が無ければ building が無い
    pub fn tapped(&self) -> String {
        let Some(t) = &self.tap else { return "{}".into() };
        let mut o = serde_json::Map::new();
        if let Some((lon, lat, h)) = t.place {
            o.extend([("lon", lon), ("lat", lat), ("height", h)].map(|(k, v)| (k.to_string(), v.into())));
        }
        if let Some(b) = &t.building {
            let props: serde_json::Map<_, _> = b.props.iter().map(|(k, v)| (k.clone(), v.clone().into())).collect();
            o.insert("building".into(), serde_json::json!({"height": b.height, "props": props}));
        }
        if let Some(f) = &t.feature {
            let props: serde_json::Value = serde_json::from_str(&f.props).unwrap_or_default();
            o.insert("feature".into(), serde_json::json!({"layer": f.layer, "index": f.index, "props": props}));
        }
        serde_json::Value::Object(o).to_string()
    }
    /// データを重ねる。読み終わりは news の LAID・中身は layers で
    pub fn lay(&mut self, name: &str, from: Input, style: &str) {
        self.globe.overlays.put(name, from, style);
    }
    /// 見せ方だけを替える
    pub fn restyle(&mut self, name: &str, style: &str) -> Result<(), String> {
        self.globe.overlays.style(name, style)
    }
    pub fn unlay(&mut self, name: &str) {
        self.globe.overlays.remove(name);
        self.dirty.store(true, Ordering::Release);
    }
    /// 重ねた物の一覧（JSON・下から上の順）
    pub fn layers(&self) -> String {
        self.globe.overlays.list()
    }
    /// 重ねた物の全体が見える所へ飛ぶ
    pub fn show(&mut self, name: &str) -> Result<(), String> {
        let b = self.globe.overlays.bounds(name).ok_or("the layer is not ready")?;
        let (w, h) = (self.globe.camera.w, self.globe.camera.h);
        self.fly(View::over(b, w, h));
        Ok(())
    }
    /// 地点 → 画面（画素）。h が数でなければ、地面の高さ。見えない所は None
    pub fn project(&self, lon: f64, lat: f64, h: f64) -> Option<(f64, f64)> {
        self.globe.project(lon, lat, Some(h).filter(|h| h.is_finite())).map(|(x, y)| (x * self.dpr, y * self.dpr))
    }
    /// 画面の点（画素）の下の地面：経度・緯度・高さ
    pub fn unproject(&self, x: f64, y: f64) -> Option<(f64, f64, f64)> {
        self.globe.ground_at(x / self.dpr, y / self.dpr)
    }
    /// 出典（改行で区切る）
    pub fn attribution(&self) -> String {
        let mut all = self.globe.attribution.clone();
        all.extend(self.globe.overlays.credits().map(String::from));
        all.join("\n")
    }
    /// 現在地が届いた。None＝分からなくなった
    pub fn here(&mut self, fix: Option<Fix>) {
        self.globe.here.put(fix, Instant::now());
        self.dirty.store(true, Ordering::Release);
    }
    /// 向き（度・北が 0・時計回り）。数でなければ、分からない。細かい揺れは渡す側で捨てる
    pub fn head(&mut self, to: f64) {
        self.globe.here.head(Some(to));
        let soon = Instant::now() + TURN;
        self.wake = Some(self.wake.map_or(soon, |w| w.min(soon)));
    }
    /// 0＝追いかけない・1＝現在地を真ん中に・2＝向いている方を上に
    pub fn follow(&mut self, how: i32) {
        let how = [Follow::Off, Follow::Place, Follow::Heading].get(how as usize).copied().unwrap_or_default();
        self.globe.here.follow(how, self.globe.camera.view, Instant::now());
        self.dirty.store(true, Ordering::Release);
    }
    pub fn following(&self) -> i32 {
        self.globe.here.following() as i32
    }
    /// 跡：0＝記録を止める・1＝記録する・2＝消す
    pub fn track(&mut self, what: i32) {
        match what {
            0 | 1 => self.globe.here.track.record(what == 1),
            _ => self.globe.here.track.clear(),
        }
        self.dirty.store(true, Ordering::Release);
    }
    /// 跡を置くファイル。在れば続きを読む
    pub fn track_file(&mut self, path: &str) {
        self.globe.here.track.open(path);
        self.dirty.store(true, Ordering::Release);
    }
    /// 今の画面の範囲を、真上から見た大きさで。name＝一覧に出す名前・id＝保存し直す範囲（空＝新しく）。
    /// 大きさを数え終えると、進みが "planned" になる。取り始めるのは save_go
    pub fn save_plan(&mut self, name: &str, id: &str) -> Result<(), String> {
        let (w, h) = self.screen.as_ref().map_or((0, 0), |s| (s.config.width, s.config.height));
        let v = self.globe.camera.view;
        let b = save::Area::of_view(v.lon, v.lat, v.zoom, w as f64 / self.dpr, h as f64 / self.dpr);
        self.saver()?.plan(b, name, id)
    }
    pub fn save_go(&self) -> Result<(), String> {
        self.saver()?.go()
    }
    pub fn save_stop(&self) {
        self.saver().map_or((), |s| s.stop())
    }
    /// 進み（JSON）
    pub fn save_state(&self) -> String {
        self.saver().map_or_else(|_| r#"{"state":"none"}"#.into(), |s| s.state())
    }
    /// 保存した範囲の一覧（JSON）
    pub fn save_list(&self) -> String {
        self.saver().map_or_else(|_| "[]".into(), |s| s.list())
    }
    pub fn save_drop(&self, id: &str) -> Result<(), String> {
        self.saver()?.drop_area(id)
    }
    fn saver(&self) -> Result<&Saver, String> {
        self.saver.as_ref().ok_or_else(|| "no folder to save in".into())
    }
    /// GPU のメモリ：使っている分と、まとめて確保してある分（MB）
    pub fn memory(&self) -> String {
        let r = self.globe.gpu.device.generate_allocator_report();
        r.map_or(String::new(), |r| format!(" gpu_used={} gpu_held={} gpu_blocks={}", r.total_allocated_bytes >> 20, r.total_reserved_bytes >> 20, r.blocks.len()))
    }
    /// 今の視点と、測った値：空白区切りの「名前=値」
    pub fn stats(&self) -> String {
        let (v, s) = (self.globe.camera.view, self.globe.stats());
        let alt = math::to_lon_lat(self.globe.camera.eye().pos).2;
        let track = self.globe.here.track.size();
        let (t, n) = (self.globe.town_stats(), self.globe.label_stats());
        format!(
            "lon={:.5} lat={:.5} zoom={:.2} pitch={:.0} bearing={:.0} alt={alt:.0} cpu={:.2} gpu={:.2} drawn={} missing={} loading={} held={} mb={:.0} failed={} draws={} segments={} towns={} wait={} tris={} town_mb={:.0} small={:.1} light={} names={} streets={} ink={} names_wait={} names_held={} names_ms={:.2} land_ms={:.2} pick_ms={:.2} label_ms={:.2} draw_ms={:.2} street_ms={:.2} lines={} spots={} tries={} wait_ms={:.2} show_ms={:.2} kept_mb={:.0} track={} track_m={:.0} follow={}",
            v.lon, v.lat, v.zoom, v.pitch, v.bearing, self.cpu, self.globe.gpu.gpu_ms(), s.drawn, s.missing, s.loading, s.held, s.bytes as f64 / 1048576.0, s.failed, self.globe.gpu.load.0, self.globe.gpu.load.1, t.drawn, t.missing, t.triangles, t.bytes as f64 / 1048576.0, t.small, self.globe.gpu.light as u8, n.drawn, n.streets, n.waiting, n.missing, n.held, n.ms, self.globe.spent[0], self.globe.spent[1], self.globe.spent[2], self.globe.spent[3], n.street_ms, n.work[0], n.work[1], n.work[2], self.wait, self.show, self.globe.kept() as f64 / 1048576.0, track.1, track.0, self.following()
        )
    }
}
/// 改行で区切った「名前=場所」から、束の在りかを読む
pub fn sources(list: &str) -> Result<Sources, String> {
    let find = |k: &str| list.lines().find_map(|l| l.split_once('=').filter(|p| p.0 == k)).map(|p| p.1.to_string());
    let keep = find("keep").map(|dir| Kept { dir, most: find("keep-mb").and_then(|n| n.parse().ok()).unwrap_or(300u64) << 20, alone: find("alone").is_some(), saved: find("saved") });
    Ok(Sources { map: find("map").ok_or("no map bundle")?, patch: find("patch"), dem: find("dem"), world: find("world"), coast: find("coast"), buildings: list.lines().filter_map(|l| l.strip_prefix("buildings=")).map(String::from).collect(), places: find("places"), words: find("words"), satellite: find("satellite"), keep })
}
/// 道の描き方の番号（アプリから渡す物）
pub fn roads(n: i32) -> gpu::Roads {
    match n {
        0 => gpu::Roads::Off,
        5 => gpu::Roads::Baked,
        6 => gpu::Roads::Painted,
        1 => gpu::Roads::Copies,
        3 => gpu::Roads::Unpainted,
        4 => gpu::Roads::Plain,
        _ => gpu::Roads::Pulled,
    }
}
/// 芯の中の失敗で、アプリごと落とさない
pub fn safely<T>(f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(f))
        .unwrap_or_else(|p| Err(p.downcast_ref::<String>().cloned().or_else(|| p.downcast_ref::<&str>().map(|s| s.to_string())).unwrap_or_else(|| "the native core stopped".into())))
}
