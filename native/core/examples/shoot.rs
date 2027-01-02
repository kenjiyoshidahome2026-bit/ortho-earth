//! 画面の無い所で 1 枚描いて PNG にする。
//! cargo run --example shoot -- 束のフォルダ 出力.png z/lat/lon/pitch/bearing [幅x高さ] [dpr] [lean 0/1] [道 0〜5] [遠くを粗く 0〜] [余白を詰める 0/1] [遠くの道を細く 0〜] [描く建物の高さの下限 px・0＝無し] [三角形の上限] [地名の言語・-＝出さない] [字のフォント.ttf]
use ortho_core::labels::{Ink, Inked};
use ortho_core::{Globe, Options, camera::View, data::Sources, gpu};
use std::sync::Arc;
use std::time::{Duration, Instant};
use wgpu::*;

/// 試すための字：フォントの輪郭を tiny-skia で塗る（端末では、端末の機能で書く）
struct Font(Vec<u8>);
impl Ink for Font {
    fn draw(&self, text: &str, px: f32, _bold: bool, halo: f32) -> Option<Inked> {
        use tiny_skia::{FillRule, Mask, PathBuilder, Stroke, Transform};
        struct Pen(PathBuilder, f32, f32, f32);
        impl ttf_parser::OutlineBuilder for Pen {
            fn move_to(&mut self, x: f32, y: f32) { self.0.move_to(self.1 + x * self.3, self.2 - y * self.3) }
            fn line_to(&mut self, x: f32, y: f32) { self.0.line_to(self.1 + x * self.3, self.2 - y * self.3) }
            fn quad_to(&mut self, a: f32, b: f32, x: f32, y: f32) { let (o, t, k) = (self.1, self.2, self.3); self.0.quad_to(o + a * k, t - b * k, o + x * k, t - y * k) }
            fn curve_to(&mut self, a: f32, b: f32, c: f32, d: f32, x: f32, y: f32) { let (o, t, k) = (self.1, self.2, self.3); self.0.cubic_to(o + a * k, t - b * k, o + c * k, t - d * k, o + x * k, t - y * k) }
            fn close(&mut self) { self.0.close() }
        }
        let face = ttf_parser::Face::parse(&self.0, 0).ok()?;
        let k = px / face.units_per_em() as f32;
        let glyphs = |l: &str| l.chars().filter_map(|c| face.glyph_index(c)).map(|g| (g, face.glyph_hor_advance(g).unwrap_or(0) as f32 * k)).collect::<Vec<_>>();
        let rows: Vec<_> = text.lines().map(glyphs).collect();
        let wide = |r: &Vec<(ttf_parser::GlyphId, f32)>| r.iter().map(|g| g.1).sum::<f32>();
        let width = rows.iter().map(wide).fold(0.0, f32::max);
        let (w, h) = ((width + halo + 4.0).ceil() as u32, (px * (1.4 + 1.2 * (rows.len() - 1) as f32) + halo + 2.0).ceil() as u32);
        let mut pen = Pen(PathBuilder::new(), 0.0, 0.0, k);
        for (i, r) in rows.iter().enumerate() {
            pen.1 = (w as f32 - wide(r)) / 2.0;
            pen.2 = h as f32 / 2.0 + px * (0.36 + 1.2 * (i as f32 - (rows.len() - 1) as f32 / 2.0));
            for (g, a) in r {
                face.outline_glyph(*g, &mut pen);
                pen.1 += a;
            }
        }
        let path = pen.0.finish()?;
        let (mut fill, mut edge) = (Mask::new(w, h)?, Mask::new(w, h)?);
        fill.fill_path(&path, FillRule::Winding, true, Transform::identity());
        if halo > 0.0 {
            let line = path.stroke(&Stroke { width: halo, line_join: tiny_skia::LineJoin::Round, ..Default::default() }, 1.0)?;
            edge.fill_path(&line, FillRule::Winding, true, Transform::identity());
        }
        Some(Inked { w, h, width, data: fill.data().iter().zip(edge.data()).flat_map(|(a, b)| [*a, *b]).collect() })
    }
}

