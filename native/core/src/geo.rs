//! 利用者のデータを読む：GeoJSON と GeoPBF（形式の正本は packages/geopbf の「pbf spec.md」）。gzip で包んだ物も。
use crate::bundle::{Res, gunzip};
use serde::{Deserialize, Deserializer, de};
use serde_json::{Map, Value};

pub type Props = Map<String, Value>;
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Kind {
    Point,
    Line,
    Area,
}
/// 形 1 つ。parts＝経度・緯度の列（面の輪は、閉じる点が無いことも在る。穴も 1 つの部品）
#[derive(Clone, Debug)]
pub struct Shape {
    pub kind: Kind,
    pub parts: Vec<Vec<[f64; 2]>>,
    /// 地物の、ファイルの中での番号
    pub feature: u32,
}
#[derive(Default)]
pub struct Content {
    pub shapes: Vec<Shape>,
    /// 地物ごとの属性（JSON の字のまま＝場所を取らない）
    pub props: Vec<Box<str>>,
    /// 出典（GeoPBF だけ）
    pub credit: String,
}
pub fn read(b: &[u8]) -> Res<Content> {
    if b.starts_with(&[0x1f, 0x8b]) {
        return read(&gunzip(b)?);
    }
    let mut out = Content::default();
    let text = b.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(b);
    match text.iter().find(|c| !c.is_ascii_whitespace()) {
        None => return Err("the file is empty".into()),
        Some(b'{' | b'[' | 0x1e) => geojson(text, &mut out)?,
        Some(_) => geopbf(b, &mut out)?,
    }
    let all = || out.shapes.iter().flat_map(|s| s.parts.iter().flatten());
    if all().any(|p| p[1].abs() > 90.001 || p[0].abs() > 1080.0) {
        return Err("the coordinates are not longitude and latitude".into());
    }
    Ok(out)
}
/// 部品を足す。輪と線は、日付変更線の向こうへ続けて書き（179 → -179 は 181）、極を囲む輪は極まで閉じる。outer＝外の輪の番号
fn push(out: &mut Content, kind: Kind, mut parts: Vec<Vec<[f64; 2]>>, outer: &[usize]) {
    let feature = out.props.len() as u32;
    if kind != Kind::Point {
        for p in &mut parts {
            let mut turn = 0.0;
            for i in 1..p.len() {
                let d = p[i][0] + turn - p[i - 1][0];
                // ちょうど 360 度の辺（世界を囲む四角など）はそのまま
                if d.abs() > 180.0 && d.abs() < 360.0 {
                    turn -= 360.0 * d.signum();
                }
                p[i][0] += turn;
            }
        }
    }
    if kind == Kind::Area {
        parts.iter_mut().for_each(cap);
        for (k, &from) in outer.iter().enumerate() {
            let to = outer.get(k + 1).copied().unwrap_or(parts.len());
            let (w, e) = parts[from].iter().fold((f64::MAX, f64::MIN), |(a, b), p| (a.min(p[0]), b.max(p[0])));
            if w < -180.0 || e > 180.0 {
                // 穴を、外の輪と同じ周に置く
                for h in parts[from + 1..to].iter_mut().filter(|h| !h.is_empty()) {
                    let turn = (((w + e) / 2.0 - h[0][0]) / 360.0).round() * 360.0;
                    h.iter_mut().for_each(|p| p[0] += turn);
                }
            }
        }
    }
    let least = if kind == Kind::Point { 1 } else { 2 };
    parts.retain(|p| p.len() >= least);
    if !parts.is_empty() {
        out.shapes.push(Shape { kind, parts, feature });
    }
}
/// 極を囲む輪（1 周して 360 度ずれる）を、極まで上がって戻る形に閉じる
fn cap(p: &mut Vec<[f64; 2]>) {
    let (Some(&a), Some(&b)) = (p.first(), p.last()) else { return };
    let gap = a[0] - b[0];
    if p.len() < 3 || gap.abs() <= 180.0 || gap.abs() > 360.5 || p.windows(2).any(|s| (s[1][0] - s[0][0]).abs() == 360.0) {
        return;
    }
    let pole = if p.iter().map(|q| q[1]).sum::<f64>() > 0.0 { 90.0 } else { -90.0 };
    let end = a[0] - gap.signum() * 360.0;
    p.extend([[end, a[1]], [end, pole], [a[0], pole]]);
}

