//! 現在地：印・誤差の円・向き・地図の追いかけと、歩いた跡。位置は端末から受け取るだけで、どこへも送らない。
use crate::camera::{Camera, Eye, View};
use crate::gpu::{Corner2, Stamp};
use crate::math::*;
use crate::tiles::Cull;
use std::fmt::Write as _;
use std::io::Write as _;
use std::time::{Duration, Instant};

/// 端末から届いた位置
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Fix {
    pub lon: f64,
    pub lat: f64,
    /// 誤差の半径（m）
    pub accuracy: f64,
    /// 測った時刻（1970 年からの秒）
    pub time: f64,
}
/// 地図の追いかけ方
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Follow {
    #[default]
    Off,
    /// 現在地を真ん中に置く
    Place,
    /// さらに、向いている方を上にする
    Heading,
}
const BLUE: [u8; 3] = [26, 115, 232];
const TRAIL: [u8; 3] = [232, 78, 46];
/// 位置は約 1 秒ごとに届く＝その間を同じ速さで動かす
const GAP: f64 = 1.0;
/// 動いたと見分けの付く、一番小さい動き（目盛り px）
const SEEN: f64 = 0.25;
/// 向きが変わる間と、速く動く間のコマの間（30 fps）
pub const TURN: Duration = Duration::from_millis(32);
/// これ（m）より離れたら、間を動かさずに移る
const JUMP: f64 = 300.0;
/// 追いかけを切る、1 本指の動き（目盛り px）。触れただけでは切らない
const PULL: f64 = 12.0;
/// 追いかけ始めた時に、引き過ぎた地図をここまで寄せる
const NEAR: f64 = 16.0;

