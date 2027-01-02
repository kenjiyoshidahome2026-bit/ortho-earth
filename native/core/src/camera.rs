//! カメラ：地面の 1 点を、ある距離・方位・傾きから見る（v3/src/camera.ts から）。zoom は Web 版と同じ目盛り。
use crate::math::*;
use std::f64::consts::PI;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct View {
    pub lon: f64,
    pub lat: f64,
    pub zoom: f64,
    /// 度・真上が 0
    pub pitch: f64,
    /// 度・北が 0・時計回り
    pub bearing: f64,
}
pub const FOV: f64 = 50.0 * PI / 180.0;
pub const MIN_ZOOM: f64 = 0.0;
pub const MAX_ZOOM: f64 = 20.0;
pub const MAX_PITCH: f64 = 75.0;
pub fn meters_per_pixel(zoom: f64) -> f64 {
    2.0 * PI * A / 256.0 / zoom.exp2()
}
/// 1 コマぶんの目の位置と向き
#[derive(Clone, Copy)]
pub struct Eye {
    pub pos: V3,
    pub right: V3,
    pub up: V3,
    pub fwd: V3,
    pub dist: f64,
    /// 焦点距離（画面の目盛り px）
    pub focal: f64,
    pub w: f64,
    pub h: f64,
    /// 楕円体からの目の高さ
    pub alt: f64,
}
impl Eye {
    /// 画面の点（目盛り px）と、目からの奥行き。目より後ろなら None
    pub fn screen(&self, p: V3) -> Option<(f64, f64, f64)> {
        let v = sub(p, self.pos);
        let z = dot(v, self.fwd);
        (z > 1.0).then(|| (self.w / 2.0 + self.focal * dot(v, self.right) / z, self.h / 2.0 - self.focal * dot(v, self.up) / z, z))
    }
}
pub struct Camera {
    pub view: View,
    pub w: f64,
    pub h: f64,
    /// 注視点の高さ（m）。動かしている間は据え置き
    pub height: f64,
}
impl Camera {
    pub fn new(view: View) -> Camera {
        Camera { view: fix(view), w: 1.0, h: 1.0, height: 0.0 }
    }
    pub fn set(&mut self, v: View) {
        self.view = fix(v);
    }
    pub fn eye(&self) -> Eye {
        let v = self.view;
        let f = frame_at(v.lon, v.lat);
        let focal = self.h / 2.0 / (FOV / 2.0).tan();
        let dist = meters_per_pixel(v.zoom) * focal;
        let (bs, bc) = v.bearing.to_radians().sin_cos();
        let (ps, pc) = v.pitch.to_radians().sin_cos();
        let ahead = along(mul(f.e, bs), f.n, bc);
        let back = along(mul(f.u, pc), ahead, -ps);
        let pos = along(ecef(v.lon, v.lat, self.height), back, dist);
        let fwd = mul(back, -1.0);
        let right = cross(ahead, f.u);
        Eye { pos, right, up: cross(right, fwd), fwd, dist, focal, w: self.w, h: self.h, alt: to_lon_lat(pos).2 }
    }
    /// 目を動かさずに、注視点を視線の先の点 p へ移す
    fn aim_at(&mut self, p: V3) {
        let eye = self.eye();
        let (lon, lat, h) = to_lon_lat(p);
        let f = frame_at(lon, lat);
        let back = sub(eye.pos, p);
        let dist = len(back);
        let flat = along(eye.up, eye.fwd, 1.0);
        self.height = h;
        self.view = fix(View {
            lon,
            lat,
            zoom: (meters_per_pixel(0.0) * eye.focal / dist).log2(),
            pitch: dot(mul(back, 1.0 / dist), f.u).clamp(-1.0, 1.0).acos().to_degrees(),
            bearing: dot(flat, f.e).atan2(dot(flat, f.n)).to_degrees(),
        });
    }
    /// 見ている先の地面の高さに、注視点を合わせる。ground＝経緯度 → 高さ
    pub fn settle(&mut self, ground: impl Fn(f64, f64) -> f64) {
        let eye = self.eye();
        let mut h = self.height;
        for _ in 0..4 {
            let Some(t) = ray_ellipsoid(eye.pos, eye.fwd, h) else { return };
            let p = to_lon_lat(along(eye.pos, eye.fwd, t));
            h = ground(p.0, p.1);
        }
        if (h - self.height).abs() > 0.5
            && let Some(t) = ray_ellipsoid(eye.pos, eye.fwd, h)
        {
            self.aim_at(along(eye.pos, eye.fwd, t));
        }
    }
    /// 画面の点の下の地面
    pub fn hit(&self, x: f64, y: f64) -> Option<V3> {
        let eye = self.eye();
        let d = along(along(eye.fwd, eye.right, (x - eye.w / 2.0) / eye.focal), eye.up, (eye.h / 2.0 - y) / eye.focal);
        let d = unit(d);
        ray_ellipsoid(eye.pos, d, self.height).map(|t| along(eye.pos, d, t))
    }
    /// 地面の点 from が to の所へ来るように地球を回す。極の近くでは、方位も一緒に回す
    fn drag_ground(&mut self, from: V3, to: V3) {
        let (f, t) = (unit(from), unit(to));
        let axis = cross(t, f);
        let (s, c) = (len(axis), dot(t, f));
        if s < 1e-15 {
            return;
        }
        let k = unit(axis);
        let turn = |v: V3| along(along(mul(v, c), cross(k, v), s), k, dot(k, v) * (1.0 - c));
        let v = self.view;
        let (lon, lat, _) = to_lon_lat(turn(ecef(v.lon, v.lat, self.height)));
        let mut bearing = v.bearing;
        if lat.abs() > 75.0 {
            let fr = frame_at(v.lon, v.lat);
            let (bs, bc) = v.bearing.to_radians().sin_cos();
            let ahead = turn(along(mul(fr.e, bs), fr.n, bc));
            let g = frame_at(lon, lat);
            bearing = dot(ahead, g.e).atan2(dot(ahead, g.n)).to_degrees();
        }
        self.view = fix(View { lon, lat, bearing, ..v });
    }
    /// 指の動き：(x0, y0) に在った地面が (x1, y1) へ来る。scale＝指の間の広がり・turn＝指のひねり（度・時計回り）
    pub fn gesture(&mut self, x0: f64, y0: f64, x1: f64, y1: f64, scale: f64, turn: f64) {
        let held = self.hit(x0, y0);
        let v = self.view;
        self.set(View { zoom: v.zoom + scale.max(1e-3).log2(), bearing: v.bearing - turn, ..v });
        match (held, self.hit(x1, y1)) {
            (Some(a), Some(b)) => self.drag_ground(a, b),
            // 地球の外をなぞる：注視点のまわりを、画面の動いた分だけ回す
            _ => {
                let k = meters_per_pixel(self.view.zoom) / A;
                let (s, c) = self.view.bearing.to_radians().sin_cos();
                let (dx, dy) = ((x1 - x0) * k, (y1 - y0) * k);
                let v = self.view;
                let (east, north) = (-dx * c + dy * s, dx * s + dy * c);
                self.set(View {
                    lon: v.lon + (east / v.lat.to_radians().cos().max(0.1)).to_degrees(),
                    lat: v.lat + north.to_degrees(),
                    ..v
                });
            }
        }
    }
    /// 画面の真ん中をつまんで (dx, dy) だけ動かす（手を離した後の滑り）
    pub fn slide(&mut self, dx: f64, dy: f64) {
        let (x, y) = (self.w / 2.0, self.h / 2.0);
        // 地平線の近くでは、少しの動きが何百 km にもなる＝1 回の動きを抑える
        if let (Some(a), Some(b)) = (self.hit(x, y), self.hit(x + dx, y + dy))
            && len(sub(a, b)) > self.eye().dist * 0.5
        {
            return;
        }
        self.gesture(x, y, x + dx, y + dy, 1.0, 0.0);
    }
    pub fn tilt(&mut self, degrees: f64) {
        let v = self.view;
        self.set(View { pitch: v.pitch + degrees, ..v });
    }
}
fn fix(v: View) -> View {
    View {
        lon: wrap_lon(v.lon),
        lat: v.lat.clamp(-90.0, 90.0),
        zoom: v.zoom.clamp(MIN_ZOOM, MAX_ZOOM),
        pitch: v.pitch.clamp(0.0, MAX_PITCH),
        bearing: wrap_lon(v.bearing),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn cam(zoom: f64, pitch: f64) -> Camera {
        let mut c = Camera::new(View { lon: 139.767, lat: 35.681, zoom, pitch, bearing: 30.0 });
        (c.w, c.h) = (800.0, 1280.0);
        c
    }
    #[test]
    fn dragging_keeps_the_ground_under_the_finger() {
        for (z, p) in [(3.0, 0.0), (11.0, 45.0), (16.0, 60.0)] {
            let mut c = cam(z, p);
            let a = c.hit(300.0, 700.0).unwrap();
            c.gesture(300.0, 700.0, 340.0, 760.0, 1.1, 0.0);
            let b = c.hit(340.0, 760.0).unwrap();
            assert!(len(sub(a, b)) < 12.0 * meters_per_pixel(z), "zoom {z}: {} m", len(sub(a, b)));
        }
    }
    #[test]
    fn settling_does_not_move_the_eye() {
        let mut c = cam(13.0, 50.0);
        let before = c.eye();
        c.settle(|_, _| 800.0);
        let after = c.eye();
        assert!((c.height - 800.0).abs() < 0.05);
        assert!(len(sub(before.pos, after.pos)) < 0.01 && len(sub(before.fwd, after.fwd)) < 1e-6);
    }
}