const ROADS: [gpu::Roads; 7] = [gpu::Roads::Off, gpu::Roads::Copies, gpu::Roads::Pulled, gpu::Roads::Unpainted, gpu::Roads::Plain, gpu::Roads::Baked, gpu::Roads::Painted];
fn main() {
    let arg: Vec<String> = std::env::args().skip(1).collect();
    let at = |i: usize, or: &str| arg.get(i).cloned().unwrap_or_else(|| or.to_string());
    let nums = |s: String, by: char| -> Vec<f64> { s.split(by).map(|n| n.parse().expect("a number")).collect() };
    let (root, out) = (at(0, "../v3/public/demo"), at(1, "shot.png"));
    let v = nums(at(2, "3/35.68/139.77/0/0"), '/');
    let size = nums(at(3, "1200x900"), 'x');
    let (w, h, dpr) = (size[0] as u32, size[1] as u32, nums(at(4, "1"), 'x')[0]);

    let instance = Instance::new(InstanceDescriptor::new_without_display_handle_from_env());
    let adapter = pollster::block_on(instance.request_adapter(&Default::default())).expect("a GPU");
    let wants = DeviceDescriptor { required_features: gpu::features(&adapter), ..Default::default() };
    let (device, queue) = pollster::block_on(adapter.request_device(&wants)).expect("a device");
    let format = TextureFormat::Rgba8Unorm;
    let target = device.create_texture(&TextureDescriptor {
        label: None,
        size: Extent3d { width: w, height: h, depth_or_array_layers: 1 },
        mip_level_count: 1,
        sample_count: 1,
        dimension: TextureDimension::D2,
        format,
        usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::COPY_SRC,
        view_formats: &[],
        texture_binding_view_dimension: None,
    });
    let view = target.create_view(&Default::default());
    let here = |name: &str| {
        let d = format!("{root}/{name}");
        (d.starts_with("http") || std::path::Path::new(&d).exists()).then_some(d)
    };
    let sources = Sources { map: here("map").expect("a map bundle"), patch: None, dem: here("dem"), world: here("world"), coast: here("coast"), buildings: here("buildings").into_iter().collect(), places: here("places"), words: here("places/words"), satellite: here("satellite"), keep: None };
    let start = View { zoom: v[0], lat: v[1], lon: v[2], pitch: v[3], bearing: v[4] };
    let o = Options { dpr, workers: 4, budget: 512 << 20, far: nums(at(7, "0.7"), 'x')[0], small: nums(at(10, "4"), 'x')[0], most: nums(at(11, "400000"), 'x')[0] as u32, bake: ROADS[at(6, "5").parse::<usize>().unwrap()].bake(), signs: std::env::var("SIGNS").is_ok() };
    let font = at(13, "/usr/share/fonts/opentype/ipafont-gothic/ipag.ttf");
    let names = (at(12, "ja") != "-").then(|| (at(12, "ja"), Box::new(Font(std::fs::read(font).expect("a font"))) as Box<dyn Ink>));
    let mut globe = Globe::new(gpu::Gpu::new(device.clone(), queue.clone(), format, gpu::Tune { trim: at(8, "1") == "1", thin: at(9, "2").parse().unwrap(), lean: at(5, "1") == "1", roads: ROADS[at(6, "5").parse::<usize>().unwrap()], ..Default::default() }), &sources, start, o, names, Arc::new(|| {})).expect("the bundles");
    globe.problems.iter().for_each(|p| eprintln!("{p}"));
    // SUN=1970 年からの秒：太陽光と影
    globe.sunlight = std::env::var("SUN").ok().map(|t| ortho_core::When::At(t.parse().expect("seconds")));
    // HERE=経度/緯度/誤差/向き：現在地の印と、そこへ歩いて来た跡を出す
    if let Ok(h) = std::env::var("HERE") {
        use ortho_core::here::Fix;
        let n = nums(h, '/');
        let past = Instant::now() - Duration::from_secs(2);
        globe.here.track.record(true);
        for i in (0..400).rev() {
            let (k, turn) = (i as f64 * 4e-5, (i as f64 * 0.05).sin() * 1.5e-3);
            globe.here.put(Some(Fix { lon: n[0] - k + turn, lat: n[1] + k * 0.5 - turn * 0.6, accuracy: if i == 0 { n[2] } else { 5.0 }, time: 0.0 }), past);
        }
        globe.here.head(n.get(3).copied());
    }
    // LAY=ファイル[|見せ方の JSON]（; で区切って重ねる）・TAP=x/y（画面の目盛り px）：選んだ印まで見る
    for (i, l) in std::env::var("LAY").iter().flat_map(|l| l.split(';')).enumerate() {
        let (file, style) = l.split_once('|').unwrap_or((l, ""));
        let t = Instant::now();
        globe.overlays.put(&i.to_string(), ortho_core::overlay::Input::File(file.into()), style);
        while globe.overlays.list().contains("reading") {
            globe.overlays.land();
            std::thread::sleep(Duration::from_millis(1));
        }
        eprintln!("{} {:.2?}", globe.overlays.list(), t.elapsed());
    }
    let mut tap = std::env::var("TAP").ok().map(|t| nums(t, '/'));
    let t = Instant::now();
    loop {
        let dawning = globe.gpu.dawning();
        let more = globe.frame(&view, (w, h));
        device.poll(PollType::wait_indefinitely()).unwrap();
        let s = globe.stats();
        let soon = dawning || globe.gpu.dawning() || globe.next.is_some_and(|n| n < Duration::from_secs(1));
        if (!more && !soon && s.missing == 0 && s.loading == 0 && globe.town_stats().missing == 0 && globe.named()) || t.elapsed() > Duration::from_secs(60) {
            let Some(at) = tap.take() else { break };
            globe.tap(at[0], at[1]);
            let hit = loop {
                if let Some(t) = globe.chosen.take() { break t }
                std::thread::sleep(Duration::from_millis(1));
            };
            eprintln!("{:?}", hit.feature);
            globe.choose(hit.feature.map(|f| (f.layer, f.index)));
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    // SPIN=1：ゆっくり回して、地名を並べる時間（ms）の中央値と 95% を見る
    if std::env::var("SPIN").is_ok() {
        let mut ms = vec![];
        for i in 0..std::env::var("SPIN").unwrap().parse().unwrap_or(150).max(150) {
            globe.look(View { bearing: v[4] + i as f64 * 0.3, ..start });
            globe.frame(&view, (w, h));
            device.poll(PollType::wait_indefinitely()).unwrap();
            ms.push(globe.label_stats().ms);
        }
        ms.sort_by(f64::total_cmp);
        eprintln!("names_ms p50 {:.2} p95 {:.2}", ms[ms.len() / 2], ms[ms.len() * 95 / 100]);
    }
    eprintln!("{:?} {:?} {:?} roads {:?} {:.2?}", globe.stats(), globe.town_stats(), globe.label_stats(), globe.gpu.load, t.elapsed());

    let row = (w * 4).next_multiple_of(256);
    let buf = device.create_buffer(&BufferDescriptor { label: None, size: (row * h) as u64, usage: BufferUsages::COPY_DST | BufferUsages::MAP_READ, mapped_at_creation: false });
    let mut enc = device.create_command_encoder(&Default::default());
    enc.copy_texture_to_buffer(
        target.as_image_copy(),
        TexelCopyBufferInfo { buffer: &buf, layout: TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(row), rows_per_image: None } },
        target.size(),
    );
    queue.submit([enc.finish()]);
    buf.slice(..).map_async(MapMode::Read, |r| r.unwrap());
    device.poll(PollType::wait_indefinitely()).unwrap();
    let data = buf.slice(..).get_mapped_range().unwrap();
    let px: Vec<u8> = data.chunks(row as usize).flat_map(|r| r[..w as usize * 4].to_vec()).collect();
    let mut png = png::Encoder::new(std::fs::File::create(&out).unwrap(), w, h);
    png.set_color(png::ColorType::Rgba);
    png.write_header().unwrap().write_image_data(&px).unwrap();
}
