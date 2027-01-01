//! hpxd：粗いタイルからの差で持つ標高（EqualTiles の HPXD.md・lib/hpxd.ts の復号と同じ答え）。
use crate::bundle::Res;

/// JS の Math.round（.5 は上へ）
fn round(v: f64) -> f64 {
    (v + 0.5).floor()
}
pub struct Header {
    pub ver: u8,
    mask: bool,
    step: f64,
    pub w: usize,
    /// 高さの刻み（m）
    pub unit: f64,
    /// 何段上の祖先からの差か
    pub gap: u32,
    len: usize,
}
pub fn header(b: &[u8]) -> Res<Header> {
    if b.len() < 9 || &b[..2] != b"HD" || !(1..=4).contains(&b[2]) {
        return Err("hpxd: not version 1 to 4".into());
    }
    let (unit, gap, len) = match b[2] {
        1 => (1.0, 1, 7),
        2 => (1.0 / b[7].max(1) as f64, 1, 8),
        _ => (2f64.powi(b[7] as i8 as i32), b[8] as u32, 9),
    };
    let w = b[5] as usize | (b[6] as usize) << 8;
    if !w.is_power_of_two() || !(8..=1024).contains(&w) || !(1..=8).contains(&gap) {
        return Err("hpxd: bad header".into());
    }
    Ok(Header { ver: b[2], mask: b[3] & 1 == 1, step: 2.0 * b[4] as f64 + 1.0, w, unit, gap, len })
}
/// 祖先の中の、子 sub の窓を 2^gap 倍に引き伸ばした予測
pub fn predict(parent: &[f32], sub: u64, h: &Header) -> Vec<f32> {
    let w = h.w;
    let (s, m) = ((1u32 << h.gap) as f64, (w - 1) as f64);
    let (mut ox, mut oy) = (0.0, 0.0);
    for j in 0..h.gap {
        let i = (sub >> (2 * (h.gap - 1 - j))) & 3;
        let k = w as f64 / (1u32 << (j + 1)) as f64;
        ox += (i & 1) as f64 * k;
        oy += (i >> 1) as f64 * k;
    }
    let axis = |o: f64| -> Vec<(usize, usize, f64)> {
        (0..w)
            .map(|x| {
                let p = (o + (x as f64 + 0.5) / s - 0.5).clamp(0.0, m);
                let a = p.floor();
                (a as usize, (a as usize + 1).min(w - 1), p - a)
            })
            .collect()
    };
    let (xs, ys) = (axis(ox), axis(oy));
    let mut out = Vec::with_capacity(w * w);
    for &(y0, y1, fy) in &ys {
        for &(x0, x1, fx) in &xs {
            let [a, b, c, d] = [(y0, x0), (y0, x1), (y1, x0), (y1, x1)].map(|(y, x)| parent[y * w + x] as f64);
            let v = if !(a.is_nan() || b.is_nan() || c.is_nan() || d.is_nan()) {
                let (t, u) = (a + (b - a) * fx, c + (d - c) * fx);
                t + (u - t) * fy
            } else {
                let (mut s, mut n) = (0.0, 0.0);
                for (v, k) in [(a, (1. - fx) * (1. - fy)), (b, fx * (1. - fy)), (c, (1. - fx) * fy), (d, fx * fy)] {
                    if !v.is_nan() {
                        s += v * k;
                        n += k;
                    }
                }
                if n > 1e-9 { s / n } else { f64::NAN }
            };
            out.push(if v.is_nan() { f32::NAN } else { (round(v / h.unit) * h.unit) as f32 });
        }
    }
    out
}
/// 高さ（m・NaN＝値なし）
pub fn decode(b: &[u8], h: &Header, pred: Option<&[f32]>) -> Res<Vec<f32>> {
    let n = h.w * h.w;
    let start = h.len + if h.mask { n >> 3 } else { 0 };
    if start > b.len() {
        return Err("hpxd: cut short".into());
    }
    let valid = |i: usize| !h.mask || b[h.len + (i >> 3)] & (1 << (i & 7)) != 0;
    let base = |i: usize| pred.map_or(0.0, |p| if p[i].is_nan() { 0.0 } else { round(p[i] as f64 / h.unit) });
    if h.ver == 4 {
        return v4(b, h, start, valid, base);
    }
    let mut out = vec![f32::NAN; n];
    let mut p = start;
    for (i, o) in out.iter_mut().enumerate() {
        if !valid(i) {
            continue;
        }
        let (mut z, mut s) = (0u64, 0);
        loop {
            let c = *b.get(p).ok_or("hpxd: cut short")?;
            p += 1;
            z |= ((c & 127) as u64) << s;
            s += 7;
            if c & 128 == 0 {
                break;
            }
            if s > 35 {
                return Err("hpxd: bad number".into());
            }
        }
        *o = ((base(i) + unzig(z) * h.step) * h.unit) as f32;
    }
    Ok(out)
}
fn unzig(z: u64) -> f64 {
    if z & 1 == 1 { -(z.div_ceil(2) as f64) } else { (z / 2) as f64 }
}

