//! 経緯度・ECEF（m・f64）・HEALPix の番地。v3/src/math.ts と equaltiles の healpix.ts（WGS84 だけ）から。
//! GPU へは「目からの差」だけを f32 で渡す。
use std::f64::consts::PI;
use std::sync::OnceLock;

pub type V3 = [f64; 3];
pub const A: f64 = 6378137.0;
pub const F: f64 = 1.0 / 298.257223563;
pub const E2: f64 = F * (2.0 - F);

pub fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
pub fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
pub fn mul(a: V3, k: f64) -> V3 {
    [a[0] * k, a[1] * k, a[2] * k]
}
/// a + b·k
pub fn along(a: V3, b: V3, k: f64) -> V3 {
    [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k]
}
pub fn len(a: V3) -> f64 {
    dot(a, a).sqrt()
}
pub fn unit(a: V3) -> V3 {
    let l = len(a);
    mul(a, 1.0 / if l == 0.0 { 1.0 } else { l })
}
pub fn smoothstep(a: f64, b: f64, v: f64) -> f64 {
    let t = ((v - a) / (b - a)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}
pub fn wrap_lon(lon: f64) -> f64 {
    (lon + 180.0).rem_euclid(360.0) - 180.0
}
pub fn ecef(lon: f64, lat: f64, h: f64) -> V3 {
    let (so, co) = lon.to_radians().sin_cos();
    let (s, c) = lat.to_radians().sin_cos();
    let n = A / (1.0 - E2 * s * s).sqrt();
    [(n + h) * c * co, (n + h) * c * so, (n * (1.0 - E2) + h) * s]
}
/// ECEF → 経度・測地緯度・楕円体からの高さ
pub fn to_lon_lat(p: V3) -> (f64, f64, f64) {
    let r = p[0].hypot(p[1]);
    let mut lat = p[2].atan2(r * (1.0 - E2));
    for _ in 0..3 {
        let s = lat.sin();
        let n = A / (1.0 - E2 * s * s).sqrt();
        lat = (p[2] + E2 * n * s).atan2(r);
    }
    let (s, c) = lat.sin_cos();
    let n = A / (1.0 - E2 * s * s).sqrt();
    (p[1].atan2(p[0]).to_degrees(), lat.to_degrees(), r * c + p[2] * s - n * (1.0 - E2 * s * s))
}
pub struct Frame {
    pub e: V3,
    pub n: V3,
    pub u: V3,
}
/// その場所の東・北・上
pub fn frame_at(lon: f64, lat: f64) -> Frame {
    let (so, co) = lon.to_radians().sin_cos();
    let (sa, ca) = lat.to_radians().sin_cos();
    Frame { e: [-so, co, 0.0], n: [-sa * co, -sa * so, ca], u: [ca * co, ca * so, sa] }
}
/// 半直線と、高さ h だけ膨らませた楕円体の、手前の交点までの距離
pub fn ray_ellipsoid(o: V3, d: V3, h: f64) -> Option<f64> {
    let a = A + h;
    let k = a / (A * (1.0 - F) + h);
    let (oz, dz) = (o[2] * k, d[2] * k);
    let qa = d[0] * d[0] + d[1] * d[1] + dz * dz;
    let qb = o[0] * d[0] + o[1] * d[1] + oz * dz;
    let qc = o[0] * o[0] + o[1] * o[1] + oz * oz - a * a;
    let disc = qb * qb - qa * qc;
    if disc < 0.0 {
        return None;
    }
    let t = (-qb - disc.sqrt()) / qa;
    (t > 0.0).then_some(t)
}

// ───────── HEALPix（NESTED）× WGS84 ─────────

fn q_of(s: f64) -> f64 {
    let e = E2.sqrt();
    (1.0 - E2) * (s / (1.0 - E2 * s * s) + (e * s).atanh() / e)
}
fn qp() -> f64 {
    static Q: OnceLock<f64> = OnceLock::new();
    *Q.get_or_init(|| q_of(1.0))
}
/// z（等積緯度の sin）→ 測地緯度（度）
fn z_to_lat(z: f64) -> f64 {
    let z = z.clamp(-1.0, 1.0);
    if z.abs() >= 1.0 {
        return 90.0 * z.signum();
    }
    let (t, e) = (qp() * z, E2.sqrt());
    let mut phi = z.asin();
    for _ in 0..10 {
        let (s, c) = phi.sin_cos();
        let w = 1.0 - E2 * s * s;
        let d = (w * w / (2.0 * c)) * (t / (1.0 - E2) - s / w - (e * s).atanh() / e);
        phi += d;
        if d.abs() < 1e-15 {
            break;
        }
    }
    phi.to_degrees()
}
const JRLL: [f64; 12] = [2., 2., 2., 2., 3., 3., 3., 3., 4., 4., 4., 4.];
const JPLL: [f64; 12] = [1., 3., 5., 7., 0., 2., 4., 6., 1., 3., 5., 7.];
/// 面と面内の座標 → 経緯度（度）。面の外へ少しはみ出してもよい
pub fn xyf_to_lon_lat(face: usize, x: f64, y: f64) -> (f64, f64) {
    let jr = JRLL[face] - x - y;
    let eq = (4..8).contains(&face);
    let (nr, z) = if jr < 1.0 && !eq {
        (jr, 1.0 - jr * jr / 3.0)
    } else if jr > 3.0 && !eq {
        (4.0 - jr, (4.0 - jr) * (4.0 - jr) / 3.0 - 1.0)
    } else {
        (1.0, (2.0 - jr) * 2.0 / 3.0)
    };
    let mut t = JPLL[face] * nr + x - y;
    if t < 0.0 {
        t += 8.0 * nr;
    }
    if t >= 8.0 * nr {
        t -= 8.0 * nr;
    }
    let lon = if nr < 1e-15 { 0.0 } else { (PI / 4.0 * t / nr).to_degrees() };
    (if lon >= 180.0 { lon - 360.0 } else { lon }, z_to_lat(z))
}
/// 経緯度 → 面と面内の座標
pub fn lon_lat_to_xyf(lon: f64, lat: f64) -> (usize, f64, f64) {
    let z = (q_of(lat.clamp(-90.0, 90.0).to_radians().sin()) / qp()).clamp(-1.0, 1.0);
    let za = z.abs();
    let mut tt = (lon.to_radians() * 2.0 / PI).rem_euclid(4.0);
    if tt >= 4.0 {
        tt = 0.0;
    }
    let (face, x, y) = if za <= 2.0 / 3.0 {
        let (jp, jm) = (0.5 + tt - 0.75 * z, 0.5 + tt + 0.75 * z);
        let (ip, im) = (jp.floor(), jm.floor());
        let f = if ip == im { ip as usize | 4 } else if ip < im { ip as usize } else { im as usize + 8 };
        (f, jm - im, 1.0 - (jp - ip))
    } else {
        let n = tt.floor().min(3.0);
        let (tp, tmp) = (tt - n, (3.0 * (1.0 - za)).sqrt());
        let (jp, jm) = (tp * tmp, (1.0 - tp) * tmp);
        if z > 0.0 { (n as usize, 1.0 - jm, 1.0 - jp) } else { (n as usize + 8, jp, jm) }
    };
    let top = 1.0 - f64::EPSILON / 2.0;
    (face, x.clamp(0.0, top), y.clamp(0.0, top))
}

/// 番地や番号を引くための、軽い混ぜ方（外から来る文字を鍵にはしない）
#[derive(Default, Clone, Copy)]
pub struct Quick(u64);
impl std::hash::Hasher for Quick {
    fn write(&mut self, b: &[u8]) {
        b.iter().for_each(|&b| self.write_u64(b as u64));
    }
    fn write_u32(&mut self, v: u32) {
        self.write_u64(v as u64);
    }
    fn write_usize(&mut self, v: usize) {
        self.write_u64(v as u64);
    }
    fn write_u64(&mut self, v: u64) {
        self.0 = (self.0.rotate_left(5) ^ v).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
    fn finish(&self) -> u64 {
        self.0.rotate_left(26)
    }
}
pub type Map<K, V> = std::collections::HashMap<K, V, std::hash::BuildHasherDefault<Quick>>;

/// タイル：段と、その段の NESTED 番号
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, PartialOrd, Ord)]
pub struct Id {
    pub order: u32,
    pub npix: u64,
}
impl Id {
    pub fn new(order: u32, npix: u64) -> Id {
        Id { order, npix }
    }
    /// 面・ix・iy
    pub fn cell(self) -> (usize, u32, u32) {
        let per = 1u64 << (2 * self.order);
        let n = self.npix % per;
        ((self.npix / per) as usize, squash(n), squash(n >> 1))
    }
    pub fn of(order: u32, face: usize, ix: u32, iy: u32) -> Id {
        Id::new(order, ((face as u64) << (2 * order)) + (spread(ix) | (spread(iy) << 1)))
    }
    pub fn up(self, d: u32) -> Id {
        Id::new(self.order - d, self.npix >> (2 * d))
    }
    pub fn kids(self) -> [Id; 4] {
        [0, 1, 2, 3].map(|i| Id::new(self.order + 1, self.npix * 4 + i))
    }
    /// タイルの中の (u, v)（0〜1）→ 経緯度
    pub fn lon_lat(self, u: f64, v: f64) -> (f64, f64) {
        let (f, ix, iy) = self.cell();
        let n = (1u64 << self.order) as f64;
        xyf_to_lon_lat(f, (ix as f64 + u) / n, (iy as f64 + v) / n)
    }
    pub fn point(self, u: f64, v: f64, h: f64) -> V3 {
        let (lon, lat) = self.lon_lat(u, v);
        ecef(lon, lat, h)
    }
    pub fn center(self) -> V3 {
        self.point(0.5, 0.5, 0.0)
    }
}
fn spread(v: u32) -> u64 {
    let mut v = v as u64;
    v = (v | (v << 16)) & 0x0000ffff0000ffff;
    v = (v | (v << 8)) & 0x00ff00ff00ff00ff;
    v = (v | (v << 4)) & 0x0f0f0f0f0f0f0f0f;
    v = (v | (v << 2)) & 0x3333333333333333;
    (v | (v << 1)) & 0x5555555555555555
}
fn squash(v: u64) -> u32 {
    let mut v = v & 0x5555555555555555;
    v = (v | (v >> 1)) & 0x3333333333333333;
    v = (v | (v >> 2)) & 0x0f0f0f0f0f0f0f0f;
    v = (v | (v >> 4)) & 0x00ff00ff00ff00ff;
    v = (v | (v >> 8)) & 0x0000ffff0000ffff;
    (v | (v >> 16)) as u32
}
/// 段 order のタイルの 1 辺（m）＝面積の平方根
pub fn tile_side(order: u32) -> f64 {
    (4.0 * PI / 12.0).sqrt() * A * (qp() / 2.0).sqrt() / (1u64 << order) as f64
}
/// 絵の座標 (u, v) → 東・北（m）の 2×2：[ue, un, ve, vn]
pub fn jacobian(id: Id, u: f64, v: f64) -> [f64; 4] {
    let d = 0.05;
    let (lon, lat) = id.lon_lat(u, v);
    let (o, f) = (ecef(lon, lat, 0.0), frame_at(lon, lat));
    let (x, y) = (sub(id.point(u + d, v, 0.0), o), sub(id.point(u, v + d, 0.0), o));
    [dot(x, f.e) / d, dot(x, f.n) / d, dot(y, f.e) / d, dot(y, f.n) / d]
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn round_trips() {
        for (lon, lat) in [(139.767, 35.681), (-70.0, -52.0), (12.0, 88.0), (-179.9, -89.0), (45.0, 0.0)] {
            let (f, x, y) = lon_lat_to_xyf(lon, lat);
            let (a, b) = xyf_to_lon_lat(f, x, y);
            assert!((a - lon).abs() < 1e-9 && (b - lat).abs() < 1e-9, "{lon} {lat} → {a} {b}");
            let p = to_lon_lat(ecef(lon, lat, 1234.5));
            assert!((p.0 - lon).abs() < 1e-9 && (p.1 - lat).abs() < 1e-9 && (p.2 - 1234.5).abs() < 1e-3);
        }
        let id = Id::of(12, 4, 3000, 77);
        assert_eq!(id.cell(), (4, 3000, 77));
        assert_eq!(id.up(3).cell(), (4, 375, 9));
    }
}
