//! 押した所：地面の点と、そこに見えている建物（v3/src/pick.ts と同じ考え）。押さない限り、何も持たず何も計算しない。
use crate::buildings::{Rule, UNIT, raise};
use crate::camera::Eye;
use crate::data::Data;
use crate::gpu::Corner2;
use crate::here::Pen;
use crate::math::*;
use crate::overlay::Hit;
use std::collections::HashSet;
use std::sync::{Arc, Mutex};

/// 選んだ棟
#[derive(Clone, Debug, PartialEq)]
pub struct Building {
    /// 地面から屋根の上まで（m）。束に高さが無ければ None
    pub height: Option<f64>,
    /// 束が持つ属性
    pub props: Vec<(String, String)>,
    /// 立てた形の三角形
    shape: Vec<[V3; 3]>,
}
/// 押した答え
#[derive(Clone, Debug, PartialEq)]
pub struct Tap {
    /// 経度・緯度・高さ。空を押したら None
    pub place: Option<(f64, f64, f64)>,
    pub building: Option<Building>,
    /// 重ねたデータの地物
    pub feature: Option<Hit>,
}
#[derive(Default)]
struct Slot {
    asked: u64,
    answer: Option<Tap>,
}
/// 選んでいる棟と、探している糸からの答え
#[derive(Default)]
pub struct Chosen {
    slot: Arc<Mutex<Slot>>,
    pub building: Option<Building>,
}
const TINT: [u8; 3] = [26, 115, 232];