const K: usize = 12;
const S: usize = 32;
const ESC: usize = S - 1;
const INC: u32 = 24;
const MAX: u32 = 1 << 16;
const T: [f64; 10] = [4., 10., 18., 30., 47., 70., 103., 150., 216., 310.];
/// 桁上がりの無い range coder（Subbotin）・32 bit
struct Range<'a> {
    b: &'a [u8],
    p: usize,
    low: u32,
    range: u32,
    code: u32,
}
impl Range<'_> {
    fn byte(&mut self) {
        self.code = (self.code << 8) | *self.b.get(self.p).unwrap_or(&0) as u32;
        self.p += 1;
    }
    fn norm(&mut self) {
        loop {
            if (self.low ^ self.low.wrapping_add(self.range)) >= 1 << 24 {
                if self.range >= 1 << 16 {
                    return;
                }
                self.range = self.low.wrapping_neg() & 0xffff;
            }
            self.byte();
            self.low <<= 8;
            self.range <<= 8;
        }
    }
    fn bit(&mut self) -> bool {
        self.range >>= 1;
        let one = self.code.wrapping_sub(self.low) >= self.range;
        if one {
            self.low = self.low.wrapping_add(self.range);
        }
        self.norm();
        one
    }
}
fn v4(b: &[u8], h: &Header, start: usize, valid: impl Fn(usize) -> bool, base: impl Fn(usize) -> f64) -> Res<Vec<f32>> {
    let w = h.w;
    let mut out = vec![f32::NAN; w * w];
    let mut rr = vec![f64::NAN; w * w];
    let mut rc = Range { b, p: start, low: 0, range: u32::MAX, code: 0 };
    for _ in 0..4 {
        rc.byte();
    }
    let mut freq = [[1u32; S]; K];
    let mut total = [S as u32; K];
    for y in 0..w {
        for x in 0..w {
            let i = y * w + x;
            if !valid(i) {
                continue;
            }
            let at = |ok: bool, back: usize, or: f64| {
                let v = if ok { rr[i - back] } else { f64::NAN };
                if v.is_nan() { or } else { v }
            };
            let up = at(y > 0, w, f64::NAN);
            let a = at(x > 0, 1, if up.is_nan() { 0.0 } else { up });
            let bb = if up.is_nan() { a } else { up };
            let c = at(x > 0 && y > 0, w + 1, a);
            let d = at(y > 0 && x < w - 1, w.wrapping_sub(1), bb);
            let aa = at(x > 1, 2, a);
            let b2 = at(y > 1, 2 * w, bb);
            let bd = at(y > 1 && x < w - 1, 2 * w - 1, d);
            let dh = (a - aa).abs() + (bb - c).abs() + (bb - d).abs();
            let dv = (a - c).abs() + (bb - b2).abs() + (d - bd).abs();
            let k = dv - dh;
            let pr = if k > 80.0 {
                a
            } else if k < -80.0 {
                bb
            } else {
                let q = (a + bb) / 2.0 + (d - c) / 4.0;
                round(if k > 32.0 {
                    (q + a) / 2.0
                } else if k > 8.0 {
                    (3.0 * q + a) / 4.0
                } else if k < -32.0 {
                    (q + bb) / 2.0
                } else if k < -8.0 {
                    (3.0 * q + bb) / 4.0
                } else {
                    q
                })
            };
            let g = (d - bb).abs() + (bb - c).abs() + (c - a).abs();
            let cx = if g == 0.0 { 0 } else { 1 + T.iter().take_while(|&&t| 10.0 * g >= h.step * t).count() };
            let (f, tot) = (&mut freq[cx], total[cx]);
            rc.range /= tot;
            let want = (rc.code.wrapping_sub(rc.low) / rc.range.max(1)).min(tot - 1);
            let (mut s, mut cum) = (0, 0);
            while s < ESC && cum + f[s] <= want {
                cum += f[s];
                s += 1;
            }
            rc.low = rc.low.wrapping_add(cum.wrapping_mul(rc.range));
            rc.range = rc.range.wrapping_mul(f[s]);
            rc.norm();
            f[s] += INC;
            total[cx] += INC;
            if total[cx] > MAX {
                f.iter_mut().for_each(|v| *v = (*v + 1) >> 1);
                total[cx] = f.iter().sum();
            }
            let mut z = s as u64;
            if s == ESC {
                let mut bits = 0;
                while !rc.bit() {
                    bits += 1;
                    if bits > 30 {
                        return Err("hpxd: bad escape".into());
                    }
                }
                let v = (0..bits).fold(1u64, |v, _| v * 2 + rc.bit() as u64);
                z = v - 1 + ESC as u64;
            }
            rr[i] = pr + unzig(z) * h.step;
            out[i] = ((base(i) + rr[i]) * h.unit) as f32;
        }
    }
    if rc.p > b.len() + 4 {
        return Err("hpxd: cut short".into());
    }
    Ok(out)
}
