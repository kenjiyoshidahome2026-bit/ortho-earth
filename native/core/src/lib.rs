//! Ortho Earth V3 の描画の芯（Android・iPhone 共通）。シェーダーとタイルは Web 版と同じ物を使う。
pub mod bundle;
pub mod camera;
pub mod data;
pub mod gpu;
pub mod ground;
pub mod hpxd;
pub mod lines;
pub mod math;
pub mod style;
pub mod tiles;

use camera::{Camera, View, meters_per_pixel};
use data::{Data, Sources};
use gpu::{Gpu, Item};
use std::sync::Arc;
use tiles::{Stats, Tiles, last_zoom};

pub struct Options {
    /// 画面の目盛り 1 つが何画素か
    pub dpr: f64,
    pub workers: usize,
    /// GPU に置いてよいタイルの大きさ（バイト）
    pub budget: u64,
    /// 注視点より遠い所を粗くする強さ（0＝しない）
    pub far: f64,
}
/// Web 版の低スペックモードと同じ強さ
pub const FAR: f64 = 0.7;
/// 地球儀 1 つ。描く先（画面か絵）は呼ぶ側が持つ
pub struct Globe {
    pub camera: Camera,
    pub gpu: Gpu,
    tiles: Tiles,
    dpr: f64,
    pub attribution: Vec<String>,
    pub problems: Vec<String>,
    /// 指で動かしている間は、注視点の高さを変えない
    pub held: bool,
}
impl Globe {
    /// arrived＝タイルが届いた＝もう 1 コマ描いてほしい時に、別の糸から呼ぶ
    pub fn new(gpu: Gpu, sources: &Sources, view: View, o: Options, arrived: Arc<dyn Fn() + Send + Sync>) -> bundle::Res<Globe> {
        let data = Data::open(sources)?;
        let (attribution, problems) = (data.attribution.clone(), data.problems.clone());
        let tiles = Tiles::new(Arc::new(data), o.dpr, o.workers, o.budget, o.far, arrived);
        Ok(Globe { camera: Camera::new(view), gpu, tiles, dpr: o.dpr, attribution, problems, held: false })
    }
    /// 1 コマを描く。続けてもう 1 コマ要るなら true（届いた物が残っている時）
    pub fn frame(&mut self, to: &wgpu::TextureView, size: (u32, u32)) -> bool {
        let more = self.tiles.land(&self.gpu);
        (self.camera.w, self.camera.h) = (size.0 as f64 / self.dpr, size.1 as f64 / self.dpr);
        if !self.held {
            let t = &self.tiles;
            self.camera.settle(|lon, lat| t.height_at(lon, lat));
        }
        let eye = self.camera.eye();
        let (lon, lat, h) = math::to_lon_lat(eye.pos);
        let clearance = (h - self.tiles.height_at(lon, lat)).max(1.0);
        let picked = self.tiles.pick(&eye, self.camera.view.zoom, clearance);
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
                Item { mesh: self.tiles.mesh(id), center: id.center(), rank, zooms }
            })
            .collect();
        self.gpu.draw(to, size, &eye, &items, clearance, last_zoom(style::style().green_order - 1, self.dpr));
        more
    }
    pub fn stats(&self) -> &Stats {
        &self.tiles.stats
    }
}