// ---- GeoJSON ----
/// 座標の入れ子
enum Nest {
    At([f64; 2]),
    List(Vec<Nest>),
}
impl<'de> Deserialize<'de> for Nest {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Nest, D::Error> {
        struct Visit;
        /// 数か、もう 1 段の並び
        enum One {
            Num(f64),
            Nest(Nest),
        }
        impl<'de> Deserialize<'de> for One {
            fn deserialize<D: Deserializer<'de>>(d: D) -> Result<One, D::Error> {
                struct V;
                impl<'de> de::Visitor<'de> for V {
                    type Value = One;
                    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                        f.write_str("coordinates")
                    }
                    fn visit_f64<E>(self, v: f64) -> Result<One, E> {
                        Ok(One::Num(v))
                    }
                    fn visit_i64<E>(self, v: i64) -> Result<One, E> {
                        Ok(One::Num(v as f64))
                    }
                    fn visit_u64<E>(self, v: u64) -> Result<One, E> {
                        Ok(One::Num(v as f64))
                    }
                    // 高さの欄の null など
                    fn visit_unit<E>(self) -> Result<One, E> {
                        Ok(One::Num(f64::NAN))
                    }
                    fn visit_seq<A: de::SeqAccess<'de>>(self, a: A) -> Result<One, A::Error> {
                        de::Visitor::visit_seq(Visit, a).map(One::Nest)
                    }
                }
                d.deserialize_any(V)
            }
        }
        impl<'de> de::Visitor<'de> for Visit {
            type Value = Nest;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("coordinates")
            }
            fn visit_seq<A: de::SeqAccess<'de>>(self, mut a: A) -> Result<Nest, A::Error> {
                let (mut nums, mut n, mut list) = ([f64::NAN; 2], 0, vec![]);
                while let Some(v) = a.next_element::<One>()? {
                    match v {
                        One::Num(v) => {
                            if n < 2 {
                                nums[n] = v;
                            }
                            n += 1;
                        }
                        One::Nest(v) => list.push(v),
                    }
                }
                Ok(if n >= 2 { Nest::At(nums) } else { Nest::List(list) })
            }
        }
        d.deserialize_seq(Visit)
    }
}
#[derive(Deserialize)]
struct Geometry {
    #[serde(rename = "type", default)]
    kind: String,
    #[serde(default)]
    coordinates: Option<Nest>,
    #[serde(default)]
    geometries: Option<Vec<Geometry>>,
}
#[derive(Deserialize)]
struct Top {
    #[serde(rename = "type", default)]
    kind: String,
    #[serde(default)]
    features: Option<Vec<Feature>>,
    #[serde(default)]
    geometry: Option<Geometry>,
    #[serde(default)]
    properties: Option<Props>,
    #[serde(default)]
    coordinates: Option<Nest>,
    #[serde(default)]
    geometries: Option<Vec<Geometry>>,
}
#[derive(Deserialize)]
struct Feature {
    #[serde(default)]
    geometry: Option<Geometry>,
    #[serde(default)]
    properties: Option<Props>,
}
fn points(n: Nest) -> Vec<[f64; 2]> {
    let one = |n| if let Nest::At(p) = n { Some(p).filter(|p| p[0].is_finite() && p[1].is_finite()) } else { None };
    match n {
        Nest::At(_) => one(n).into_iter().collect(),
        Nest::List(l) => l.into_iter().filter_map(one).collect(),
    }
}
fn list(n: Nest) -> Vec<Nest> {
    if let Nest::List(l) = n { l } else { vec![] }
}
impl Geometry {
    fn put(self, out: &mut Content) -> Res<()> {
        for g in self.geometries.into_iter().flatten() {
            g.put(out)?;
        }
        let Some(c) = self.coordinates else { return Ok(()) };
        match self.kind.as_str() {
            "Point" | "MultiPoint" => push(out, Kind::Point, vec![points(c)], &[]),
            "LineString" => push(out, Kind::Line, vec![points(c)], &[]),
            "MultiLineString" => push(out, Kind::Line, list(c).into_iter().map(points).collect(), &[]),
            "Polygon" => push(out, Kind::Area, list(c).into_iter().map(points).collect(), &[0][..]),
            "MultiPolygon" => {
                let (mut parts, mut outer) = (vec![], vec![]);
                for p in list(c).into_iter().map(list).filter(|p| !p.is_empty()) {
                    outer.push(parts.len());
                    parts.extend(p.into_iter().map(points));
                }
                push(out, Kind::Area, parts, &outer);
            }
            k => return Err(format!("\"{k}\" is not a GeoJSON geometry")),
        }
        Ok(())
    }
}
/// 1 つの GeoJSON か、1 行に 1 つずつ並んだ物（区切りの 0x1e も飛ばす）
fn geojson(b: &[u8], out: &mut Content) -> Res<()> {
    let clean: Vec<u8>;
    let b = if b.contains(&0x1e) {
        clean = b.iter().map(|&c| if c == 0x1e { b' ' } else { c }).collect();
        &clean
    } else {
        b
    };
    let mut any = false;
    for top in serde_json::Deserializer::from_slice(b).into_iter::<Top>() {
        let t = top.map_err(|e| format!("this is not GeoJSON: {e}"))?;
        any |= matches!(t.kind.as_str(), "FeatureCollection" | "Feature" | "GeometryCollection") || t.coordinates.is_some();
        let one = Feature { geometry: t.geometry.or(Some(Geometry { kind: t.kind.clone(), coordinates: t.coordinates, geometries: t.geometries })), properties: t.properties };
        let all = if t.kind == "FeatureCollection" { t.features.unwrap_or_default() } else { vec![one] };
        for f in all {
            if let Some(g) = f.geometry {
                g.put(out)?;
            }
            out.props.push(Value::Object(f.properties.unwrap_or_default()).to_string().into());
        }
    }
    if any { Ok(()) } else { Err("this is not GeoJSON".into()) }
}