/// 目からの向き dir が地面に当たる所：距離と点。山の手前で止まるよう、少しずつ進めて探す
pub fn land(eye: &Eye, dir: V3, ground: impl Fn(f64, f64) -> f64) -> Option<(f64, V3)> {
    let over = |t: f64| {
        let (lon, lat, h) = to_lon_lat(along(eye.pos, dir, t));
        h - ground(lon, lat)
    };
    // 地面が在りうる高さの間だけを見る（海溝の底から、一番高い山まで）
    let from = if eye.alt > 9000.0 { ray_ellipsoid(eye.pos, dir, 9000.0)? } else { 0.0 };
    let to = ray_ellipsoid(eye.pos, dir, -500.0).unwrap_or(from + 4e5).min(from + 4e5);
    let (mut a, n) = (from, 256);
    for i in 1..=n {
        // 手前ほど細かく
        let b = from + (to - from) * (i as f64 / n as f64).powi(2);
        if over(b) <= 0.0 {
            let (mut lo, mut hi) = (a, b);
            for _ in 0..30 {
                let m = (lo + hi) / 2.0;
                if over(m) > 0.0 { lo = m } else { hi = m }
            }
            return Some((hi, along(eye.pos, dir, hi)));
        }
        a = b;
    }
    None
}
/// 半直線と三角形（表裏を問わない）
fn hit(o: V3, d: V3, [a, b, c]: [V3; 3]) -> Option<f64> {
    let (e, f) = (sub(b, a), sub(c, a));
    let p = cross(d, f);
    let det = dot(e, p);
    if det.abs() < 1e-9 {
        return None;
    }
    let s = sub(o, a);
    let u = dot(s, p) / det;
    let q = cross(s, e);
    let v = dot(d, q) / det;
    let t = dot(f, q) / det;
    (u >= 0.0 && v >= 0.0 && u + v <= 1.0 && t > 0.0).then_some(t)
}
/// 目からの向き dir が、far（m）までに初めて当たる棟。order＝建物の段
fn find(data: &Data, eye: V3, dir: V3, far: f64, order: u32, rule: &Rule) -> Option<Building> {
    // 棟が在りうる高さより下を通る間の、タイル
    let high = to_lon_lat(eye).2;
    let low = to_lon_lat(along(eye, dir, far)).2;
    let from = if high > low + 1000.0 { ray_ellipsoid(eye, dir, low + 1000.0).unwrap_or(0.0) } else { 0.0 };
    let step = tile_side(order) / 8.0;
    let (mut seen, mut best) = (HashSet::new(), None::<(f64, Building)>);
    let mut t = from;
    while t < far + step {
        let (lon, lat, _) = to_lon_lat(along(eye, dir, t.min(far)));
        let (face, x, y) = lon_lat_to_xyf(lon, lat);
        let n = (1u64 << order) as f64;
        let id = Id::of(order, face, ((x * n) as u32).min((1 << order) - 1), ((y * n) as u32).min((1 << order) - 1));
        if seen.insert(id) {
            // 手前のタイルで当たったら、その先は見ない（棟はタイルの縁を少しはみ出す）
            if best.as_ref().is_some_and(|b| b.0 < t - step * 2.0) {
                break;
            }
            let until = best.as_ref().map_or(far, |b| b.0);
            match within(data, id, eye, dir, until, rule) {
                Ok(Some(b)) => best = Some(b),
                Ok(None) => {}
                Err(e) => log::warn!("pick: {e}"),
            }
        }
        t += step;
    }
    best.map(|b| b.1)
}
fn within(data: &Data, id: Id, eye: V3, dir: V3, far: f64, rule: &Rule) -> crate::bundle::Res<Option<(f64, Building)>> {
    let Some(blocks) = data.blocks(id, true, true)? else { return Ok(None) };
    let mut spans: Vec<(usize, usize)> = vec![];
    let Some(town) = raise(&blocks, &data.heights(id)?, id, 0.0, &mut |i, first| spans.push((i, first))) else { return Ok(None) };
    let (center, o) = (id.center(), sub(eye, id.center()));
    let at = |i: u32| town.corners[i as usize].at;
    let point = |i: u32| [0, 1, 2].map(|k| at(i)[k] as f64 * UNIT);
    let shape = |k: usize| {
        let to = spans.get(k + 1).map_or(town.indices.len(), |s| s.1);
        town.indices[spans[k].1..to].chunks_exact(3).map(|t| [0, 1, 2].map(|j| point(t[j])))
    };
    let mut best: Option<(f64, usize)> = None;
    for (k, s) in spans.iter().enumerate() {
        let Some(&first) = town.indices.get(s.1) else { continue };
        let corner = &town.corners[first as usize];
        // 絵に出ていない低い棟は、選ばない
        if corner.tall < rule.least(len(sub(point(first), o)) as f32) {
            continue;
        }
        for t in shape(k).filter_map(|t| hit(o, dir, t)) {
            if t < best.map_or(far, |b| b.0) {
                best = Some((t, k));
            }
        }
    }
    Ok(best.map(|(t, k)| {
        let (height, props) = match blocks.prisms.get(spans[k].0) {
            Some(p) => (p.known.then_some(p.top as f64), p.props.clone()),
            None => {
                let m = &blocks.meshes[spans[k].0 - blocks.prisms.len()];
                (Some(m.z.iter().fold(0.0f32, |a, &b| a.max(b)) as f64), m.props.clone())
            }
        };
        (t, Building { height, props, shape: shape(k).map(|t| t.map(|p| along(center, p, 1.0))).collect() })
    }))
}
impl Chosen {
    /// 探し始める。land＝地面に当たった距離と点・town＝建物の段と、絵に出す棟の決まり
    pub fn seek(&mut self, data: Arc<Data>, eye: &Eye, dir: V3, land: Option<(f64, V3)>, town: Option<(u32, Rule)>, laid: Option<impl FnOnce() -> Option<Hit> + Send + 'static>, arrived: Arc<dyn Fn() + Send + Sync>) {
        let place = land.map(|l| to_lon_lat(l.1));
        let slot = self.slot.clone();
        let mine = {
            let mut s = slot.lock().unwrap();
            s.asked += 1;
            s.answer = None;
            s.asked
        };
        let (eye, far) = (eye.pos, land.map_or(2e4, |l| l.0 + 5.0)); // 足形は地面と数 m ずれる
        let work = move || {
            let look = || town.and_then(|(order, rule)| find(&data, eye, dir, far, order, &rule));
            let building = std::panic::catch_unwind(std::panic::AssertUnwindSafe(look)).unwrap_or(None);
            let feature = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| laid.and_then(|f| f()))).unwrap_or(None);
            let mut s = slot.lock().unwrap();
            // 待つ間に別の所を押していたら、捨てる
            if s.asked == mine {
                s.answer = Some(Tap { place, building, feature });
                drop(s);
                arrived();
            }
        };
        if let Err(e) = std::thread::Builder::new().name("pick".into()).spawn(work) {
            log::warn!("pick: {e}");
        }
    }
    /// 届いた答えを 1 度だけ渡し、その棟に印を付ける
    pub fn take(&mut self) -> Option<Tap> {
        let t = self.slot.lock().unwrap().answer.take()?;
        self.building = t.building.clone();
        Some(t)
    }
    pub fn draw(&self, eye: &Eye) -> Vec<Corner2> {
        let Some(b) = &self.building else { return vec![] };
        let mut p = Pen::new(eye);
        for t in &b.shape {
            p.fan(t[0], &t[1..], [(TINT, 110), (TINT, 110)]);
        }
        p.under
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::camera::{Camera, View};
    use crate::data::Sources;
    /// 真上から棟を押すと、その高さと形が返る。道の上では何も返らない
    #[test]
    fn a_tap_finds_the_building_under_it() {
        let demo = format!("{}/../../v3/public/demo", env!("CARGO_MANIFEST_DIR"));
        let data = Arc::new(Data::open(&Sources { map: format!("{demo}/map"), buildings: vec![format!("{demo}/buildings")], ..Default::default() }).unwrap());
        let order = data.block_order().unwrap();
        let mut c = Camera::new(View { lon: 139.767, lat: 35.681, zoom: 16.0, pitch: 50.0, bearing: 20.0 });
        (c.w, c.h) = (800.0, 800.0);
        let eye = c.eye();
        let rule = Rule::new(&eye, 16.0, 50.0, 4.0);
        let (mut hits, mut tall, mut told) = (0, 0.0f64, 0);
        for (x, y) in (0..8).flat_map(|i| (0..8).map(move |j| (i as f64 * 100.0 + 50.0, j as f64 * 90.0 + 60.0))) {
            let dir = eye.ray(x, y);
            let l = land(&eye, dir, |_, _| 0.0).unwrap();
            let Some(b) = find(&data, eye.pos, dir, l.0, order, &rule) else { continue };
            hits += 1;
            tall = tall.max(b.height.unwrap_or(0.0));
            told += !b.props.is_empty() as i32;
            assert!(b.shape.iter().any(|t| hit(eye.pos, dir, *t).is_some()));
        }
        assert!((10..64).contains(&hits) && tall > 10.0 && told > 0, "{hits} {tall} {told}");
    }
    #[test]
    fn the_ground_is_hit_at_its_height() {
        let mut c = Camera::new(View { lon: 138.727, lat: 35.361, zoom: 12.0, pitch: 60.0, bearing: 0.0 });
        (c.w, c.h) = (800.0, 800.0);
        let eye = c.eye();
        let (_, p) = land(&eye, eye.ray(400.0, 500.0), |_, _| 1200.0).unwrap();
        assert!((to_lon_lat(p).2 - 1200.0).abs() < 1.0);
        // 空
        assert!(land(&eye, eye.ray(400.0, -3000.0), |_, _| 0.0).is_none());
    }
}
