//! 道路番号の標識（v3/src/signs.ts から）：日本は国道のおにぎりと高速の緑の盾、他の国は白い札。
//! 形は芯で塗り、番号だけを端末の字（Ink）で書く。絵は字と同じ 2 枚重ね＝r が線と番号の色、g が下地の色。
use crate::labels::{Ink, Inked};
use crate::style::Rgb;
use tiny_skia::{FillRule, Mask, Path, PathBuilder, Stroke, Transform};

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Kind {
    /// 国道
    Route,
    /// 高速
    Express,
    Plain,
}
#[derive(Clone, PartialEq, Eq, Hash, Debug)]
pub struct Sign {
    pub text: String,
    pub kind: Kind,
}
/// 日本の中か（おおまかな箱：対馬と与那国まで入れ、済州島・釜山・台湾・樺太・沿海州を外す）
pub fn in_japan(lon: f64, lat: f64) -> bool {
    lon > 122.9 && lon < 154.0 && lat > 20.0 && lat < 45.6 && (lat < 31.0 || lon > 128.2) && (lat < 34.75 || lon > 130.0) && (lat < 36.8 || lon > 132.5) && (lat < 41.5 || lon > 138.0)
}
/// 道の属性から標識を決める。長い名前の番号・日本の県道は出さない。いくつも持つ道は、短い方から 2 つまで
pub fn signs(refs: &str, detail: &str, japan: bool) -> Vec<Sign> {
    let digits = |t: &str| (1..=3).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_digit());
    let mut out: Vec<Sign> = vec![];
    for text in refs.split([';', ',']).map(str::trim).filter(|t| !t.is_empty() && t.chars().count() <= 6) {
        let kind = if !japan {
            Kind::Plain
        } else if text == "CA" || text.strip_prefix(['E', 'C']).is_some_and(|n| digits(n) || digits(n.strip_suffix(|c: char| c.is_ascii_uppercase()).unwrap_or(n))) {
            Kind::Express
        } else if digits(text) && detail.starts_with("trunk") {
            Kind::Route
        } else {
            continue;
        };
        if !out.iter().any(|s| s.text == text) {
            out.push(Sign { text: text.into(), kind });
        }
    }
    out.sort_by(|a, b| a.text.chars().count().cmp(&b.text.chars().count()).then(a.text.cmp(&b.text)));
    out.truncate(2);
    out
}
impl Sign {
    /// 大きさ（目盛り px）
    pub fn size(&self) -> (f64, f64) {
        let n = self.text.chars().count() as f64 * 7.0;
        match self.kind {
            Kind::Route => (21.0, 20.0),
            Kind::Express => ((10.0 + n).max(26.0), 18.0),
            Kind::Plain => ((9.0 + n).max(20.0), 16.0),
        }
    }
    /// 線と番号の色・下地の色
    pub fn colors(&self) -> (Rgb, Rgb) {
        match self.kind {
            Kind::Route => ([255; 3], [0x01, 0x40, 0xff]),
            Kind::Express => ([255; 3], [0x0a, 0x7a, 0x3e]),
            Kind::Plain => ([0x37, 0x41, 0x51], [255; 3]),
        }
    }
    /// 絵にする。1 目盛り＝k 画素。絵は標識の真ん中が真ん中
    pub fn draw(&self, ink: &dyn Ink, k: f32) -> Option<Inked> {
        let (w, h) = self.size();
        let (w, h) = (w as f32 * k, h as f32 * k);
        let (pw, ph) = (w.ceil() as u32 + 2, h.ceil() as u32 + 2);
        let (left, top) = ((pw as f32 - w) / 2.0, (ph as f32 - h) / 2.0);
        // 下地・線・線の太さ・線の濃さ・番号の大きさ・番号の真ん中の高さ
        let (body, rim, wide, pale, px, mid) = if self.kind == Kind::Route {
            let p = onigiri()?.transform(Transform::from_row(w / 455.0, 0.0, 0.0, h / 435.0, left, top))?;
            (p.clone(), p, 16.0 / 455.0 * w, 1.0, if self.text.len() >= 3 { 175.0 } else { 210.0 } / 455.0 * w, top + h * 185.0 / 435.0)
        } else {
            let e = 1.5 * k;
            let pale = if self.kind == Kind::Plain { 0.74 } else { 1.0 };
            (plate(left, top, w, h, 3.5 * k)?, plate(left + e, top + e, w - 2.0 * e, h - 2.0 * e, 2.5 * k)?, k, pale, 11.0 * k, top + h / 2.0)
        };
        let line = rim.stroke(&Stroke { width: wide, line_join: tiny_skia::LineJoin::Round, ..Default::default() }, 1.0)?;
        let (mut base, mut mark) = (Mask::new(pw, ph)?, Mask::new(pw, ph)?);
        base.fill_path(&body, FillRule::Winding, true, Transform::identity());
        mark.fill_path(&line, FillRule::Winding, true, Transform::identity());
        let mut data: Vec<u8> = mark.data().iter().zip(base.data()).flat_map(|(&m, &b)| [(m as f32 * pale) as u8, b.max(m)]).collect();
        let t = ink.draw(&self.text, px, true, 0.0)?;
        let (x0, y0) = (((pw as f32 - t.w as f32) / 2.0).round() as i32, (mid - t.h as f32 / 2.0).round() as i32);
        for y in 0..t.h as i32 {
            for x in 0..t.w as i32 {
                let (a, b) = (x + x0, y + y0);
                if (0..pw as i32).contains(&a) && (0..ph as i32).contains(&b) {
                    let to = &mut data[((b * pw as i32 + a) * 2) as usize];
                    *to = (*to).max(t.data[((y * t.w as i32 + x) * 2) as usize]);
                }
            }
        }
        Some(Inked { w: pw, h: ph, width: w, data })
    }
}
/// 国道の標識の形（横 455・縦 435 の中）
fn onigiri() -> Option<Path> {
    let (mut p, mut x, mut y) = (PathBuilder::new(), 227.0f32, 425.0f32);
    p.move_to(x, y);
    for [a, b, c, d, e, f] in [
        [25., 0., 48., -10., 66., -26.],
        [69., -69., 120., -155., 146., -249.],
        [3., -8., 5., -19., 5., -30.],
        [0., -45., -31., -83., -74., -94.],
        [-46., -11., -92., -17., -143., -17.],
        [-51., 0., -97., 6., -143., 17.],
        [-43., 11., -74., 49., -74., 94.],
        [0., 11., 2., 21., 5., 30.],
        [26., 94., 77., 180., 146., 249.],
        [18., 16., 41., 26., 66., 26.],
    ] {
        p.cubic_to(x + a, y + b, x + c, y + d, x + e, y + f);
        (x, y) = (x + e, y + f);
    }
    p.close();
    p.finish()
}
/// 角の丸い札
fn plate(x: f32, y: f32, w: f32, h: f32, r: f32) -> Option<Path> {
    let (q, mut p) = (r * 0.4477, PathBuilder::new());
    let (x1, y1) = (x + w, y + h);
    p.move_to(x + r, y);
    p.line_to(x1 - r, y);
    p.cubic_to(x1 - q, y, x1, y + q, x1, y + r);
    p.line_to(x1, y1 - r);
    p.cubic_to(x1, y1 - q, x1 - q, y1, x1 - r, y1);
    p.line_to(x + r, y1);
    p.cubic_to(x + q, y1, x, y1 - q, x, y1 - r);
    p.line_to(x, y + r);
    p.cubic_to(x, y + q, x + q, y, x + r, y);
    p.close();
    p.finish()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn roads_get_the_signs_the_web_gives_them() {
        let of = |r: &str, d: &str, j| signs(r, d, j).into_iter().map(|s| (s.text, s.kind)).collect::<Vec<_>>();
        assert_eq!(of("246", "trunk", true), [("246".into(), Kind::Route)]);
        assert_eq!(of("E20;C4", "motorway", true), [("C4".into(), Kind::Express), ("E20".into(), Kind::Express)]);
        assert_eq!(of("E1A", "motorway", true), [("E1A".into(), Kind::Express)]);
        assert!(of("318", "primary", true).is_empty() && of("E1234", "motorway", true).is_empty() && of("", "trunk", true).is_empty());
        assert_eq!(of("A 1; B2;A 1;C3", "", false).len(), 2);
        assert!(in_japan(139.7, 35.7) && in_japan(129.3, 34.4) && !in_japan(126.5, 33.4) && !in_japan(129.0, 35.2));
    }
}
