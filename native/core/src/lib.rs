//! Ortho Earth V3 の描画の芯（Android・iPhone 共通）。シェーダーとタイルは Web 版と同じ物を使う。
pub mod buildings;
pub mod bundle;
pub mod camera;
pub mod data;
pub mod geo;
pub mod gpu;
pub mod glide;
pub mod ground;
pub mod here;
pub mod host;
pub mod hpxd;
pub mod keep;
pub mod labels;
pub mod lines;
pub mod math;
pub mod names;
pub mod overlay;
pub mod pick;
pub mod save;
pub mod signs;
pub mod streets;
pub mod style;
pub mod sun;
pub mod tiles;

use buildings::{Rule, Towns};
use camera::{Camera, View, meters_per_pixel};
use data::{Data, Sources};
use gpu::{Gpu, Item};
use labels::{Ink, Labels};
use std::sync::Arc;
use tiles::{Stats, Tiles, last_zoom};

/// 読んで作る糸の仕事：描く糸に CPU を譲る
fn yielding(work: impl FnOnce()) {
    // SAFETY: 今の糸の優先度を下げるだけ（Linux と Android では、0＝呼んだ糸）
    #[cfg(any(target_os = "android", target_os = "linux"))]
    unsafe {
        libc::setpriority(libc::PRIO_PROCESS, 0, 5);
    }
    // SAFETY: 今の糸の段階を、描く糸（user interactive）の 1 つ下にするだけ
    #[cfg(target_vendor = "apple")]
    unsafe {
        libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_USER_INITIATED, 0);
    }
    work();
}
pub struct Options {
    /// 画面の目盛り 1 つが何画素か
    pub dpr: f64,
    pub workers: usize,
    /// GPU に置いてよいタイルの大きさ（バイト）
    pub budget: u64,
    /// 注視点より遠い所を粗くする強さ（0＝しない）
    pub far: f64,
    /// 画面でこの高さ（目盛り px）に満たない建物は描かない。0＝建物を出さない
    pub small: f64,
    /// 一度に描く建物の三角形のおよその上限。超える眺めでは、低い棟から省く
    pub most: u32,
    /// 道を、線としてではなく地面の絵に描き込む
    pub bake: ground::Bake,
    /// 道路番号の標識を出す（Web 版と同じく、地名とは別に選ぶ）
    pub signs: bool,
}
/// Web 版の低スペックモードと同じ強さ
pub const FAR: f64 = 0.7;
/// 地球儀 1 つ。描く先（画面か絵）は呼ぶ側が持つ
pub struct Globe {
    pub camera: Camera,
    pub gpu: Gpu,
    tiles: Tiles,
    towns: Option<Towns>,
    labels: Option<Labels>,
    small: f64,
    dpr: f64,
    pub attribution: Vec<String>,
    pub problems: Vec<String>,
    keep: Option<Arc<keep::Keep>>,
    /// 指で動かしている間は、注視点の高さを変えない
    held: bool,
    /// 前のコマで持っていた地面と建物の量（増減したら、地名の隠れ方を調べ直す）
    held_bytes: (u64, u64),
    /// 跡の高さを読んだ時の、地面の量
    heard: u64,
    glide: glide::Glide,
    fly: Option<(std::time::Instant, camera::Flight)>,
    data: Arc<Data>,
    /// 押して選んだ棟と、探している印
    pub chosen: pick::Chosen,
    arrived: Arc<dyn Fn() + Send + Sync>,
    /// 利用者のデータ（GeoJSON・GeoPBF）
    pub overlays: overlay::Overlays,
    /// 現在地と、歩いた跡
    pub here: here::Here,
    /// 引いた地図に衛星の絵を使う（束が在る時）
    pub satellite: bool,
    /// 太陽光と影。None＝いつでも昼の一様な明るさ
    pub sunlight: Option<When>,
    /// 重い時、動いている間だけ縁のなめらかさを切る
    pub ease: bool,
    /// 端末が熱い。ease なら、動いている間は初めから軽く描く
    pub hot: bool,
    /// 頼まれた眺めのまま＝届いた地形の高さにだけ合わせ、経緯度と zoom は変えない。指で動かすまで
    staying: bool,
    /// 前のコマの目と、最後に動いた時刻
    last: Option<(math::V3, math::V3, std::time::Instant)>,
    pace: Pace,
    /// 次のコマを続けて描かなくてよい時、この時間の後に 1 コマ描く（現在地を追う間）
    pub next: Option<std::time::Duration>,
    /// 直近のコマの内訳（ms）：届いた物を受け取る・タイルと建物を選ぶ・地名・描く命令を作って送る
    pub spent: [f64; 4],
}
/// いつの太陽か
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum When {
    /// 今。太陽は 1 分ごとに動かす（電池のため。1 分で 0.25 度）
    Now,
    /// 1970 年からの秒
    At(f64),
}
const MINUTE: f64 = 60.0;
/// 動いている間のコマの間隔。GPU の時間では決めない＝余裕のある時は GPU が自分で速さを落とし、いつも忙しく見える
#[derive(Default)]
struct Pace {
    before: Option<std::time::Instant>,
    /// 直近 32 コマの、間に合わなかった印
    late: u32,
    /// 間に合ったコマが続いた数
    steady: u32,
}
impl Pace {
    /// 1 コマごとに呼ぶ。遅れが続いていれば true
    fn tick(&mut self, now: std::time::Instant, moving: bool) -> bool {
        let gap = self.before.replace(now).map_or(0.0, |t| (now - t).as_secs_f64() * 1e3);
        if !moving {
            self.late = 0;
            self.steady = 0;
        } else if gap < 200.0 {
            self.late = self.late << 1 | (gap > LATE) as u32;
            self.steady = if gap > LATE { 0 } else { self.steady + 1 };
        }
        self.late.count_ones() >= 4
    }
    /// もう間に合っている（60 fps で約 3 秒）
    fn calm(&self) -> bool {
        self.steady >= 180
    }
}
/// 1 コマがこれ（ms）より長ければ、間に合わなかったと見る（60 fps で 1 コマ飛ばすと 33 ms）
const LATE: f64 = 24.0;
/// 止まってからこの時間で、きれいな描き方に戻す
const REST: std::time::Duration = std::time::Duration::from_millis(150);
impl Globe {
    /// names＝地名を見せる言語と、字を絵にする端末の機能（無ければ字を出さない）・arrived＝タイルが届いた＝もう 1 コマ描いてほしい時に、別の糸から呼ぶ
    pub fn new(gpu: Gpu, sources: &Sources, view: View, o: Options, names: Option<(String, Box<dyn Ink>)>, arrived: Arc<dyn Fn() + Send + Sync>) -> bundle::Res<Globe> {
        let data = Data::open(sources)?;
        let (attribution, problems, keep) = (data.attribution.clone(), data.problems.clone(), data.keep.clone());
        let data = Arc::new(data);
        let towns = if o.small > 0.0 { Towns::new(data.clone(), gpu.loader(), o.most, arrived.clone()) } else { None };
        let labels = names.and_then(|(lang, ink)| Labels::new(data.clone(), lang, ink, o.dpr, o.signs, arrived.clone()));
        let overlays = overlay::Overlays::new(arrived.clone());
        let tiles = Tiles::new(data.clone(), gpu.loader(), o.dpr, o.workers, o.budget, o.far, o.bake, overlays.scene(), arrived.clone());
        Ok(Globe { camera: Camera::new(view), gpu, tiles, towns, labels, small: o.small, dpr: o.dpr, attribution, problems, keep, held: false, held_bytes: (0, 0), heard: 0, glide: Default::default(), fly: None, data, chosen: Default::default(), arrived, overlays, here: Default::default(), satellite: true, sunlight: None, ease: false, hot: false, staying: true, last: None, pace: Pace::default(), next: None, spent: [0.0; 4] })
    }
    /// この眺めにする
    pub fn look(&mut self, view: View) {
        self.camera.set(view);
        self.stay();
    }
    /// 頼まれた眺めに任せる：飛ぶのも滑るのも追いかけるのも、やめる
    fn stay(&mut self) {
        self.fly = None;
        self.staying = true;
        self.glide.stop();
        self.here.follow(here::Follow::Off, self.camera.view, std::time::Instant::now());
    }
    /// 飛んで行く。指が触れると、そこで止まる
    pub fn fly(&mut self, to: View) {
        self.stay();
        self.fly = Some((std::time::Instant::now(), camera::Flight::new(self.camera.view, to, self.camera.h)));
    }
    pub fn flying(&self) -> bool {
        self.fly.is_some()
    }
    /// 地点 → 画面（目盛り px）。h＝高さ（None＝地面）。目の後ろと、地球の裏側は None
    pub fn project(&self, lon: f64, lat: f64, h: Option<f64>) -> Option<(f64, f64)> {
        let eye = self.camera.eye();
        let p = math::ecef(lon, lat, h.unwrap_or_else(|| self.tiles.height_at(lon, lat)));
        if tiles::Cull::new(&eye).beyond(p) {
            return None;
        }
        eye.screen(p).map(|(x, y, _)| (x, y))
    }
    /// 画面の点（目盛り px）の下の地面：経度・緯度・高さ。空なら None
    pub fn ground_at(&self, x: f64, y: f64) -> Option<(f64, f64, f64)> {
        let eye = self.camera.eye();
        pick::land(&eye, eye.ray(x, y), |lon, lat| self.tiles.height_at(lon, lat)).map(|(_, p)| math::to_lon_lat(p))
    }
    /// 画面の点を押した。建物は別の糸で探し、見つかると chosen に入る
    pub fn tap(&mut self, x: f64, y: f64) {
        let eye = self.camera.eye();
        let dir = eye.ray(x, y);
        let land = pick::land(&eye, dir, |lon, lat| self.tiles.height_at(lon, lat));
        let view = self.camera.view;
        let town = self.towns.as_ref().filter(|_| view.zoom >= buildings::FROM).map(|t| (t.order(), t.same(Rule::new(&eye, view.zoom, view.pitch, self.small))));
        // 指の太さの分、12 目盛りまで離れていても当たり
        let laid = land.and_then(|(d, p)| {
            let (lon, lat, _) = math::to_lon_lat(p);
            self.overlays.seeker(lon, lat, 12.0 * d / eye.focal)
        });
        self.chosen.seek(self.data.clone(), &eye, dir, land, town, laid, self.arrived.clone());
    }
    /// 重ねたデータの地物に、選んだ印を付ける（None＝消す）
    pub fn choose(&mut self, to: Option<overlay::Key>) {
        if let Some((from, to, touched)) = self.overlays.choose(to) {
            self.tiles.spare(from, to, touched);
        }
    }
    /// 指の動き（画面の目盛り px）。camera の gesture と同じ
    pub fn gesture(&mut self, from: (f64, f64), to: (f64, f64), scale: f64, turn: f64) {
        let one = scale == 1.0 && turn == 0.0;
        if self.here.following() != here::Follow::Off {
            let v = self.camera.view;
            if !one {
                // 追いかけたまま、真ん中を動かさずに寄り引きと回転だけをする
                return self.camera.set(View { zoom: v.zoom + scale.max(1e-3).log2(), bearing: v.bearing - turn, ..v });
            }
            if self.here.resist((to.0 - from.0).hypot(to.1 - from.1)) {
                return;
            }
        }
        self.staying = false;
        if one {
            self.glide.track(std::time::Instant::now(), to.0 - from.0, to.1 - from.1);
        } else {
            self.glide.stop();
        }
        self.camera.gesture(from.0, from.1, to.0, to.1, scale, turn);
    }
    pub fn tilt(&mut self, degrees: f64) {
        self.staying = false;
        self.glide.stop();
        self.camera.tilt(degrees);
    }
    /// 指が触れている。離すと、動かしていた向きへ少し滑る
    pub fn hold(&mut self, on: bool) {
        match on {
            true => {
                self.glide.stop();
                self.fly = None;
                self.here.touch();
            }
            false => self.glide.release(std::time::Instant::now()),
        }
        self.held = on;
    }
    /// 1 コマを描く。続けてもう 1 コマ要るなら true（届いた物が残っている時）
    pub fn frame(&mut self, to: &wgpu::TextureView, size: (u32, u32)) -> bool {
        let mut clock = std::time::Instant::now();
        let mut lap = || std::mem::replace(&mut clock, std::time::Instant::now()).elapsed().as_secs_f64() * 1e3;
        let until = std::time::Instant::now() + tiles::LAND;
        let more = self.tiles.land(&mut self.gpu, until) | self.towns.as_mut().is_some_and(|t| t.land(until)) | self.labels.as_mut().is_some_and(|l| l.land(&mut self.gpu, until));
        let landed = lap();
        let held = (self.tiles.stats.bytes, self.towns.as_ref().map_or(0, |t| t.stats.bytes));
        if std::mem::replace(&mut self.held_bytes, held) != held && let Some(l) = &mut self.labels {
            l.stir();
        }
        (self.camera.w, self.camera.h) = (size.0 as f64 / self.dpr, size.1 as f64 / self.dpr);
        if let Some((dx, dy)) = self.glide.step(std::time::Instant::now()) {
            self.camera.slide(dx, dy);
        }
        if let Some((t, f)) = &self.fly {
            let k = t.elapsed().as_secs_f64() / f.secs;
            self.camera.set(f.at(k));
            self.fly.take_if(|_| k >= 1.0);
        }
        let step = self.here.step(std::time::Instant::now(), &mut self.camera);
        if step.led {
            self.staying = true;
            self.glide.stop();
        }
        if !self.held {
            let t = &self.tiles;
            if self.staying {
                self.camera.height = t.height_at(self.camera.view.lon, self.camera.view.lat);
            } else {
                self.camera.settle(|lon, lat| t.height_at(lon, lat));
            }
        }
        let eye = self.camera.eye();
        let now = std::time::Instant::now();
        let since = match self.last {
            Some((pos, fwd, t)) if math::len(math::sub(pos, eye.pos)) < 1e-6 * eye.dist && math::len(math::sub(fwd, eye.fwd)) < 1e-6 => t,
            Some(_) => now,
            None => now.checked_sub(REST).unwrap_or(now),
        };
        self.last = Some((eye.pos, eye.fwd, since));
        let moving = now - since < REST;
        // 現在地を追うだけの間は、わざとコマを間引いている＝遅れと見て、軽く描いたりしない
        let calm = step.led && !step.moving && !self.held && self.fly.is_none() && !self.glide.running();
        let late = self.pace.tick(now, moving && !calm);
        self.next = step.next;
        self.gpu.light = self.ease && moving && !calm && (self.hot || late || self.gpu.light && !self.pace.calm());
        let more = more || step.moving || self.fly.is_some() || self.glide.running() || self.gpu.light; // 止まったら、きれいな絵で描き直す
        let (lon, lat, h) = math::to_lon_lat(eye.pos);
        let clearance = (h - self.tiles.height_at(lon, lat)).max(1.0);
        let picked = self.tiles.pick(&eye, self.camera.view.zoom, clearance);
        let View { zoom, pitch, .. } = self.camera.view;
        let [near, far] = ground::SATELLITE;
        self.gpu.satellite = if self.satellite && self.data.has_satellite() { 1.0 - math::smoothstep(near, far, zoom) } else { 0.0 };
        let clock = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |t| t.as_secs_f64());
        let light = self.sunlight.map(|w| {
            let dir = sun::toward(match w {
                When::Now => (clock / MINUTE).floor() * MINUTE,
                When::At(t) => t,
            });
            let up = math::frame_at(lon, lat).u;
            sun::Light { dir, shade: sun::strength(dir, up), windows: sun::windows(dir, up), lamps: 1.0 - math::smoothstep(style::style().night.lamps[0], style::style().night.lamps[1], zoom), tones: (zoom >= sun::Tones::FROM).then(|| sun::Tones::new(math::dot(dir, up))) }
        });
        let shining = self.gpu.shine(light, &self.arrived);
        if let Some(l) = &mut self.labels {
            l.sun = light.filter(|_| shining).map(|l| l.dir);
        }
        let mut rule = Rule::new(&eye, zoom, pitch, self.small);
        let tiles = &mut self.tiles;
        let (lots, growing) = self.towns.as_mut().map_or_else(Default::default, |t| t.pick(&eye, zoom, &mut rule, |id| tiles.sphere(id)));
        let ids: Vec<math::Id> = picked.items.iter().map(|i| i.0).collect();
        let chosen = lap();
        let (view, t, towns) = (self.camera.view, &self.tiles, &self.towns);
        let top = |lon, lat, d| towns.as_ref().map_or(0.0, |t| t.top_at(lon, lat, d, &rule));
        let (mut stamps, fading) = self.labels.as_mut().map_or_else(Default::default, |l| l.place(&mut self.gpu, &eye, view, &ids, |lon, lat| t.height_at(lon, lat), top));
        if self.held_bytes.0 != self.heard {
            self.heard = self.held_bytes.0;
            self.here.track.stir();
        }
        let reading = self.here.track.settle(|lon, lat| t.height_at(lon, lat));
        let mut marks = self.chosen.draw(&eye);
        let (mut walked, mut dots) = self.here.draw(now, &eye, self.dpr, |lon, lat| t.height_at(lon, lat));
        marks.append(&mut walked);
        stamps.append(&mut dots);
        let named = lap();
        let reach = (meters_per_pixel(0.0) * eye.focal).log2();
        let spheres: Vec<_> = picked.items.iter().map(|&(id, _)| self.tiles.sphere(id)).collect();
        let items: Vec<Item> = picked
            .items
            .iter()
            .zip(spheres)
            .map(|(&(id, rank), (c, r))| {
                let d = math::len(math::sub(c, eye.pos));
                let zooms = (reach - (d + r).log2(), if d > r { reach - (d - r).log2() } else { f64::INFINITY });
                let aim = reach - eye.dist.log2();
                let zooms = (self.gpu.road_zoom(zooms.0, aim), self.gpu.road_zoom(zooms.1, aim));
                Item { mesh: self.tiles.mesh(id), center: id.center(), r, rank, zooms, lined: self.gpu.lines_at((d - r) / eye.dist) }
            })
            .collect();
        // 影の絵：範囲か中身が変わった 1 枚だけ描き直す
        let mut casts: Vec<gpu::Cast> = vec![];
        let mut later: Option<std::time::Duration> = None;
        if let Some(reach) = self.gpu.aim(&eye, !lots.is_empty())
            && let Some(towns) = &self.towns
        {
            for k in 0..2 {
                let Some(patch) = reach.patch(k) else { continue };
                let (list, sign) = towns.cast(&reach, &patch, &eye, &rule, (2.0 * Gpu::grain(&reach, k)) as f32);
                match self.gpu.stale(k, sign) {
                    Ok(true) => casts.push((k, list.into_iter().map(|l| (towns.mesh(l.id), l)).map(|(m, l)| (l, m)).collect())),
                    Ok(false) => {}
                    Err(wait) => later = Some(later.map_or(wait, |l| l.min(wait))),
                }
            }
        }
        if shining && self.sunlight == Some(When::Now) {
            let wait = std::time::Duration::from_secs_f64(MINUTE - clock % MINUTE + 0.05);
            later = Some(later.map_or(wait, |l| l.min(wait)));
        }
        if let Some(l) = later {
            self.next = Some(self.next.map_or(l, |n| n.min(l)));
        }
        let lots = lots.into_iter().map(|l| (self.towns.as_ref().unwrap().mesh(l.id), l)).map(|(m, l)| (l, m)).collect();
        self.gpu.draw(to, size, &eye, &items, &(rule, lots), &casts, &marks, &stamps, clearance, last_zoom(style::style().green_order - 1, self.dpr));
        self.spent = [landed, chosen, named, lap()];
        // 現在地を追うだけの間は、建物の立ち上がりなども 30 fps で足りる（電池のため）
        if calm && !more && (growing || fading) {
            self.next = Some(self.next.map_or(here::TURN, |n| n.min(here::TURN)));
            return reading;
        }
        more || growing || fading || reading
    }
    /// 建物の様子
    pub fn town_stats(&self) -> buildings::Stats {
        self.towns.as_ref().map(|t| buildings::Stats { small: t.same(Rule::new(&self.camera.eye(), self.camera.view.zoom, self.camera.view.pitch, self.small)).raise * self.small as f32, ..t.stats.clone() }).unwrap_or_default()
    }
    pub fn label_stats(&self) -> labels::Stats {
        self.labels.as_ref().map(|l| l.stats.clone()).unwrap_or_default()
    }
    /// 地名が全部そろったか
    pub fn named(&self) -> bool {
        self.labels.as_ref().is_none_or(|l| l.ready())
    }
    /// 端末に控えた分（バイト）
    pub fn kept(&self) -> u64 {
        self.keep.as_ref().map_or(0, |k| k.size())
    }
    pub fn stats(&self) -> &Stats {
        &self.tiles.stats
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};
    /// 1 度の引っ掛かりでは軽くせず、遅れが続いた時だけ軽くする
    #[test]
    fn only_repeated_delays_count() {
        let (mut p, mut t) = (Pace::default(), Instant::now());
        let mut step = |p: &mut Pace, ms: u64, moving| {
            t += Duration::from_millis(ms);
            p.tick(t, moving)
        };
        assert!((0..100).all(|i| !step(&mut p, if i % 20 == 0 { 66 } else { 17 }, true)));
        assert!((0..8).any(|i| step(&mut p, if i % 2 == 0 { 33 } else { 17 }, true)));
        assert!(!p.calm());
        assert!((0..180).any(|_| !step(&mut p, 17, true) && p.calm()));
        assert!(!step(&mut p, 17, false));
        assert!(!step(&mut p, 33, true));
    }
}
