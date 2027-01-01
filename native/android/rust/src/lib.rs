//! Kotlin（org.orthoearth.globe.Native）から芯を呼ぶ橋。描くのも呼ぶのも、いつも同じ 1 本の糸（GlobeView の描く糸）。
#![cfg(target_os = "android")]
use jni::JNIEnv;
use jni::objects::{JClass, JObject, JString};
use jni::sys::{jboolean, jdouble, jint, jlong, jstring};
use ndk::native_window::NativeWindow;
use ortho_core::labels::{Ink, Inked};
use ortho_core::{Globe, Options, camera::View, data::Sources, gpu, math};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;
use wgpu::*;

/// 字を絵にする端末の機能（Kotlin の Ink.draw）
struct Pen {
    vm: jni::JavaVM,
    class: jni::objects::GlobalRef,
}
impl Pen {
    fn new(env: &mut JNIEnv) -> jni::errors::Result<Pen> {
        // 組を探せるのは Kotlin から呼ばれた糸だけ＝ここで持っておく
        let class = env.find_class("org/orthoearth/globe/Ink")?;
        Ok(Pen { vm: env.get_java_vm()?, class: env.new_global_ref(class)? })
    }
    fn ask(&self, text: &str, px: f32, bold: bool, halo: f32) -> jni::errors::Result<Option<Vec<u8>>> {
        let mut env = self.vm.attach_current_thread_as_daemon()?;
        // 糸はずっと Kotlin へ戻らない＝作った物をその都度手放す
        let got = env.with_local_frame(8, |env| {
            let text = env.new_string(text)?;
            let r = env.call_static_method(<&JClass>::from(self.class.as_obj()), "draw", "(Ljava/lang/String;FZF)[B", &[(&text).into(), px.into(), bold.into(), halo.into()])?.l()?;
            if r.is_null() { Ok(None) } else { env.convert_byte_array(jni::objects::JByteArray::from(r)).map(Some) }
        });
        if got.is_err() && env.exception_check()? {
            env.exception_clear()?;
        }
        got
    }
}
impl Ink for Pen {
    fn draw(&self, text: &str, px: f32, bold: bool, halo: f32) -> Option<Inked> {
        let b = self.ask(text, px, bold, halo).inspect_err(|e| log::warn!("a name could not be drawn: {e}")).ok()??;
        let n = |i: usize| b.get(i..i + 4).map(|b| u32::from_le_bytes(b.try_into().unwrap()));
        Some(Inked { w: n(0)?, h: n(4)?, width: f32::from_bits(n(8)?), data: b[12..].to_vec() })
    }
}
struct App {
    globe: Globe,
    screen: Option<Screen>,
    instance: Instance,
    adapter: Adapter,
    dpr: f64,
    /// 描き直しが要る印（指で動かした・タイルが届いた）
    dirty: Arc<AtomicBool>,
    /// 直近のコマの、CPU の仕事の時間（ms）
    cpu: f64,
    /// 前の絵が空くのを待った時間と、画面へ渡す時間（ms）
    wait: f64,
    show: f64,
}
/// 並びの順に片付ける＝窓は、その上の面より後まで残す
struct Screen {
    surface: Surface<'static>,
    config: SurfaceConfiguration,
    _window: NativeWindow,
}
fn open(instance: &Instance, window: &NativeWindow) -> Result<Surface<'static>, String> {
    use wgpu::rwh::{AndroidDisplayHandle, AndroidNdkWindowHandle, RawDisplayHandle, RawWindowHandle};
    let target = SurfaceTargetUnsafe::RawHandle {
        raw_display_handle: Some(RawDisplayHandle::Android(AndroidDisplayHandle::new())),
        raw_window_handle: RawWindowHandle::AndroidNdk(AndroidNdkWindowHandle::new(window.ptr().cast())),
    };
    // SAFETY: 窓は Screen が surface より長く持つ
    unsafe { instance.create_surface_unsafe(target) }.map_err(|e| e.to_string())
}
/// シェーダーが出す色はもう画面の値＝変換の付かない形を選ぶ
fn plain(formats: &[TextureFormat]) -> Option<TextureFormat> {
    [TextureFormat::Rgba8Unorm, TextureFormat::Bgra8Unorm].into_iter().find(|f| formats.contains(f))
}
impl App {
    fn new(window: NativeWindow, sources: Sources, view: View, dpr: f64, tune: gpu::Tune, budget: u64, far: f64, small: f64, most: u32, signs: bool, names: Option<(String, Box<dyn Ink>)>) -> Result<App, String> {
        let mut d = InstanceDescriptor::new_without_display_handle();
        d.backends = Backends::VULKAN;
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
        let o = Options { dpr, workers, budget, far, small, most, bake: tune.roads == gpu::Roads::Baked, signs };
        let globe = Globe::new(gpu::Gpu::new(device, queue, format, tune), &sources, view, o, names, Arc::new(move || d.store(true, Ordering::Release)))?;
        globe.problems.iter().for_each(|p| log::warn!("{p}"));
        let mut app = App { globe, screen: None, instance, adapter, dpr, dirty, cpu: 0.0, wait: 0.0, show: 0.0 };
        app.attach(surface, window, format)?;
        Ok(app)
    }
    fn attach(&mut self, surface: Surface<'static>, window: NativeWindow, format: TextureFormat) -> Result<(), String> {
        let (w, h) = (window.width().max(1) as u32, window.height().max(1) as u32);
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
    /// 1 コマを描く。描く物が無ければ false
    fn frame(&mut self) -> bool {
        let Some(s) = &mut self.screen else { return false };
        if !self.dirty.swap(false, Ordering::AcqRel) {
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
        if more {
            self.dirty.store(true, Ordering::Release);
        }
        true
    }
}
/// 芯の中の失敗で、アプリごと落とさない：Kotlin の例外にして返す
fn guard<T>(env: &mut JNIEnv, or: T, f: impl FnOnce(&mut JNIEnv) -> Result<T, String>) -> T {
    let e = match catch_unwind(AssertUnwindSafe(|| f(env))) {
        Ok(Ok(v)) => return v,
        Ok(Err(e)) => e,
        Err(p) => p.downcast_ref::<String>().cloned().or_else(|| p.downcast_ref::<&str>().map(|s| s.to_string())).unwrap_or_else(|| "the native core stopped".into()),
    };
    log::error!("{e}");
    let _ = env.throw_new("java/lang/RuntimeException", e);
    or
}
fn app<'a>(at: jlong) -> Result<&'a mut App, String> {
    // SAFETY: at は create が返した番地で、destroy の後に Kotlin は呼ばない（どちらも同じ糸）
    unsafe { (at as *mut App).as_mut() }.ok_or_else(|| "the globe is closed".into())
}
fn window(env: &JNIEnv, surface: &JObject) -> Result<NativeWindow, String> {
    // SAFETY: surface は android.view.Surface
    unsafe { NativeWindow::from_surface(env.get_raw(), surface.as_raw()) }.ok_or_else(|| "no window".into())
}
/// sources＝改行で区切った「名前=場所」
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_create(
    mut env: JNIEnv, _: JClass, surface: JObject, sources: JString, lon: jdouble, lat: jdouble, zoom: jdouble, pitch: jdouble, bearing: jdouble, dpr: jdouble, samples: jint, aniso: jint, lean: jboolean, roads: jint, budget: jlong, far: jdouble, trim: jboolean, thin: jdouble, small: jdouble, most: jint, ease: jboolean, lang: JString, signs: jboolean,
) -> jlong {
    android_logger::init_once(android_logger::Config::default().with_max_level(log::LevelFilter::Info).with_tag("ortho"));
    guard(&mut env, 0, |env| {
        let list: String = env.get_string(&sources).map_err(|e| e.to_string())?.into();
        let find = |k: &str| list.lines().find_map(|l| l.split_once('=').filter(|p| p.0 == k)).map(|p| p.1.to_string());
        let s = Sources { map: find("map").ok_or("no map bundle")?, patch: find("patch"), dem: find("dem"), world: find("world"), coast: find("coast"), buildings: list.lines().filter_map(|l| l.strip_prefix("buildings=")).map(String::from).collect(), places: find("places"), words: find("words") };
        let lang: String = env.get_string(&lang).map_err(|e| e.to_string())?.into();
        let names = if lang.is_empty() { None } else { Some((lang, Box::new(Pen::new(env).map_err(|e| e.to_string())?) as Box<dyn Ink>)) };
        let w = window(env, &surface)?;
        let mut a = App::new(w, s, View { lon, lat, zoom, pitch, bearing }, dpr, gpu::Tune { trim: trim != 0, thin: thin as f32, samples: samples as u32, aniso: aniso as u16, lean: lean != 0, roads: match roads {
            0 => gpu::Roads::Off,
            5 => gpu::Roads::Baked,
            1 => gpu::Roads::Copies,
            3 => gpu::Roads::Unpainted,
            4 => gpu::Roads::Plain,
            _ => gpu::Roads::Pulled,
        } }, budget as u64, far, small, most as u32, signs != 0, names)?;
        a.globe.ease = ease != 0;
        Ok(Box::into_raw(Box::new(a)) as jlong)
    })
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_destroy(mut env: JNIEnv, _: JClass, at: jlong) {
    guard(&mut env, (), |_| {
        if at != 0 {
            // SAFETY: create が返した番地を、1 度だけ返す
            drop(unsafe { Box::from_raw(at as *mut App) });
        }
        Ok(())
    })
}
/// 画面の面が替わった。null＝無くなった（戻るまでに、もう触らない）
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_surface(mut env: JNIEnv, _: JClass, at: jlong, surface: JObject) {
    guard(&mut env, (), |env| {
        let a = app(at)?;
        a.screen = None;
        if surface.is_null() {
            return Ok(());
        }
        let w = window(env, &surface)?;
        let s = open(&a.instance, &w)?;
        let format = plain(&s.get_capabilities(&a.adapter).formats).ok_or("no plain 8-bit surface format")?;
        a.attach(s, w, format)
    })
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_frame(mut env: JNIEnv, _: JClass, at: jlong) -> jboolean {
    guard(&mut env, 0, |_| Ok(app(at)?.frame() as jboolean))
}
/// 指の動き（画素）：(x0, y0) に在った地面が (x1, y1) へ来る。tilt＝傾ける度
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_gesture(
    mut env: JNIEnv, _: JClass, at: jlong, x0: jdouble, y0: jdouble, x1: jdouble, y1: jdouble, scale: jdouble, turn: jdouble, tilt: jdouble,
) {
    guard(&mut env, (), |_| {
        let a = app(at)?;
        let k = 1.0 / a.dpr;
        if tilt != 0.0 {
            a.globe.tilt(tilt);
        } else {
            a.globe.gesture((x0 * k, y0 * k), (x1 * k, y1 * k), scale, turn);
        }
        a.dirty.store(true, Ordering::Release);
        Ok(())
    })
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_held(mut env: JNIEnv, _: JClass, at: jlong, held: jboolean) {
    guard(&mut env, (), |_| {
        let a = app(at)?;
        a.globe.held = held != 0;
        a.dirty.store(true, Ordering::Release);
        Ok(())
    })
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_look(mut env: JNIEnv, _: JClass, at: jlong, lon: jdouble, lat: jdouble, zoom: jdouble, pitch: jdouble, bearing: jdouble) {
    guard(&mut env, (), |_| {
        let a = app(at)?;
        a.globe.look(View { lon, lat, zoom, pitch, bearing });
        a.dirty.store(true, Ordering::Release);
        Ok(())
    })
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_hot(mut env: JNIEnv, _: JClass, at: jlong, hot: jboolean) {
    guard(&mut env, (), |_| {
        app(at)?.globe.hot = hot != 0;
        Ok(())
    })
}
/// GPU のメモリ：使っている分と、まとめて確保してある分（MB）
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_memory(mut env: JNIEnv, _: JClass, at: jlong) -> jstring {
    guard(&mut env, std::ptr::null_mut(), |env| {
        let r = app(at)?.globe.gpu.device.generate_allocator_report();
        let t = r.map_or(String::new(), |r| format!(" gpu_used={} gpu_held={} gpu_blocks={}", r.total_allocated_bytes >> 20, r.total_reserved_bytes >> 20, r.blocks.len()));
        Ok(env.new_string(t).map_err(|e| e.to_string())?.into_raw())
    })
}
/// 今の視点と、測った値：空白区切りの「名前=値」
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_stats(mut env: JNIEnv, _: JClass, at: jlong) -> jstring {
    guard(&mut env, std::ptr::null_mut(), |env| {
        let a = app(at)?;
        let (v, s) = (a.globe.camera.view, a.globe.stats());
        let alt = math::to_lon_lat(a.globe.camera.eye().pos).2;
        let (t, n) = (a.globe.town_stats(), a.globe.label_stats());
        let t = format!(
            "lon={:.5} lat={:.5} zoom={:.2} pitch={:.0} bearing={:.0} alt={alt:.0} cpu={:.2} gpu={:.2} drawn={} missing={} loading={} held={} mb={:.0} failed={} draws={} segments={} towns={} wait={} tris={} town_mb={:.0} small={:.1} light={} names={} streets={} ink={} names_wait={} names_held={} names_ms={:.2} land_ms={:.2} pick_ms={:.2} label_ms={:.2} draw_ms={:.2} street_ms={:.2} lines={} spots={} tries={} wait_ms={:.2} show_ms={:.2}",
            v.lon, v.lat, v.zoom, v.pitch, v.bearing, a.cpu, a.globe.gpu.gpu_ms(), s.drawn, s.missing, s.loading, s.held, s.bytes as f64 / 1048576.0, s.failed, a.globe.gpu.load.0, a.globe.gpu.load.1, t.drawn, t.missing, t.triangles, t.bytes as f64 / 1048576.0, t.small, a.globe.gpu.light as u8, n.drawn, n.streets, n.waiting, n.missing, n.held, n.ms, a.globe.spent[0], a.globe.spent[1], a.globe.spent[2], a.globe.spent[3], n.street_ms, n.work[0], n.work[1], n.work[2], a.wait, a.show
        );
        Ok(env.new_string(t).map_err(|e| e.to_string())?.into_raw())
    })
}
