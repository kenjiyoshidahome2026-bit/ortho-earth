//! Kotlin（org.orthoearth.globe.Native）から芯を呼ぶ橋。描くのも呼ぶのも、いつも同じ 1 本の糸（GlobeView の描く糸）。
#![cfg(target_os = "android")]
use jni::JNIEnv;
use jni::objects::{JByteArray, JDoubleArray, JClass, JObject, JString};
use jni::sys::{jboolean, jdouble, jint, jlong, jstring};
use ndk::native_window::NativeWindow;
use ortho_core::here::Fix;
use ortho_core::host::{self, Window};
use ortho_core::overlay::Input;
use ortho_core::labels::{Ink, Inked};
use ortho_core::{Options, camera::View, gpu};
use wgpu::SurfaceTargetUnsafe;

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
struct Pane(NativeWindow);
impl Window for Pane {
    fn target(&self) -> SurfaceTargetUnsafe {
        use wgpu::rwh::{AndroidDisplayHandle, AndroidNdkWindowHandle, RawDisplayHandle, RawWindowHandle};
        SurfaceTargetUnsafe::RawHandle {
            raw_display_handle: Some(RawDisplayHandle::Android(AndroidDisplayHandle::new())),
            raw_window_handle: RawWindowHandle::AndroidNdk(AndroidNdkWindowHandle::new(self.0.ptr().cast())),
        }
    }
    fn size(&self) -> (u32, u32) {
        (self.0.width().max(1) as u32, self.0.height().max(1) as u32)
    }
}
type App = host::Host<Pane>;
/// 芯の中の失敗で、アプリごと落とさない：Kotlin の例外にして返す
fn guard<T>(env: &mut JNIEnv, or: T, f: impl FnOnce(&mut JNIEnv) -> Result<T, String>) -> T {
    let e = match host::safely(|| f(env)) {
        Ok(v) => return v,
        Err(e) => e,
    };
    log::error!("{e}");
    let _ = env.throw_new("java/lang/RuntimeException", e);
    or
}
fn app<'a>(at: jlong) -> Result<&'a mut App, String> {
    // SAFETY: at は create が返した番地で、destroy の後に Kotlin は呼ばない（どちらも同じ糸）
    unsafe { (at as *mut App).as_mut() }.ok_or_else(|| "the globe is closed".into())
}
fn window(env: &JNIEnv, surface: &JObject) -> Result<Pane, String> {
    // SAFETY: surface は android.view.Surface
    unsafe { NativeWindow::from_surface(env.get_raw(), surface.as_raw()) }.map(Pane).ok_or_else(|| "no window".into())
}
/// sources＝改行で区切った「名前=場所」
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_create(
    mut env: JNIEnv, _: JClass, surface: JObject, sources: JString, lon: jdouble, lat: jdouble, zoom: jdouble, pitch: jdouble, bearing: jdouble, dpr: jdouble, samples: jint, aniso: jint, lean: jboolean, roads: jint, budget: jlong, far: jdouble, trim: jboolean, thin: jdouble, small: jdouble, most: jint, ease: jboolean, lang: JString, signs: jboolean,
) -> jlong {
    android_logger::init_once(android_logger::Config::default().with_max_level(log::LevelFilter::Info).with_tag("ortho"));
    guard(&mut env, 0, |env| {
        let list: String = env.get_string(&sources).map_err(|e| e.to_string())?.into();
        let s = host::sources(&list)?;
        let lang: String = env.get_string(&lang).map_err(|e| e.to_string())?.into();
        let names = if lang.is_empty() { None } else { Some((lang, Box::new(Pen::new(env).map_err(|e| e.to_string())?) as Box<dyn Ink>)) };
        let w = window(env, &surface)?;
        let mut a = App::new(w, s, View { lon, lat, zoom, pitch, bearing }, gpu::Tune { trim: trim != 0, thin: thin as f32, samples: samples as u32, aniso: aniso as u16, lean: lean != 0, roads: host::roads(roads) }, Options { dpr, workers: 0, budget: budget as u64, far, small, most: most as u32, bake: ortho_core::ground::Bake::Off, signs: signs != 0 }, names)?;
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
        let w = if surface.is_null() { None } else { Some(window(env, &surface)?) };
        app(at)?.replace(w)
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
        app(at)?.gesture((x0, y0), (x1, y1), scale, turn, tilt);
        Ok(())
    })
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_held(mut env: JNIEnv, _: JClass, at: jlong, held: jboolean) {
    guard(&mut env, (), |_| {
        app(at)?.held(held != 0);
        Ok(())
    })
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_look(mut env: JNIEnv, _: JClass, at: jlong, lon: jdouble, lat: jdouble, zoom: jdouble, pitch: jdouble, bearing: jdouble) {
    guard(&mut env, (), |_| {
        app(at)?.look(View { lon, lat, zoom, pitch, bearing });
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
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_fly(mut env: JNIEnv, _: JClass, at: jlong, lon: jdouble, lat: jdouble, zoom: jdouble, pitch: jdouble, bearing: jdouble) {
    guard(&mut env, (), |_| Ok(app(at)?.fly(View { lon, lat, zoom, pitch, bearing })))
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_tap(mut env: JNIEnv, _: JClass, at: jlong, x: jdouble, y: jdouble) {
    guard(&mut env, (), |_| Ok(app(at)?.tap(x, y)))
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_untap(mut env: JNIEnv, _: JClass, at: jlong) {
    guard(&mut env, (), |_| Ok(app(at)?.untap()))
}
/// 起きた事の印（host.rs の MOVED など）
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_news(mut env: JNIEnv, _: JClass, at: jlong) -> jint {
    guard(&mut env, 0, |_| Ok(app(at)?.news()))
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_tapped(mut env: JNIEnv, _: JClass, at: jlong) -> jstring {
    guard(&mut env, std::ptr::null_mut(), |env| {
        let t = app(at)?.tapped();
        Ok(env.new_string(t).map_err(|e| e.to_string())?.into_raw())
    })
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_credits(mut env: JNIEnv, _: JClass, at: jlong) -> jstring {
    guard(&mut env, std::ptr::null_mut(), |env| {
        let t = app(at)?.attribution();
        Ok(env.new_string(t).map_err(|e| e.to_string())?.into_raw())
    })
}
/// 数を to へ書く。what＝0 眺め（5 つ）・1 地点 → 画面（a・b・c＝経度・緯度・高さ、2 つ）・2 画面 → 地面（a・b＝画素、3 つ）。無ければ false
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_ask(mut env: JNIEnv, _: JClass, at: jlong, what: jint, a: jdouble, b: jdouble, c: jdouble, to: JDoubleArray) -> jboolean {
    guard(&mut env, 0, |env| {
        let app = app(at)?;
        let v = app.view();
        let got = match what {
            0 => Some(vec![v.lon, v.lat, v.zoom, v.pitch, v.bearing]),
            1 => app.project(a, b, c).map(|p| vec![p.0, p.1]),
            _ => app.unproject(a, b).map(|p| vec![p.0, p.1, p.2]),
        };
        let Some(got) = got else { return Ok(0) };
        env.set_double_array_region(&to, 0, &got).map_err(|e| e.to_string())?;
        Ok(1)
    })
}
/// 現在地。accuracy が負＝分からなくなった
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_here(mut env: JNIEnv, _: JClass, at: jlong, lon: jdouble, lat: jdouble, accuracy: jdouble, time: jdouble) {
    guard(&mut env, (), |_| Ok(app(at)?.here((accuracy >= 0.0).then_some(Fix { lon, lat, accuracy, time }))))
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_head(mut env: JNIEnv, _: JClass, at: jlong, to: jdouble) {
    guard(&mut env, (), |_| Ok(app(at)?.head(to)))
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_follow(mut env: JNIEnv, _: JClass, at: jlong, how: jint) {
    guard(&mut env, (), |_| Ok(app(at)?.follow(how)))
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_following(mut env: JNIEnv, _: JClass, at: jlong) -> jint {
    guard(&mut env, 0, |_| Ok(app(at)?.following()))
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_track(mut env: JNIEnv, _: JClass, at: jlong, what: jint) {
    guard(&mut env, (), |_| Ok(app(at)?.track(what)))
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_trackFile(mut env: JNIEnv, _: JClass, at: jlong, path: JString) {
    guard(&mut env, (), |env| {
        let path: String = env.get_string(&path).map_err(|e| e.to_string())?.into();
        Ok(app(at)?.track_file(&path))
    })
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_gpx(mut env: JNIEnv, _: JClass, at: jlong) -> jstring {
    guard(&mut env, std::ptr::null_mut(), |env| {
        let t = app(at)?.globe.here.track.gpx();
        Ok(env.new_string(t).map_err(|e| e.to_string())?.into_raw())
    })
}
/// 範囲の保存。失敗は、そのわけを返す（空＝受け付けた）
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_savePlan(mut env: JNIEnv, _: JClass, at: jlong, name: JString, id: JString) -> jstring {
    guard(&mut env, std::ptr::null_mut(), |env| {
        let name: String = env.get_string(&name).map_err(|e| e.to_string())?.into();
        let id: String = env.get_string(&id).map_err(|e| e.to_string())?.into();
        let t = app(at)?.save_plan(&name, &id).err().unwrap_or_default();
        Ok(env.new_string(t).map_err(|e| e.to_string())?.into_raw())
    })
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_saveGo(mut env: JNIEnv, _: JClass, at: jlong) -> jstring {
    guard(&mut env, std::ptr::null_mut(), |env| {
        let t = app(at)?.save_go().err().unwrap_or_default();
        Ok(env.new_string(t).map_err(|e| e.to_string())?.into_raw())
    })
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_saveDrop(mut env: JNIEnv, _: JClass, at: jlong, id: JString) -> jstring {
    guard(&mut env, std::ptr::null_mut(), |env| {
        let id: String = env.get_string(&id).map_err(|e| e.to_string())?.into();
        let t = app(at)?.save_drop(&id).err().unwrap_or_default();
        Ok(env.new_string(t).map_err(|e| e.to_string())?.into_raw())
    })
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_saveStop(mut env: JNIEnv, _: JClass, at: jlong) {
    guard(&mut env, (), |_| Ok(app(at)?.save_stop()))
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_saveState(mut env: JNIEnv, _: JClass, at: jlong) -> jstring {
    guard(&mut env, std::ptr::null_mut(), |env| {
        let t = app(at)?.save_state();
        Ok(env.new_string(t).map_err(|e| e.to_string())?.into_raw())
    })
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_saveList(mut env: JNIEnv, _: JClass, at: jlong) -> jstring {
    guard(&mut env, std::ptr::null_mut(), |env| {
        let t = app(at)?.save_list();
        Ok(env.new_string(t).map_err(|e| e.to_string())?.into_raw())
    })
}
/// 引いた地図に衛星の絵を使うか
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_satellite(mut env: JNIEnv, _: JClass, at: jlong, on: jboolean) {
    guard(&mut env, (), |_| Ok(app(at)?.satellite(on != 0)))
}
/// 太陽光と影。at＝1970 年からの秒（NaN＝今）
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_sunlight(mut env: JNIEnv, _: JClass, handle: jlong, on: jboolean, at: jdouble) {
    guard(&mut env, (), |_| Ok(app(handle)?.sunlight(on != 0, at)))
}
/// データを重ねる。bytes が無ければ path のファイルを読む
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_lay(mut env: JNIEnv, _: JClass, at: jlong, name: JString, bytes: JByteArray, path: JString, style: JString) {
    guard(&mut env, (), |env| {
        let mut read = |s: &JString| env.get_string(s).map(String::from).map_err(|e| e.to_string());
        let (name, path, style) = (read(&name)?, read(&path)?, read(&style)?);
        let from = if bytes.is_null() { Input::File(path.into()) } else { Input::Bytes(env.convert_byte_array(&bytes).map_err(|e| e.to_string())?) };
        Ok(app(at)?.lay(&name, from, &style))
    })
}
/// what＝0 見せ方を替える・1 外す・2 全体が見える所へ飛ぶ。返すのは失敗のわけ（空＝できた）
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_layer(mut env: JNIEnv, _: JClass, at: jlong, what: jint, name: JString, style: JString) -> jstring {
    guard(&mut env, std::ptr::null_mut(), |env| {
        let mut read = |s: &JString| env.get_string(s).map(String::from).map_err(|e| e.to_string());
        let (name, style) = (read(&name)?, read(&style)?);
        let app = app(at)?;
        let t = match what {
            0 => app.restyle(&name, &style),
            1 => Ok(app.unlay(&name)),
            _ => app.show(&name),
        };
        Ok(env.new_string(t.err().unwrap_or_default()).map_err(|e| e.to_string())?.into_raw())
    })
}
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_layers(mut env: JNIEnv, _: JClass, at: jlong) -> jstring {
    guard(&mut env, std::ptr::null_mut(), |env| {
        let t = app(at)?.layers();
        Ok(env.new_string(t).map_err(|e| e.to_string())?.into_raw())
    })
}
/// GPU のメモリ：使っている分と、まとめて確保してある分（MB）
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_memory(mut env: JNIEnv, _: JClass, at: jlong) -> jstring {
    guard(&mut env, std::ptr::null_mut(), |env| {
        let t = app(at)?.memory();
        Ok(env.new_string(t).map_err(|e| e.to_string())?.into_raw())
    })
}
/// 今の視点と、測った値：空白区切りの「名前=値」
#[unsafe(no_mangle)]
extern "system" fn Java_org_orthoearth_globe_Native_stats(mut env: JNIEnv, _: JClass, at: jlong) -> jstring {
    guard(&mut env, std::ptr::null_mut(), |env| {
        let t = app(at)?.stats();
        Ok(env.new_string(t).map_err(|e| e.to_string())?.into_raw())
    })
}
