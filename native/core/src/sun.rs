//! 太陽：今どちらに在るかと、その影の絵をどの範囲に取るか（v3/src/shadow.ts と同じ決まり）。
//! 範囲は地面に固定し、はみ出すまで使い回す＝止まっている間も、少し動かす間も、影の絵は描き直さない。
use crate::camera::Eye;
use crate::math::*;
use crate::style::style;

/// 地球に固定した座標で見た、太陽の向き。t＝1970 年からの秒。1950〜2050 年で 0.01 度まで（天体暦の略算式）
pub fn toward(t: f64) -> V3 {
    let n = t / 86400.0 - 10957.5; // J2000 からの日数
    let g = (357.528 + 0.9856003 * n).to_radians();
    let l = (280.460 + 0.9856474 * n + 1.915 * g.sin() + 0.020 * (2.0 * g).sin()).to_radians();
    let tilt = (23.439 - 4e-7 * n).to_radians();
    let (x, y, z) = (l.cos(), tilt.cos() * l.sin(), tilt.sin() * l.sin());
    let (s, c) = (280.46062 + 360.98564737 * n).rem_euclid(360.0).to_radians().sin_cos();
    [x * c + y * s, y * c - x * s, z]
}
/// 影の濃さの割合：太陽が地平線の近くなら 0
pub fn strength(sun: V3, up: V3) -> f64 {
    let [a, b] = style().shadow.low;
    smoothstep(a.to_radians().sin(), b.to_radians().sin(), dot(sun, up))
}
/// 夜の窓明かりのうち、まだ点いている割合。時刻は時計ではなく、太陽との経度の差から
pub fn windows(sun: V3, up: V3) -> f64 {
    let past = (sun[0] * up[1] - sun[1] * up[0]).atan2(sun[0] * up[0] + sun[1] * up[1]) / std::f64::consts::TAU;
    let hour = 12.0 + 24.0 * past.rem_euclid(1.0);
    let w = &style().windows;
    1.0 - (1.0 - w.least) * smoothstep(w.off[0], w.off[1], hour) * (1.0 - smoothstep(w.on[0], w.on[1], hour))
}
/// 1 コマの太陽光
#[derive(Clone, Copy)]
pub struct Light {
    pub dir: V3,
    /// 影の濃さの割合（0＝影の絵は要らない）
    pub shade: f64,
    pub windows: f64,
    /// 引いた地球の街の灯の濃さ
    pub lamps: f64,
    /// 街へ寄っている時の光の色
    pub tones: Option<Tones>,
}
/// 太陽の高さで決まる光の色：[空気・日陰・日なた]（v3/src/shaders.ts の air・shadeTone・beamTone と同じ式）
#[derive(Clone, Copy, Debug)]
pub struct Tones(pub [[f64; 3]; 3]);
impl Tones {
    /// この zoom から、画面の中の太陽の高さを同じと見る（画面の端でも差は 0.3 度まで）
    pub const FROM: f64 = 11.0;
    /// s＝太陽の高さの sin
    pub fn new(s: f64) -> Tones {
        let t = s.max(-0.25) / (s.max(-0.25).powi(2) + 0.0144).sqrt();
        let day = [0, 1, 2].map(|i| {
            [[-8.5925, -7.7539, -7.3961], [1.6792, 2.1542, 2.4164], [0.0377, -0.3875, -0.5411], [3.8101, 3.5722, 2.9736], [-5.0625, -4.9746, -4.7765]]
                .iter()
                .fold([7.5744, 6.8098, 6.7192][i], |a: f64, k| a * t + k[i])
                .exp()
        });
        let q = s.clamp(0.0, 1.0);
        let thick = 1.0 / (q + 0.50572 * (q.asin().to_degrees() + 6.07995).powf(-1.6364));
        let beam = [0, 1, 2].map(|i| (-[0.0650, 0.1000, 0.2000][i] * thick - [0.0370, 0.0270, 0.0030][i] / (q * q + 0.007802f64).sqrt()).exp());
        Tones([
            [0, 1, 2].map(|i| (1.0 + (0.12 / day[i]).powi(2)).powf(-0.2)),
            [0, 1, 2].map(|i| {
                let k = [0.0058, 0.0066, 0.0078][i] + [0.0232, 0.0370, 0.0750][i] * q / (q + [0.1370, 0.1370, 0.2200][i]);
                (k / (k + q * beam[i])).powf(0.14)
            }),
            [0, 1, 2].map(|i| (beam[i] / (day[i] * [1.8497, 1.8176, 1.6676][i])).powf(0.55)),
        ])
    }
}
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Patch {
    pub c: V3,
    /// 半分の幅と高さ（m）
    pub r: [f64; 2],
}
/// 影の絵の範囲。どれも太陽に向いた面の上で測る（m）
#[derive(Clone, Copy, Debug)]
pub struct Reach {
    x: V3,
    y: V3,
    z: V3,
    up: V3,
    pub near: Patch,
    /// 遠くの 1 枚。真上から見る時は None
    pub far: Option<Patch>,
    o: V3,
    deep: f64,
}
impl Reach {
    /// 今の視点に要る範囲。old で足りる物は、そのまま使う。size＝影の絵の 1 辺（画素）・spare＝余り（倍）
    pub fn new(eye: &Eye, sun: V3, old: Option<Reach>, size: f64, spare: f64) -> Reach {
        let s = &style().shadow;
        let up = frame_at(to_lon_lat(eye.pos).0, to_lon_lat(eye.pos).1).u;
        let target = along(eye.pos, eye.fwd, eye.dist);
        let down = dot(eye.fwd, up);
        let tilt = (1.0 - down * down).max(0.0).sqrt();
        let near = eye.dist * (0.55 * eye.w / eye.focal).max(0.9);
        let reach = if tilt > 0.2 { s.reach * tilt * eye.dist } else { 0.0 };
        let wide = near + reach;
        let ahead = if tilt > 0.2 { unit(along(eye.fwd, up, -down)) } else { up };
        let middle = along(target, ahead, reach);
        let old = old.filter(|o| dot(o.z, sun) > 1.0 - 6e-8);
        let fits = |o: &Reach, p: V3, need: f64, a: &Patch| {
            let d = sub(p, a.c);
            dot(d, o.x).abs() + need <= a.r[0] && dot(d, o.y).abs() + need * a.r[1] / a.r[0] <= a.r[1] && a.r[0] <= need * spare * 4.0 / 3.0
        };
        let kept = old.filter(|o| o.far.is_some() == (reach > 0.0) && o.far.is_none_or(|f| fits(o, middle, wide, &f)));
        if let Some(o) = kept.filter(|o| fits(o, target, near, &o.near)) {
            return o;
        }
        let far = kept.and_then(|o| o.far);
        let axes = old.filter(|o| far.is_some() || dot(o.up, up) > 1.0 - 1e-7);
        let (x, y, z) = axes.map_or_else(
            || {
                // 面の右は水平に取る：太陽が低いほど地面は上下に縮んで見える＝その分だけ範囲を薄くして、細かさを稼ぐ
                let x = unit(if dot(sun, up).abs() > 0.9999 { cross([0.0, 0.0, 1.0], sun) } else { cross(up, sun) });
                (x, cross(sun, x), sun)
            },
            |o| (o.x, o.y, o.z),
        );
        let high = dot(sun, up).max(0.05);
        let thin = (high + s.relief).min(1.0);
        // 中心は絵の 1 画素の倍数に置く＝取り直しても影の縁が揺れない
        let patch = |p: V3, need: f64| {
            let r = [need * spare, need * spare * thin];
            let snap = |v: f64, half: f64| {
                let step = 2.0 * half / size;
                (v / step).round() * step - v
            };
            Patch { c: along(along(p, x, snap(dot(p, x), r[0])), y, snap(dot(p, y), r[1])), r }
        };
        if let Some(o) = kept {
            return Reach { near: patch(target, near), ..o };
        }
        let far = (reach > 0.0).then(|| patch(middle, wide));
        let deep = if reach > 0.0 { wide * 2.0 } else { near } * spare * (1.0 + s.relief / high) + 1000.0;
        Reach { x, y, z, up, near: patch(target, near), far, o: target, deep }
    }
    pub fn patch(&self, k: usize) -> Option<Patch> {
        if k == 0 { Some(self.near) } else { self.far }
    }
    /// シェーダーの sunX・sunY・sunZ・sunFar（目からの差 → 影の絵）
    pub fn rows(&self, eye: V3) -> Vec<f64> {
        let row = |a: V3, c: V3, k: f64, plus: f64| [a[0] * k, a[1] * k, a[2] * k, dot(sub(eye, c), a) * k + plus];
        let n = &self.near;
        let mut v = vec![];
        v.extend(row(self.x, n.c, 1.0 / n.r[0], 0.0));
        v.extend(row(self.y, n.c, 1.0 / n.r[1], 0.0));
        v.extend(row(self.z, self.o, -0.5 / self.deep, 0.5));
        v.extend(self.far.map_or([0.0; 4], |f| {
            let d = sub(n.c, f.c);
            [n.r[0] / f.r[0], n.r[1] / f.r[1], dot(d, self.x) / f.r[0], dot(d, self.y) / f.r[1]]
        }));
        v
    }
    /// 点 p の周り r の物が、その 1 枚に掛かるか
    pub fn touches(&self, a: &Patch, p: V3, r: f64) -> bool {
        let d = sub(p, a.c);
        dot(d, self.x).abs() < a.r[0] + r && dot(d, self.y).abs() < a.r[1] + r
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::camera::{Camera, View};
    /// 2027 年の春分（3 月 20 日 20:25 UTC）に赤道の真上・1 月 2 日 3:00 UTC は均時差 −3 分 50 秒の所
    #[test]
    fn the_sun_keeps_the_almanac() {
        assert!(toward(1805574300.0)[2].abs() < 0.01f64.to_radians());
        let d = toward(1798858800.0);
        assert!((d[1].atan2(d[0]).to_degrees() - 135.96).abs() < 0.03, "{}", d[1].atan2(d[0]).to_degrees());
    }
    /// Web 版（v3/src/space.ts）とほぼ同じ向き。あちらは 2000 年の座標のまま＝歳差の分（2027 年で約 0.35 度）ずれる
    #[test]
    fn the_sun_is_where_the_web_puts_it() {
        for (t, lon, lat) in WEB {
            let (d, e) = (toward(t), {
                let ((a, b), (c, d)) = (f64::to_radians(lon).sin_cos(), f64::to_radians(lat).sin_cos());
                [d * b, d * a, c]
            });
            assert!(dot(d, e) > 0.5f64.to_radians().cos(), "{t}: {:.3} degrees", dot(d, e).min(1.0).acos().to_degrees());
        }
    }
    const WEB: [(f64, f64, f64); 4] = [(1798858800.0, 136.317, -22.941), (1782034200.0, 38.330, 23.436), (1805500800.0, -177.701, -0.336), (1002307500.0, -103.854, -4.977)];
    /// 少し動かす間は同じ範囲を使い、大きく動かすと取り直す。見ている所は、いつも範囲の中
    #[test]
    fn the_range_is_kept_until_it_is_left() {
        let sun = unit(along(mul(frame_at(139.7, 35.6).u, 0.6), frame_at(139.7, 35.6).e, 0.8));
        let at = |lon: f64| {
            let mut c = Camera::new(View { lon, lat: 35.6, zoom: 16.0, pitch: 60.0, bearing: 20.0 });
            (c.w, c.h) = (400.0, 800.0);
            c.eye()
        };
        let a = Reach::new(&at(139.7), sun, None, 2048.0, 1.4);
        let b = Reach::new(&at(139.7002), sun, Some(a), 2048.0, 1.4);
        let c = Reach::new(&at(139.72), sun, Some(a), 2048.0, 1.4);
        assert!(a.far.is_some() && a.near == b.near && a.far == b.far);
        assert!(a.near != c.near);
        for (eye, r) in [(at(139.7), a), (at(139.7002), b), (at(139.72), c)] {
            let p = [eye.fwd[0] * eye.dist, eye.fwd[1] * eye.dist, eye.fwd[2] * eye.dist];
            let v = r.rows(eye.pos);
            let q = [0, 4, 8].map(|i| v[i] * p[0] + v[i + 1] * p[1] + v[i + 2] * p[2] + v[i + 3]);
            assert!(q[0].abs() < 0.5 && q[1].abs() < 0.5 && (q[2] - 0.5).abs() < 0.3, "{q:?}");
        }
    }
}
