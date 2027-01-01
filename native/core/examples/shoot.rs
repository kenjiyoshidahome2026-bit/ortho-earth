//! 画面の無い所で 1 枚描いて PNG にする。
//! cargo run --example shoot -- 束のフォルダ 出力.png z/lat/lon/pitch/bearing [幅x高さ] [dpr] [lean 0/1] [道 0〜5] [遠くを粗く 0〜] [余白を詰める 0/1] [遠くの道を細く 0〜] [描く建物の高さの下限 px・0＝無し] [三角形の上限]
use ortho_core::{Globe, Options, camera::View, data::Sources, gpu};
use std::sync::Arc;
use std::time::{Duration, Instant};
use wgpu::*;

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
    let sources = Sources { map: here("map").expect("a map bundle"), patch: None, dem: here("dem"), world: here("world"), coast: here("coast"), buildings: here("buildings").into_iter().collect() };
    let start = View { zoom: v[0], lat: v[1], lon: v[2], pitch: v[3], bearing: v[4] };
    let o = Options { dpr, workers: 4, budget: 512 << 20, far: nums(at(7, "0.7"), 'x')[0], small: nums(at(10, "4"), 'x')[0], most: nums(at(11, "400000"), 'x')[0] as u32, bake: at(6, "5") == "5" };
    let mut globe = Globe::new(gpu::Gpu::new(device.clone(), queue.clone(), format, gpu::Tune { trim: at(8, "1") == "1", thin: at(9, "2").parse().unwrap(), lean: at(5, "1") == "1", roads: [gpu::Roads::Off, gpu::Roads::Copies, gpu::Roads::Pulled, gpu::Roads::Unpainted, gpu::Roads::Plain, gpu::Roads::Baked][at(6, "5").parse::<usize>().unwrap()], ..Default::default() }), &sources, start, o, Arc::new(|| {})).expect("the bundles");
    globe.problems.iter().for_each(|p| eprintln!("{p}"));
    let t = Instant::now();
    loop {
        let more = globe.frame(&view, (w, h));
        device.poll(PollType::wait_indefinitely()).unwrap();
        let s = globe.stats();
        if (!more && s.missing == 0 && s.loading == 0 && globe.town_stats().missing == 0) || t.elapsed() > Duration::from_secs(60) {
            break;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    eprintln!("{:?} {:?} roads {:?} {:.2?}", globe.stats(), globe.town_stats(), globe.gpu.load, t.elapsed());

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