#[derive(Default)]
pub struct Here {
    fix: Option<Fix>,
    /// 動かし始めた所と時
    from: Option<((f64, f64), Instant)>,
    /// 向き（度・北が 0・時計回り）：届いた値と、見せている値
    heading: Option<(f64, f64)>,
    follow: Follow,
    pulled: f64,
    /// 追いかけ始めの寄せ：始めた時と、その時の眺め
    lead: Option<(Instant, View)>,
    last: Option<Instant>,
    pub track: Track,
}
/// 経緯度のずれ（m）
fn meters(a: (f64, f64), b: (f64, f64)) -> f64 {
    let k = A.to_radians();
    (wrap_lon(b.0 - a.0) * k * a.1.to_radians().cos()).hypot((b.1 - a.1) * k)
}
/// 角の差（−180〜180）
fn turn(from: f64, to: f64) -> f64 {
    (to - from + 540.0).rem_euclid(360.0) - 180.0
}
fn between(a: (f64, f64), b: (f64, f64), t: f64) -> (f64, f64) {
    (wrap_lon(a.0 + wrap_lon(b.0 - a.0) * t), a.1 + (b.1 - a.1) * t)
}
impl Here {
    /// 位置が届いた。None＝分からなくなった
    pub fn put(&mut self, fix: Option<Fix>, now: Instant) {
        let fix = fix.filter(|f| f.lon.is_finite() && f.lat.is_finite() && f.lat.abs() <= 90.0);
        let was = self.at(now);
        if let Some(f) = fix {
            self.from = was.filter(|&w| meters(w, (f.lon, f.lat)) < JUMP).map(|w| (w, now));
            self.track.put(&f);
        }
        self.fix = fix;
    }
    /// 向きが届いた（度・北が 0・時計回り）
    pub fn head(&mut self, to: Option<f64>) {
        self.heading = to.filter(|t| t.is_finite()).map(|t| (t, self.heading.map_or(t, |h| h.1)));
    }
    /// 見せている所
    pub fn at(&self, now: Instant) -> Option<(f64, f64)> {
        let f = self.fix?;
        let to = (f.lon, f.lat);
        Some(self.from.map_or(to, |(from, t)| between(from, to, ((now - t).as_secs_f64() / GAP).min(1.0))))
    }
    pub fn following(&self) -> Follow {
        self.follow
    }
    pub fn follow(&mut self, how: Follow, view: View, now: Instant) {
        if self.follow == Follow::Off && how != Follow::Off {
            self.lead = Some((now, view));
        }
        self.follow = how;
        self.pulled = 0.0;
    }
    /// 指が触れた
    pub fn touch(&mut self) {
        self.pulled = 0.0;
    }
    /// 1 本指で px だけ動いた。追いかけを続けるなら true（地図は動かさない）
    pub fn resist(&mut self, px: f64) -> bool {
        if self.follow == Follow::Off || self.fix.is_none() {
            self.follow = Follow::Off;
            return false;
        }
        self.pulled += px;
        if self.pulled > PULL {
            self.follow = Follow::Off;
        }
        self.follow != Follow::Off
    }
    /// 1 コマ進める。追いかけていれば眺めを変える。次に描く時は moving か next、眺めを決めたなら led
    pub fn step(&mut self, now: Instant, camera: &mut Camera) -> Step {
        let dt = self.last.replace(now).map_or(0.0, |t| (now - t).as_secs_f64()).min(0.1);
        let mut s = Step::default();
        if let Some((to, shown)) = &mut self.heading {
            let d = turn(*shown, *to);
            // 細かい揺れでは動かさない
            if d.abs() > 0.5 {
                *shown = (*shown + d * (1.0 - (-dt * 8.0).exp())).rem_euclid(360.0);
                s.next = Some(TURN);
            }
        }
        // 画面で見分けの付く分だけ動くまで、描き直さない（電池のため）。歩く速さなら 1 秒に数コマで足りる
        if let Some(((from, t), f)) = self.from.zip(self.fix) {
            let (past, far) = ((now - t).as_secs_f64(), meters(from, (f.lon, f.lat)) / crate::camera::meters_per_pixel(camera.view.zoom));
            if past < GAP && far > SEEN {
                let wait = (GAP * SEEN / far).min(GAP - past);
                let wait = Duration::from_secs_f64(wait).max(TURN);
                s.next = Some(s.next.map_or(wait, |n| n.min(wait)));
            }
        }
        let (Some(at), true) = (self.at(now), self.follow != Follow::Off) else { return s };
        let (w, h) = (camera.w, camera.h);
        let v = camera.view;
        let mut to = View { lon: at.0, lat: at.1, bearing: self.heading.filter(|_| self.follow == Follow::Heading).map_or(v.bearing, |h| h.1), ..v };
        if let Some((t, start)) = self.lead {
            let k = smoothstep(0.0, 1.0, (now - t).as_secs_f64() / 0.6);
            let far = meters((start.lon, start.lat), at) > 3.0 * w.max(h) * crate::camera::meters_per_pixel(start.zoom);
            let zoom = start.zoom.max(NEAR);
            if far || k >= 1.0 {
                self.lead = None;
                to.zoom = zoom;
            } else {
                (to.lon, to.lat) = between((start.lon, start.lat), at, k);
                to.zoom = start.zoom + (zoom - start.zoom) * k;
                to.bearing = start.bearing + turn(start.bearing, to.bearing) * k;
            }
            s.moving = true;
        }
        camera.set(to);
        s.led = true;
        s
    }
    /// 描く物：地面に敷く面と線・地名の上に貼る点。ground＝経緯度 → 地面の高さ
    pub fn draw(&self, now: Instant, eye: &Eye, dpr: f64, ground: impl Fn(f64, f64) -> f64) -> (Vec<Corner2>, Vec<Stamp>) {
        let mut p = Pen::new(eye);
        let at = self.at(now);
        self.track.draw(&mut p, at);
        let mut out = std::mem::take(&mut p.under);
        out.append(&mut p.over);
        let mut dots = vec![];
        if let (Some(fix), Some((lon, lat))) = (self.fix, at) {
            let pos = ecef(lon, lat, ground(lon, lat));
            if let Some(c) = p.see(pos) {
                let f = frame_at(lon, lat);
                let scale = c[2] / eye.focal; // この場所の 1 目盛りの m
                let way = |deg: f64, r: f64| {
                    let (s, c) = deg.to_radians().sin_cos();
                    along(along(pos, f.e, s * r), f.n, c * r)
                };
                // 誤差の円は、印より大きく見える時だけ
                let r = fix.accuracy;
                if r > 14.0 * scale && r < 20000.0 {
                    let rim: Vec<V3> = (0..=48)
                        .map(|i| {
                            let (lon, lat, _) = to_lon_lat(way(i as f64 * 7.5, r));
                            ecef(lon, lat, ground(lon, lat))
                        })
                        .collect();
                    p.fan(pos, &rim, [(BLUE, 34), (BLUE, 34)]);
                    for s in rim.windows(2) {
                        p.line(s[0], s[1], 0.6, BLUE, 130);
                    }
                }
                if let Some((_, h)) = self.heading {
                    let rim: Vec<V3> = (0..=8).map(|i| way(h - 32.0 + i as f64 * 8.0, 42.0 * scale)).collect();
                    p.fan(pos, &rim, [(BLUE, 190), (BLUE, 0)]);
                }
                out.append(&mut p.under);
                let (x, y) = ((eye.w / 2.0 + eye.focal * c[0] / c[2]) * dpr, (eye.h / 2.0 - eye.focal * c[1] / c[2]) * dpr);
                dots.push(Stamp::disc(x, y, 10.5 * dpr, [60, 64, 67], 0.25));
                dots.push(Stamp::disc(x, y, 9.5 * dpr, [255; 3], 1.0));
                dots.push(Stamp::disc(x, y, 6.5 * dpr, BLUE, 1.0));
            }
        }
        (out, dots)
    }
}
#[derive(Default, Clone, Copy, Debug, PartialEq)]
pub struct Step {
    /// 次のコマも続けて描く（寄せている間）
    pub moving: bool,
    /// この時間の後に、もう 1 コマ描けば足りる
    pub next: Option<Duration>,
    pub led: bool,
}
/// 目から見た座標（右・上・奥）で、面と線を作る
pub(crate) struct Pen<'a> {
    eye: &'a Eye,
    cull: Cull,
    pub under: Vec<Corner2>,
    pub over: Vec<Corner2>,
}
impl<'a> Pen<'a> {
    pub fn new(eye: &'a Eye) -> Pen<'a> {
        Pen { eye, cull: Cull::new(eye), under: vec![], over: vec![] }
    }
    fn look(&self, p: V3) -> V3 {
        let v = sub(p, self.eye.pos);
        [dot(v, self.eye.right), dot(v, self.eye.up), dot(v, self.eye.fwd)]
    }
    /// 目の前に在り、地平線の向こうではない
    fn see(&self, p: V3) -> Option<V3> {
        let c = self.look(p);
        (c[2] > 1.0 && !self.cull.beyond(p)).then_some(c)
    }
    fn corner(&self, x: f64, y: f64, z: f64, local: [f64; 4], c: [u8; 3], a: u8) -> Corner2 {
        let e = self.eye;
        Corner2 { at: [(2.0 * x / e.w * z) as f32, (2.0 * y / e.h * z) as f32, z as f32], local: local.map(|v| v as f32), color: [c[0], c[1], c[2], a] }
    }
    pub fn fan(&mut self, mid: V3, rim: &[V3], [inner, outer]: [([u8; 3], u8); 2]) {
        let f = self.eye.focal;
        let Some(m) = self.see(mid) else { return };
        let rim: Vec<_> = rim.iter().map(|&p| self.see(p)).collect();
        for s in rim.windows(2) {
            let [Some(a), Some(b)] = s else { continue };
            for (p, (c, k)) in [(&m, inner), (a, outer), (b, outer)] {
                let v = self.corner(p[0] / p[2] * f, p[1] / p[2] * f, p[2], [0.0; 4], c, k);
                self.under.push(v);
            }
        }
    }
    /// 両端の丸い線。half＝太さの半分（目盛り px）
    pub fn line(&mut self, a: V3, b: V3, half: f64, c: [u8; 3], alpha: u8) {
        if let Some(q) = self.span(self.look(a), self.look(b), half) {
            self.quad(q, half, c, alpha, false);
        }
    }
    /// 画面に掛かる分を、画面の座標で：始めと終わりの (x, y, 奥行き)
    fn span(&self, mut a: V3, mut b: V3, half: f64) -> Option<(V3, V3)> {
        // 目より後ろの分を切る
        const FRONT: f64 = 1.0;
        if a[2] < FRONT && b[2] < FRONT {
            return None;
        }
        let cut = |p: V3, q: V3| along(p, sub(q, p), (FRONT - p[2]) / (q[2] - p[2]));
        if a[2] < FRONT {
            a = cut(a, b);
        } else if b[2] < FRONT {
            b = cut(b, a);
        }
        let f = self.eye.focal;
        let (p, q) = ([a[0] / a[2] * f, a[1] / a[2] * f, a[2]], [b[0] / b[2] * f, b[1] / b[2] * f, b[2]]);
        let out = |i: usize, edge: f64| (p[i] > edge && q[i] > edge) || (p[i] < -edge && q[i] < -edge);
        (!out(0, self.eye.w / 2.0 + half) && !out(1, self.eye.h / 2.0 + half)).then_some((p, q))
    }
    fn quad(&mut self, (p, q): (V3, V3), half: f64, c: [u8; 3], alpha: u8, over: bool) {
        let (dx, dy) = (q[0] - p[0], q[1] - p[1]);
        let n = dx.hypot(dy);
        let (ux, uy) = if n > 1e-6 { (dx / n, dy / n) } else { (1.0, 0.0) };
        let pad = half + 1.0;
        let v = [(p, -pad, -pad), (p, -pad, pad), (q, n + pad, -pad), (q, n + pad, pad)].map(|(e, a, s)| {
            let t = if a < 0.0 { a } else { pad };
            self.corner(e[0] + ux * t - uy * s, e[1] + uy * t + ux * s, e[2], [a, s, n, half], c, alpha)
        });
        let to = if over { &mut self.over } else { &mut self.under };
        to.extend([v[0], v[1], v[2], v[2], v[1], v[3]]);
    }
}

/// 歩いた跡。1 点ずつファイルへ書き足す＝途中で落ちても残る
#[derive(Default)]
pub struct Track {
    points: Vec<Point>,
    /// 記録している
    on: bool,
    /// 次の点から、新しい線にする
    fresh: bool,
    file: Option<std::path::PathBuf>,
    /// 高さを読み直す残り（地形は後から届く）と、次に読む番号
    stale: usize,
    next: usize,
}
#[derive(Clone, Copy)]
struct Point {
    lon: f64,
    lat: f64,
    time: f64,
    /// 線の始まり（前の点とつながない）
    first: bool,
    pos: V3,
}
/// 跡に使わない、誤差の大きい位置（m）
const VAGUE: f64 = 50.0;
/// 画面でこれ（目盛り px）より近い点は、まとめる
const CLOSE: f64 = 1.5;
/// 1 コマに高さを読み直す点の数
const READ: usize = 400;
impl Track {
    /// 前の続きを読み、これからもここへ書く
    pub fn open(&mut self, path: &str) {
        // iPhone の「アプリの持ち物」のフォルダは、初めは無い
        if let Some(dir) = std::path::Path::new(path).parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let text = std::fs::read_to_string(path).unwrap_or_default();
        // 書きかけで終わった最後の行は捨てる
        self.points = text.split_inclusive('\n').filter(|l| l.ends_with('\n')).filter_map(Point::read).collect();
        self.stale = self.points.len();
        self.file = Some(path.into());
    }
    pub fn record(&mut self, on: bool) {
        self.fresh |= on && !self.on;
        self.on = on;
    }
    pub fn recording(&self) -> bool {
        self.on
    }
    pub fn clear(&mut self) {
        self.points.clear();
        (self.fresh, self.stale, self.next) = (true, 0, 0);
        if let Some(f) = &self.file {
            let _ = std::fs::remove_file(f);
        }
    }
    fn put(&mut self, f: &Fix) {
        if !self.on || f.accuracy > VAGUE {
            return;
        }
        // 立ち止まっている間の揺れを、跡にしない
        let least = (f.accuracy * 0.5).clamp(3.0, 15.0);
        let first = self.fresh || self.points.is_empty();
        if !first && self.points.last().is_some_and(|p| meters((p.lon, p.lat), (f.lon, f.lat)) < least) {
            return;
        }
        let p = Point { lon: f.lon, lat: f.lat, time: f.time, first, pos: ecef(f.lon, f.lat, 0.0) };
        self.fresh = false;
        self.points.push(p);
        self.stale = self.points.len();
        self.next = self.points.len() - 1; // 新しい点から読む
        if let Some(path) = &self.file {
            let wrote = std::fs::File::options().create(true).append(true).open(path).and_then(|mut f| f.write_all(p.line().as_bytes()));
            wrote.unwrap_or_else(|e| log::warn!("track: {e}"));
        }
    }
    /// 地形が届いた＝高さを読み直す
    pub fn stir(&mut self) {
        self.stale = self.points.len();
    }
    /// 高さを少しずつ読み直す。残っていれば true
    pub fn settle(&mut self, ground: impl Fn(f64, f64) -> f64) -> bool {
        for _ in 0..READ.min(self.stale) {
            self.next %= self.points.len();
            let p = &mut self.points[self.next];
            p.pos = ecef(p.lon, p.lat, ground(p.lon, p.lat));
            self.next += 1;
            self.stale -= 1;
        }
        self.stale > 0
    }
    fn draw(&self, p: &mut Pen, here: Option<(f64, f64)>) {
        const HALF: f64 = 2.6;
        let mut last: Option<(V3, [f64; 2])> = None;
        let put = |p: &mut Pen, a: V3, b: V3| {
            if let Some(q) = p.span(a, b, HALF + 1.4) {
                p.quad(q, HALF + 1.4, [255; 3], 255, false);
                p.quad(q, HALF, TRAIL, 255, true);
            }
        };
        for (i, pt) in self.points.iter().enumerate() {
            if pt.first {
                last = None;
            }
            if p.cull.beyond(pt.pos) {
                last = None;
                continue;
            }
            let c = p.look(pt.pos);
            let z = c[2].max(1.0);
            let s = [c[0] / z * p.eye.focal, c[1] / z * p.eye.focal];
            let ends = self.points.get(i + 1).is_none_or(|n| n.first);
            match last {
                // 近過ぎる点は飛ばす（線の終わりは残す）
                Some((_, l)) if !ends && c[2] > 1.0 && (s[0] - l[0]).hypot(s[1] - l[1]) < CLOSE => continue,
                Some((l, _)) => put(p, l, c),
                None => {}
            }
            last = Some((c, s));
        }
        // 記録している間は、今の印までつなぐ
        if let (true, false, Some((lon, lat)), Some((l, _)), Some(end)) = (self.on, self.fresh, here, last, self.points.last())
            && meters((end.lon, end.lat), (lon, lat)) < JUMP
        {
            let (_, _, h) = to_lon_lat(end.pos);
            put(p, l, p.look(ecef(lon, lat, h)));
        }
    }
    /// 長さ（m）と点の数
    pub fn size(&self) -> (f64, usize) {
        let far = self.points.windows(2).filter(|w| !w[1].first).map(|w| meters((w[0].lon, w[0].lat), (w[1].lon, w[1].lat))).sum();
        (far, self.points.len())
    }
    /// 他のアプリへ渡す形（GPX 1.1）
    pub fn gpx(&self) -> String {
        let mut s = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<gpx version=\"1.1\" creator=\"Ortho Earth\" xmlns=\"http://www.topografix.com/GPX/1/1\">\n<trk>\n");
        for (i, p) in self.points.iter().enumerate() {
            if p.first || i == 0 {
                s += if i == 0 { "<trkseg>\n" } else { "</trkseg>\n<trkseg>\n" };
            }
            let _ = writeln!(s, "<trkpt lat=\"{:.7}\" lon=\"{:.7}\"><time>{}</time></trkpt>", p.lat, p.lon, iso(p.time));
        }
        s + if self.points.is_empty() { "" } else { "</trkseg>\n" } + "</trk>\n</gpx>\n"
    }
}
impl Point {
    fn line(&self) -> String {
        format!("{:.7} {:.7} {:.3} {}\n", self.lon, self.lat, self.time, self.first as u8)
    }
    fn read(l: &str) -> Option<Point> {
        let n: Vec<f64> = l.split_whitespace().map(|v| v.parse().ok()).collect::<Option<_>>()?;
        let &[lon, lat, time, first] = &n[..] else { return None };
        (n.iter().all(|v| v.is_finite()) && lat.abs() <= 90.0).then(|| Point { lon, lat, time, first: first != 0.0, pos: ecef(lon, lat, 0.0) })
    }
}
/// 1970 年からの秒 → 協定世界時の「2027-01-02T03:04:05Z」
fn iso(t: f64) -> String {
    let t = t.floor() as i64;
    let (day, s) = (t.div_euclid(86400), t.rem_euclid(86400));
    // 3 月始まりの暦で数える（うるう日が年の終わりに来る）
    let z = day + 719468;
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let m = (5 * doy + 2) / 153;
    let (d, month) = (doy - (153 * m + 2) / 5 + 1, if m < 10 { m + 3 } else { m - 9 });
    let y = yoe + era * 400 + (month <= 2) as i64;
    format!("{y:04}-{month:02}-{d:02}T{:02}:{:02}:{:02}Z", s / 3600, s / 60 % 60, s % 60)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    const AT: (f64, f64) = (139.767, 35.681);
    fn fix(north: f64, accuracy: f64, time: f64) -> Fix {
        Fix { lon: AT.0, lat: AT.1 + north / A.to_radians(), accuracy, time }
    }
    fn camera() -> Camera {
        let mut c = Camera::new(View { lon: AT.0, lat: AT.1, zoom: 17.0, pitch: 0.0, bearing: 0.0 });
        (c.w, c.h) = (400.0, 800.0);
        c
    }
    #[test]
    fn the_map_follows_until_it_is_pulled_away() {
        let (mut h, mut c, t) = (Here::default(), camera(), Instant::now());
        let s = |n: u64| t + Duration::from_millis(n);
        h.put(Some(fix(0.0, 5.0, 0.0)), t);
        h.follow(Follow::Place, c.view, t);
        assert!(h.step(s(700), &mut c).led);
        h.put(Some(fix(20.0, 5.0, 1.0)), s(1000));
        // 20 m＝画面で大きく動く：30 fps
        let n = h.step(s(1500), &mut c);
        assert!(!n.moving && n.next == Some(TURN));
        // 届いてから 0.5 秒＝半分の所
        let gone = |c: &Camera| meters(AT, (c.view.lon, c.view.lat));
        assert!((gone(&c) - 10.0).abs() < 0.1);
        assert!(h.step(s(2100), &mut c).next.is_none() && (gone(&c) - 20.0).abs() < 0.1);
        // 歩く速さなら、1 秒に数コマ
        h.put(Some(fix(21.4, 5.0, 2.0)), s(3000));
        let n = h.step(s(3000), &mut c).next.unwrap();
        assert!(n > Duration::from_millis(100) && n < Duration::from_millis(600), "{n:?}");
        // 触れただけでは続き、引っ張ると切れる
        h.touch();
        assert!(h.resist(5.0) && h.resist(5.0) && !h.resist(5.0));
        assert_eq!(h.following(), Follow::Off);
        assert!(!h.step(s(3200), &mut c).led);
    }
    #[test]
    fn the_map_turns_the_short_way() {
        let (mut h, mut c, t) = (Here::default(), camera(), Instant::now());
        c.view.bearing = 350.0;
        h.put(Some(fix(0.0, 5.0, 0.0)), t);
        h.head(Some(350.0));
        h.head(Some(10.0));
        h.follow(Follow::Heading, c.view, t);
        for i in 0..200 {
            h.step(t + Duration::from_millis(i * 16), &mut c);
            assert!(turn(0.0, c.view.bearing).abs() <= 10.01, "{}", c.view.bearing);
        }
        assert!(turn(10.0, c.view.bearing).abs() < 1.0);
    }
    #[test]
    fn a_walk_is_kept_and_read_back() {
        let path = std::env::temp_dir().join(format!("ortho-track-{}", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let at = path.to_str().unwrap();
        let mut t = Track::default();
        t.open(at);
        t.put(&fix(0.0, 5.0, 0.0));
        assert_eq!(t.size().1, 0, "not recording yet");
        t.record(true);
        for (i, n) in [0.0, 1.0, 10.0, 20.0].into_iter().enumerate() {
            t.put(&fix(n, 5.0, 1798859045.0 + i as f64));
        }
        t.put(&fix(500.0, 200.0, 4.0)); // 当てにならない位置
        t.record(false);
        t.record(true);
        t.put(&fix(100.0, 5.0, 1798859100.0)); // 別の線
        let (far, n) = t.size();
        assert!(n == 4 && (far - 20.0).abs() < 0.1);
        // 書きかけの行が在っても、前の分は読める
        std::fs::File::options().append(true).open(&path).unwrap().write_all(b"139.7 35.").unwrap();
        let mut back = Track::default();
        back.open(at);
        assert_eq!(back.gpx(), t.gpx());
        assert!(t.gpx().contains("2027-01-02T03:04:05Z") && t.gpx().matches("<trkseg>").count() == 2);
        back.clear();
        assert!(!path.exists() && back.size().1 == 0);
    }
    #[test]
    fn far_dots_merge_and_the_line_stays_on_screen() {
        let (mut h, c, t) = (Here::default(), camera(), Instant::now());
        h.track.record(true);
        for i in 0..5000 {
            h.put(Some(fix(i as f64 * 4.0, 5.0, i as f64)), t);
        }
        while h.track.settle(|_, _| 40.0) {}
        let near = h.draw(t, &c.eye(), 2.0, |_, _| 40.0);
        let wide = Camera { view: View { zoom: 9.0, ..c.view }, ..c }.eye();
        let far = h.draw(t, &wide, 2.0, |_, _| 40.0);
        assert!(near.0.len() > 100 && near.0.len() < 5000 * 12 && far.0.len() < 200 * 12);
        // 地球の裏からは見えない
        let back = Camera { view: View { lon: AT.0 - 180.0, lat: -AT.1, zoom: 3.0, pitch: 0.0, bearing: 0.0 }, w: 400.0, h: 800.0, height: 0.0 }.eye();
        let none = h.draw(t, &back, 2.0, |_, _| 0.0);
        assert!(none.0.is_empty() && none.1.is_empty());
    }
}