// ---- GeoPBF ----
#[derive(Clone, Copy)]
struct Reader<'a>(&'a [u8]);
const SHORT: &str = "the GeoPBF is cut short";
enum Field<'a> {
    Num(u64),
    Double(f64),
    Bytes(Reader<'a>),
}
impl<'a> Field<'a> {
    fn num(&self) -> u64 {
        if let Field::Num(v) = self { *v } else { 0 }
    }
    fn bytes(&self) -> Reader<'a> {
        if let Field::Bytes(r) = self { *r } else { Reader(&[]) }
    }
    fn text(&self) -> String {
        String::from_utf8_lossy(self.bytes().0).into_owned()
    }
}
fn zigzag(v: u64) -> i64 {
    (v >> 1) as i64 ^ -((v & 1) as i64)
}
impl<'a> Reader<'a> {
    fn varint(&mut self) -> Res<u64> {
        let (mut v, mut k) = (0u64, 0);
        loop {
            let (&c, rest) = self.0.split_first().ok_or(SHORT)?;
            self.0 = rest;
            v |= ((c & 127) as u64).checked_shl(k).unwrap_or(0);
            if c < 128 {
                return Ok(v);
            }
            k += 7;
        }
    }
    fn take(&mut self, n: u64) -> Res<&'a [u8]> {
        let (a, b) = usize::try_from(n).ok().and_then(|n| self.0.split_at_checked(n)).ok_or(SHORT)?;
        self.0 = b;
        Ok(a)
    }
    fn next(&mut self) -> Res<Option<(u64, Field<'a>)>> {
        if self.0.is_empty() {
            return Ok(None);
        }
        let k = self.varint()?;
        let f = match k & 7 {
            0 => Field::Num(self.varint()?),
            1 => Field::Double(f64::from_le_bytes(self.take(8)?.try_into().unwrap())),
            2 => {
                let n = self.varint()?;
                Field::Bytes(Reader(self.take(n)?))
            }
            5 => {
                self.take(4)?;
                Field::Num(0)
            }
            _ => return Err("this is not GeoJSON or GeoPBF".into()),
        };
        Ok(Some((k >> 3, f)))
    }
    fn nums(mut self) -> Res<Vec<u64>> {
        let mut out = vec![];
        while !self.0.is_empty() {
            out.push(self.varint()?);
        }
        Ok(out)
    }
}
fn geopbf(b: &[u8], out: &mut Content) -> Res<()> {
    let (mut keys, mut scale, mut any) = (vec![], 1e6, false);
    let mut r = Reader(b);
    while let Some((tag, f)) = r.next()? {
        match tag {
            2 => keys.push(f.text()),
            3 => scale = 10f64.powi(f.num().min(15) as i32),
            15 | 16 => {
                let t = f.text();
                if !t.is_empty() && out.credit != t {
                    out.credit = if out.credit.is_empty() { t } else { format!("{} · {t}", out.credit) };
                }
            }
            5 => {
                any = true;
                let mut all = f.bytes();
                while let Some((tag, f)) = all.next()? {
                    if tag == 6 {
                        feature(f.bytes(), &keys, scale, out)?;
                    }
                }
            }
            _ => {}
        }
    }
    if any { Ok(()) } else { Err("this is not GeoJSON or GeoPBF".into()) }
}
fn feature(mut r: Reader, keys: &[String], scale: f64, out: &mut Content) -> Res<()> {
    let (mut values, mut index) = (vec![], vec![]);
    while let Some((tag, f)) = r.next()? {
        match tag {
            7 => geometry(f.bytes(), scale, out, 0)?,
            11 => values.push(f.bytes()),
            12 => index = f.bytes().nums()?,
            _ => {}
        }
    }
    let mut props = Props::new();
    for (k, v) in index.iter().zip(values) {
        if let (Some(k), Some(v)) = (keys.get(*k as usize), value(v)?) {
            props.insert(k.clone(), v);
        }
    }
    out.props.push(Value::Object(props).to_string().into());
    Ok(())
}
/// 色・絵・関数などは要らない＝None
fn value(mut r: Reader) -> Res<Option<Value>> {
    Ok(match r.next()? {
        Some((0, _)) => Some(Value::Null),
        Some((1, f)) => Some((f.num() != 0).into()),
        Some((2, f)) => Some(zigzag(f.num()).into()),
        Some((3, Field::Double(v))) => Some(v.into()),
        Some((4, f)) => Some(f.text().into()),
        Some((5, f)) => Some(date(zigzag(f.num())).into()),
        Some((6, f)) => match f.bytes().0 {
            [r, g, b, 255] => Some(format!("rgb({r},{g},{b})").into()),
            [r, g, b, a] => Some(format!("rgba({r},{g},{b},{:.2})", *a as f64 / 255.0).into()),
            _ => None,
        },
        Some((8, f)) => serde_json::from_slice(f.bytes().0).ok(),
        _ => None,
    })
}
/// 1970 年からの秒 → 2027-01-02T03:04:05Z
fn date(t: i64) -> String {
    let (days, s) = (t.div_euclid(86400), t.rem_euclid(86400));
    // 3 月 1 日から始まる年で数える（400 年＝146097 日）
    let z = days + 719468;
    let (era, doe) = (z.div_euclid(146097), z.rem_euclid(146097));
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let m = (5 * doy + 2) / 153;
    let (d, month) = (doy - (153 * m + 2) / 5 + 1, if m < 10 { m + 3 } else { m - 9 });
    format!("{:04}-{month:02}-{d:02}T{:02}:{:02}:{:02}Z", yoe + era * 400 + (month <= 2) as i64, s / 3600, s / 60 % 60, s % 60)
}
fn geometry(mut r: Reader, scale: f64, out: &mut Content, depth: u32) -> Res<()> {
    let (mut kind, mut sizes, mut coords) = (99, None, vec![]);
    while let Some((tag, f)) = r.next()? {
        match tag {
            8 => kind = f.num(),
            9 => sizes = Some(f.bytes().nums()?),
            10 => coords = f.bytes().nums()?,
            13 if depth < 8 => {
                let mut g = f.bytes();
                while let Some((tag, f)) = g.next()? {
                    if tag == 7 {
                        geometry(f.bytes(), scale, out, depth + 1)?;
                    }
                }
            }
            _ => {}
        }
    }
    if kind > 5 || coords.is_empty() {
        return Ok(());
    }
    let mut left = coords.as_slice();
    // 差分は部品ごとに (0, 0) から始まる
    let mut take = |n: u64| -> Res<Vec<[f64; 2]>> {
        let (a, b) = (n as usize).checked_mul(2).and_then(|n| left.split_at_checked(n)).ok_or("the GeoPBF has a broken shape")?;
        left = b;
        let (mut x, mut y) = (0i64, 0i64);
        Ok(a.chunks_exact(2)
            .map(|d| {
                (x, y) = (x.wrapping_add(zigzag(d[0])), y.wrapping_add(zigzag(d[1])));
                [x as f64 / scale, y as f64 / scale]
            })
            .collect())
    };
    let (mut parts, mut outer) = (vec![], vec![0]);
    match (kind, sizes) {
        (5, Some(s)) => {
            outer.clear();
            let mut s = s.into_iter();
            for _ in 0..s.next().unwrap_or(0) {
                let Some(rings) = s.next().filter(|&n| n > 0) else { continue };
                outer.push(parts.len());
                for _ in 0..rings {
                    parts.push(take(s.next().ok_or("the GeoPBF has a broken shape")?)?);
                }
            }
        }
        (3 | 4, Some(s)) => {
            for n in s {
                parts.push(take(n)?);
            }
        }
        _ => parts.push(take(coords.len() as u64 / 2)?),
    }
    let kind = [Kind::Point, Kind::Point, Kind::Line, Kind::Line, Kind::Area, Kind::Area][kind as usize];
    if parts.is_empty() {
        return Ok(());
    }
    push(out, kind, parts, if kind == Kind::Area { &outer } else { &[] });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn every_kind_of_geojson() {
        let c = read(
            br#"{"type":"FeatureCollection","features":[
            {"type":"Feature","properties":{"name":"a","n":1},"geometry":{"type":"Point","coordinates":[139,35,12.5]}},
            {"type":"Feature","properties":null,"geometry":null},
            {"type":"Feature","properties":{},"geometry":{"type":"GeometryCollection","geometries":[
              {"type":"MultiLineString","coordinates":[[[0,0],[1,1]],[[2,2],[3,3]]]},
              {"type":"MultiPolygon","coordinates":[[[[179,0],[-179,0],[-179,2],[179,2],[179,0]],[[-179.5,0.5],[-179.4,0.5],[-179.4,0.6]]]]}]}}]}"#,
        )
        .unwrap();
        assert_eq!((c.props.len(), c.shapes.len()), (3, 3));
        assert_eq!((c.shapes[0].kind, c.shapes[0].parts[0][0], c.shapes[0].feature), (Kind::Point, [139.0, 35.0], 0));
        assert_eq!((c.shapes[1].kind, c.shapes[1].parts.len(), c.shapes[1].feature), (Kind::Line, 2, 2));
        assert!(c.props[0].contains(r#""name":"a""#));
        // 日付変更線をまたぐ輪は続けて書き、穴も同じ周に在る
        let a = &c.shapes[2].parts;
        assert_eq!((a[0][1][0], a[1][0][0]), (181.0, 180.5));
        // 1 行に 1 つ・形だけ
        assert_eq!(read(b"{\"type\":\"Point\",\"coordinates\":[1,2]}\n{\"type\":\"Point\",\"coordinates\":[3,4]}\n").unwrap().shapes.len(), 2);
    }
    #[test]
    fn what_is_not_a_map_is_refused() {
        for b in [&b""[..], b"{}", b"{\"a\":", b"hello, world", b"\x89PNG\r\n\x1a\n0000", br#"{"type":"Point","coordinates":[-12000,35000]}"#] {
            assert!(read(b).is_err(), "{:?}", String::from_utf8_lossy(b));
        }
    }
    /// 本物の GeoPBF。切れた物でも止まらずに断る
    #[test]
    fn real_geopbf() {
        let b = std::fs::read(format!("{}/../../v3/public/pages/clock-zones.geopbf", env!("CARGO_MANIFEST_DIR"))).unwrap();
        let c = read(&b).unwrap();
        println!("{} features, {} shapes, {}", c.props.len(), c.shapes.len(), c.props[0]);
        assert!(c.props.len() > 10 && c.shapes.iter().all(|s| s.kind == Kind::Area));
        let raw = if b[0] == 0x1f { gunzip(&b).unwrap() } else { b };
        for n in [1, 10, raw.len() / 2, raw.len() - 1] {
            assert!(read(&raw[..n]).is_err(), "{n}");
        }
    }
    #[test]
    fn dates() {
        assert_eq!(date(0), "1970-01-01T00:00:00Z");
        assert_eq!(date(1_709_210_096), "2024-02-29T12:34:56Z");
        assert_eq!(date(-1), "1969-12-31T23:59:59Z");
    }
}
