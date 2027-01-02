//! GPU に描く：地面 → 道 → 空（v3/src/gpu.ts から要る所だけ）。シェーダーは Web 版の物をそのまま使う。
use crate::buildings::{Chunk, Corner, Lot, Rule, Town, UNIT};
use crate::camera::{Eye, meters_per_pixel};
use crate::ground::{Bake, Ground, TEX, Vertex, grid_indices};
use crate::labels::Inked;
use crate::lines::Segment;
use crate::math::*;
use crate::style::{Rgb, style};
use crate::sun::{Light, Reach};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use wgpu::util::DeviceExt;
use wgpu::*;

const KIND: u64 = 256;
/// 地面の 1 枚の、GPU に載せた物
pub struct Mesh {
    vertices: Buffer,
    lines: Option<(Buffer, BindGroup)>,
    ranges: Vec<[u32; 2]>,
    group: BindGroup,
    /// 地面の絵と傾きの絵（重ねるデータを貼り替える時に、組み直す）
    views: [TextureView; 3],
    /// 重ねるデータの絵が在るか・その大きさ
    laid: bool,
    skin_bytes: u64,
    pub bytes: u64,
}
/// タイル 1 枚の、重ねるデータの絵
pub struct Skin {
    view: TextureView,
    bytes: u64,
}
/// 描く 1 枚
pub struct Item<'a> {
    pub mesh: &'a Mesh,
    pub center: V3,
    pub r: f64,
    /// 1〜255。大きい順に並べる。大きい物が覆った画素には、小さい物（下敷きの粗い祖先）を描かない
    pub rank: u32,
    /// 画面に出る zoom の幅（道の種類を選ぶ）
    pub zooms: (f64, f64),
    /// 道の線が見えるか
    pub lined: bool,
}
struct Targets {
    size: (u32, u32),
    color: Option<TextureView>,
    depth: TextureView,
}
/// 別の糸から、GPU の上にタイルと建物を作る口＝描く糸は受け取るだけで済む
#[derive(Clone)]
pub struct Loader {
    device: Device,
    line_layout: BindGroupLayout,
    pic_layout: BindGroupLayout,
    sampler: Sampler,
    /// 重ねるデータの絵を読む（斜めの標本を減らす）
    plain: Sampler,
    blank: TextureView,
}
/// 描く前に GPU へ送る、絵の写しの命令
pub type Copies = CommandBuffer;
impl Loader {
    fn buffer(&self, contents: &[u8], usage: BufferUsages) -> Buffer {
        self.device.create_buffer_init(&util::BufferInitDescriptor { label: None, contents, usage })
    }
    /// 絵を作る。段ごとの (1 辺, 中身)。Queue::write_texture は、写し終えるまで描く糸も待たせるので使わない
    fn picture(&self, enc: &mut CommandEncoder, format: TextureFormat, levels: &[(u32, &[u8])]) -> Texture {
        let t = self.device.create_texture(&flat(levels[0].0, levels.len() as u32, format));
        let row = |side: u32| (side * 4).next_multiple_of(COPY_BYTES_PER_ROW_ALIGNMENT);
        let size = levels.iter().map(|l| (row(l.0) * l.0) as u64).sum();
        let from = self.device.create_buffer(&BufferDescriptor { label: None, size, usage: BufferUsages::COPY_SRC, mapped_at_creation: true });
        let mut at = 0;
        for (mip, &(side, data)) in (0..).zip(levels) {
            let (row, n) = (row(side), (row(side) * side) as u64);
            {
                let mut to = from.slice(at..at + n).get_mapped_range_mut().expect("mapped at creation");
                for (r, line) in data.chunks_exact(side as usize * 4).enumerate() {
                    let a = r * row as usize;
                    to.slice(a..a + line.len()).copy_from_slice(line);
                }
            }
            enc.copy_buffer_to_texture(
                TexelCopyBufferInfo { buffer: &from, layout: TexelCopyBufferLayout { offset: at, bytes_per_row: Some(row), rows_per_image: None } },
                TexelCopyTextureInfo { texture: &t, mip_level: mip, origin: Origin3d::ZERO, aspect: TextureAspect::All },
                Extent3d { width: side, height: side, depth_or_array_layers: 1 },
            );
            at += n;
        }
        from.unmap();
        t
    }
    /// 重ねるデータの絵
    pub fn skin(&self, levels: &[Vec<u8>]) -> (Skin, Copies) {
        let mut enc = self.device.create_command_encoder(&Default::default());
        let s = self.cover(&mut enc, levels);
        (s, enc.finish())
    }
    fn cover(&self, enc: &mut CommandEncoder, levels: &[Vec<u8>]) -> Skin {
        let all: Vec<(u32, &[u8])> = (0..).zip(levels).map(|(i, l)| (TEX as u32 >> i, l.as_slice())).collect();
        Skin { view: self.picture(enc, TextureFormat::Rgba8Unorm, &all).create_view(&Default::default()), bytes: levels.iter().map(|l| l.len() as u64).sum() }
    }
    /// skin＝重ねるデータの絵
    pub fn ground(&self, g: &Ground, skin: Option<&[Vec<u8>]>) -> (Mesh, Copies) {
        let d = &self.device;
        let usage = BufferUsages::VERTEX | BufferUsages::STORAGE;
        let vertices = self.buffer(bytemuck::cast_slice(&g.vertices), usage);
        let lines = (!g.lines.segments.is_empty()).then(|| {
            let b = self.buffer(bytemuck::cast_slice(&g.lines.segments), usage);
            let group = bind(d, &self.line_layout, &[b.as_entire_binding()]);
            (b, group)
        });
        let mut enc = d.create_command_encoder(&Default::default());
        let levels: Vec<(u32, &[u8])> = (0..).zip(&g.picture).map(|(i, l)| (TEX as u32 >> i, l.as_slice())).collect();
        let picture = self.picture(&mut enc, TextureFormat::Rgba8Unorm, &levels);
        let slope = self.picture(&mut enc, TextureFormat::Rg16Float, &[(g.slope.0 as u32, bytemuck::cast_slice(&g.slope.1))]);
        let view = |t: &Texture| t.create_view(&Default::default());
        let (a, b) = (view(&picture), view(&slope));
        let skin = skin.map(|s| self.cover(&mut enc, s));
        let photo = g.photo.as_ref().map(|p| self.cover(&mut enc, p));
        let views = [a, b, photo.as_ref().map_or(&self.blank, |p| &p.view).clone()];
        let group = self.group(&views, skin.as_ref());
        let bytes = (TEX * TEX * 4 * 4 / 3 + g.slope.1.len() * 2) as u64 + vertices.size() + lines.as_ref().map_or(0, |l| l.0.size()) + photo.map_or(0, |p| p.bytes);
        (Mesh { vertices, lines, ranges: g.lines.ranges.clone(), group, views, laid: skin.is_some(), skin_bytes: skin.as_ref().map_or(0, |s| s.bytes), bytes: bytes + skin.map_or(0, |s| s.bytes) }, enc.finish())
    }
    fn group(&self, [picture, slope, photo]: &[TextureView; 3], skin: Option<&Skin>) -> BindGroup {
        let t = BindingResource::TextureView;
        bind(&self.device, &self.pic_layout, &[t(picture), BindingResource::Sampler(&self.sampler), t(slope), t(photo), t(skin.map_or(&self.blank, |s| &s.view)), BindingResource::Sampler(&self.plain)])
    }
    /// 重ねるデータの絵だけを貼り替える
    pub fn dress(&self, m: &mut Mesh, skin: Option<Skin>) {
        if skin.is_none() && !m.laid {
            return;
        }
        m.group = self.group(&m.views, skin.as_ref());
        m.laid = skin.is_some();
        let n = skin.map_or(0, |s| s.bytes);
        m.bytes = m.bytes - std::mem::replace(&mut m.skin_bytes, n) + n;
    }
    pub fn town(&self, t: Town) -> TownMesh {
        let corners = self.buffer(bytemuck::cast_slice(&t.corners), BufferUsages::VERTEX);
        let indices = self.buffer(bytemuck::cast_slice(&t.indices), BufferUsages::INDEX);
        TownMesh { bytes: corners.size() + indices.size(), corners, indices, chunks: t.chunks }
    }
}
/// GPU の仕事の時間を測る
struct Clock {
    set: QuerySet,
    resolve: Buffer,
    read: Buffer,
    busy: Arc<Mutex<bool>>,
    ns: Arc<AtomicU64>,
    period: f32,
}
pub struct Gpu {
    pub device: Device,
    pub queue: Queue,
    samples: u32,
    /// 縁のなめらかさを切って描く（動いている間だけ）
    pub light: bool,
    roads: Roads,
    thin: f64,
    line_layout: BindGroupLayout,
    quads: Buffer,
    /// 直近のコマの、道の描く命令の数と線分の数
    pub load: (u32, u32),
    depth_format: TextureFormat,
    frame: Buffer,
    frame_group: BindGroup,
    kinds: BindGroup,
    offsets: Buffer,
    grid: Buffer,
    grid_count: u32,
    sampler: Sampler,
    plain: Sampler,
    pic_layout: BindGroupLayout,
    blank: TextureView,
    /// [ふだん, 重ねるデータの在るタイル, 衛星の絵の出る zoom]
    ground: [[RenderPipeline; 2]; 3],
    /// [ふだん, 衛星の絵の出る zoom]
    road: [[RenderPipeline; 2]; 2],
    /// 衛星の絵の濃さ 0〜1
    pub satellite: f64,
    town: [RenderPipeline; 2],
    rule: Buffer,
    rule_group: BindGroup,
    lots: Buffer,
    sky: [RenderPipeline; 2],
    label: [RenderPipeline; 2],
    here: [[RenderPipeline; 2]; 2],
    marks: Buffer,
    sheet: Sheet,
    targets: [Option<Targets>; 2],
    copies: Vec<Copies>,
    clock: Option<Clock>,
    sun_layout: BindGroupLayout,
    linear: Sampler,
    compare: Sampler,
    sunny: Arc<std::sync::OnceLock<Sunny>>,
    /// 太陽光の描き方を作る仕事。1 度だけ
    dawn: Option<Box<dyn FnOnce() -> Sunny + Send>>,
    shade: Option<Shade>,
    /// 今のコマの太陽光。None＝全体を一様に
    light_now: Option<Light>,
}
/// 字の版の 1 升。帯が使い回されると古くなる
#[derive(Clone, Copy, Debug)]
pub struct Cell {
    band: usize,
    age: u32,
    x: u32,
    y: u32,
    pub w: u32,
    pub h: u32,
}
/// 画面に貼る 1 つ：字か、都市の点。初めは画素の座標で作り、描く時に画面の大きさで割る
#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub struct Stamp {
    rect: [f32; 4],
    uv: [f32; 4],
    ink: [u8; 4],
    halo: [u8; 4],
    size: [f32; 4],
    /// 2 / 画面の画素（描く時に入れる）
    scale: [f32; 2],
}
impl Stamp {
    /// at＝真ん中の x・y・幅・高さ（画素）・turn＝回す角度（ラジアン・時計回り）
    pub fn text(c: &Cell, at: [f64; 4], turn: f64, ink: Rgb, halo: (Rgb, f64), alpha: f32) -> Stamp {
        let s = SHEET as f32;
        let [x, y, w, h] = at.map(|v| v as f32);
        let uv = [c.x as f32 / s, c.y as f32 / s, (c.x + c.w) as f32 / s, (c.y + c.h) as f32 / s];
        Stamp { rect: [x, y, turn.cos() as f32, turn.sin() as f32], uv, ink: [ink[0], ink[1], ink[2], 255], halo: [halo.0[0], halo.0[1], halo.0[2], (halo.1 * 255.0) as u8], size: [w, h, 0.0, alpha], scale: [0.0; 2] }
    }
    pub fn disc(x: f64, y: f64, r: f64, c: Rgb, alpha: f32) -> Stamp {
        let (x, y, r) = (x as f32, y as f32, r as f32);
        let e = r * 2.0 + 2.0;
        Stamp { rect: [x, y, 1.0, 0.0], uv: [0.0; 4], ink: [c[0], c[1], c[2], 255], halo: [0; 4], size: [e, e, r, alpha], scale: [0.0; 2] }
    }
}
/// 現在地の面と線の頂点（here.wgsl）
#[repr(C)]
#[derive(Clone, Copy, Debug, bytemuck::Pod, bytemuck::Zeroable)]
pub struct Corner2 {
    pub at: [f32; 3],
    pub local: [f32; 4],
    pub color: [u8; 4],
}
/// 字の版の 1 辺と、帯の高さ（画素）。一杯になったら、使っていない帯から空ける
const SHEET: u32 = 2048;
const BAND: u32 = 256;
#[derive(Default, Clone, Copy)]
struct Band {
    age: u32,
    used: u64,
    x: u32,
    y: u32,
    row: u32,
}
struct Sheet {
    texture: Texture,
    group: BindGroup,
    bands: [Band; (SHEET / BAND) as usize],
    /// 今、詰めている帯
    at: usize,
    clock: u64,
    stamps: Buffer,
}
impl Sheet {
    /// w×h の空きを取る。収まらない大きさか、どの帯も今のコマで使っていれば None
    fn room(&mut self, w: u32, h: u32) -> Option<Cell> {
        if w > SHEET || h > BAND {
            return None;
        }
        let b = &mut self.bands[self.at];
        if b.x + w > SHEET {
            (b.x, b.y, b.row) = (0, b.y + b.row, 0);
        }
        if b.y + h > BAND {
            let (n, old) = self.bands.iter().enumerate().filter(|(i, _)| *i != self.at).min_by_key(|(_, b)| b.used)?;
            let age = old.age + 1;
            self.at = n;
            self.bands[n] = Band { age, used: self.clock, ..Default::default() };
        }
        let b = &mut self.bands[self.at];
        let c = Cell { band: self.at, age: b.age, x: b.x, y: self.at as u32 * BAND + b.y, w, h };
        b.x += w;
        b.row = b.row.max(h);
        b.used = self.clock;
        Some(c)
    }
}
/// GPU に載った建物 1 枚
pub struct TownMesh {
    corners: Buffer,
    indices: Buffer,
    pub chunks: Vec<Chunk>,
    pub bytes: u64,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Roads {
    Off,
    /// 地面の絵に描き込んである。高速道路と境だけは線（Options.bake）
    Baked,
    /// 高速道路と境も、線にせず地面の絵に描き込む
    Painted,
    /// Web 版と同じ：線分 1 本＝4 頂点の複製
    Copies,
    /// 線分を頂点の番号で引く。4 頂点の複製は、スマホの GPU（Mali など）ではまとめて処理できない
    Pulled,
    /// 測る時だけ：頂点の計算はするが、画面の外へ出す＝塗らない
    Unpainted,
    /// 測る時だけ：塗る形は同じで、色は計算しない
    Plain,
}
impl Roads {
    pub fn bake(self) -> Bake {
        match self {
            Roads::Baked => Bake::Most,
            Roads::Painted => Bake::All,
            _ => Bake::Off,
        }
    }
}
/// 1 度に描く線分の数の上限（添字が 16 bit に収まる）
const RUN: u32 = 16384;
/// 頂点の入り口だけを、番号で引く形に替える
fn pulled(code: &str) -> String {
    let code = code.replace(
        "@builtin(vertex_index) i: u32, @location(0) a0: vec3f, @location(1) b0: vec3f, @location(2) run: vec4f,",
        "@builtin(vertex_index) n: u32,",
    );
    let code = code.replace(
        "	let K = KIND.id; let ca = chart(a0",
        "	let i = n & 3u; let s = 10u * (n >> 2u); let a0 = vec3f(S[s], S[s + 1u], S[s + 2u]); let b0 = vec3f(S[s + 3u], S[s + 4u], S[s + 5u]); let run = vec4f(S[s + 6u], S[s + 7u], S[s + 8u], S[s + 9u]);\n	let K = KIND.id; let ca = chart(a0",
    );
    code + "\n@group(2) @binding(0) var<storage, read> S: array<f32>;\n"
}
/// 何が重いかを分けて測るための替え方 [元の文, 替える文]
fn probe(r: Roads) -> Option<[&'static str; 2]> {
    match r {
        Roads::Unpainted => Some(["	return V(pos,", "	pos.x += 1e9;\n	return V(pos,"]),
        Roads::Plain => Some(["fn fs(v: V) -> @location(0) vec4f {", "fn fs(v: V) -> @location(0) vec4f {\n	if (v.uv.x > -1e30) { return vec4f(0.8, 0.7, 0.6, 0.5); }"]),
        _ => None,
    }
}
/// 道の帯の余白：線を横切る向きと進む向きで、画面での縮み方は違う。Web 版はどちらも縮みの逆数（斜めで最大 12 倍）に取る＝奥へ走る道が、透明な画素を何倍も塗る
const TRIM: [[&str; 2]; 2] = [
    [
        "let pad = hw + 1.0 * px / flatness;",
        "let eyeward = normalize(end); let va = dot(eyeward, dir); let vs = dot(eyeward, side);\n	let pad = hw + px * max(sqrt(max(1.0 - va * va, 0.0)) / flatness, 1.0); let tip = hw + px * max(sqrt(max(1.0 - vs * vs, 0.0)) / flatness, 1.0);",
    ],
    ["sign * pad, turn >= 9.0", "sign * tip, turn >= 9.0"],
];
/// 太さが 0 になる端は、画面の外へ飛ばさず、線の上へ畳む＝片方の端だけ消える線分が、くさび形に伸びない。
/// 太さは両端の間でなめらかに変える（点線の刻みだけは、線分ごとに 1 つ）
const TAPER: [[&str; 2]; 6] = [
    ["	let across = ", "	if (w <= 0.01) { pad = 0.0; tip = 0.0; hw = 0.0; }\n	let across = "],
    ["	if (w <= 0.01) { pos = vec4f(2.0, 2.0, 2.0, 1.0); }\n", ""],
    ["@location(2) @interpolate(flat) size: vec2f,", "@location(2) size: vec2f, @location(5) @interpolate(flat) thick: f32,"],
    ["vec2f(hw, len), vec4f(", "vec2f(hw, len), hw, vec4f("],
    ["let period = 2.60 * 2.0 * v.size.x;", "let period = max(2.60 * 2.0 * v.thick, 1e-3);"],
    ["(t - 0.50 * 2.0 * v.size.x)", "(t - 0.50 * 2.0 * v.thick)"],
];
/// 絵の質と速さの加減（測って決めるための物）
#[derive(Clone, Copy, Debug)]
pub struct Tune {
    /// 縁をなめらかにする標本の数（1 か 4）
    pub samples: u32,
    /// 斜めに見た絵をくっきりさせる度合い（1〜16）
    pub aniso: u16,
    /// 今は使わない見せ方をシェーダーから外す
    pub lean: bool,
    pub roads: Roads,
    /// 道の帯の余白を、見える向きに合わせて要る分だけにする（絵は同じ）
    pub trim: bool,
    /// 注視点より遠い道を、どれだけ引いた地図の細さと種類で描くか（0＝Web 版と同じ・1＝距離 2 倍につき、もう 1 段引いた見た目）。
    /// 真上から見た地図の隅が変わらないよう、注視点までの 1.3 倍より遠い所だけ
    /// 測る時だけ：負なら、強さは同じで、絵の道を遠くで溶かす計算を外す
    pub thin: f32,
}
impl Default for Tune {
    fn default() -> Tune {
        Tune { samples: 4, aniso: 8, lean: true, roads: Roads::Pulled, trim: true, thin: 2.0 }
    }
}
/// この芯ではまだ切ってある見せ方（太陽光・平らな地図・他の星・配色テーマ・等高線・衛星の絵・重ねるデータ・灯）の強さ。
/// 0 と決め打ちすると、GPU の翻訳器がその先の計算を全部落とせる
const OFF: [&str; 10] = [
    "F.light.w", "F.chart.w", "F.home.w", "F.skin[0].w", "F.skin[1].w", "F.over.x", "F.more.w", "F.grow.w", "F.veil.z", "F.space.x",
];
/// 答えが変わらない（か、8 bit の色に出ない）所では、重い計算の前に帰る。[元の文, 替える文]
const EARLY: [[&str; 2]; 9] = [
    // 近い地面に霞は無い＝空の色を求めない
    [
        "	return mix(c, sky(normalize(p)), F.tone.w * smoothstep(0.25, 1.0, dist / F.fwd.w));",
        "	let k = F.tone.w * smoothstep(0.25, 1.0, dist / F.fwd.w); if (k <= 0.002) { return c; }\n	return mix(c, sky(normalize(p)), k);",
    ],
    // 平らな所に陰影は無い
    ["let len = length(d);\n	let a =", "let len = length(d); if (len < 2e-3) { return c; }\n	let a ="],
    // 深さの色は zoom 8 まで、標高の色は 13 まで
    ["	let wet = mix(vec3f(1.0), sea(min(h, 0.0)), mix(1.000, 0.000, clamp((z - 5.0) / 3.0, 0.0, 1.0)));", "	var wet = vec3f(1.0); if (z < 8.0) { wet = mix(wet, sea(min(h, 0.0)), 1.0 - clamp((z - 5.0) / 3.0, 0.0, 1.0)); }"],
    ["	let dry = mix(vec3f(1.0), mix(land(h), landNear(h), smoothstep(5.5, 7, z)), mix(0.550, 0.000, clamp((z - 11.0) / 2.0, 0.0, 1.0)));", "	var dry = vec3f(1.0); if (z < 13.0) { dry = landNear(h); if (z < 7.0) { dry = mix(land(h), dry, smoothstep(5.5, 7.0, z)); } dry = mix(vec3f(1.0), dry, mix(0.550, 0.000, clamp((z - 11.0) / 2.0, 0.0, 1.0))); }"],
    ["textureSample(over, smp, v.uv) * 0.0", "vec4f(0.0)"],
    // 衛星の絵だけの所では、地図の色を求めない。絵が写っている所では、まわりの色も、引いた地球の絵も読まない
    ["fn satellite(raw: vec3f, s: vec4f, around: vec4f,", "fn satellite(raw: vec3f, s: vec4f, at: vec4f,"],
    ["textureSampleLevel(photo, smp, v.uv, 4.0), v.h", "vec4f(v.uv, 0.0, 0.0), v.h"],
    ["else { c = tint(raw, v.h, z, slope); }", "else if (sat < 1.0) { c = tint(raw, v.h, z, slope); }"],
    ["	let ice = smoothstep(", "	let seen = smoothstep(0.02, 0.5, s.a) * smoothstep(0.008, 0.02, max(s.r, max(s.g, s.b)));\n	if (seen >= 1.0 && water <= 0.0) { return shade(s.rgb / max(s.a, 1e-3), g); }\n	if (water >= 1.0 && h <= 0.0) { return deep; }\n	let around = textureSampleLevel(photo, smp, at.xy, 4.0);\n	let ice = smoothstep("],
];
/// 街へ寄った画面の中では、太陽の高さはどこも同じ＝光の色は 1 度だけ求めて（sun.rs の Tones）、画素ごとには計算しない
const CALM: [[&str; 2]; 3] = [
    ["fn air(s: f32) -> vec3f { ", "fn air(s: f32) -> vec3f { if (F.ridgeX.w > 0.5) { return F.ridgeX.xyz; } "],
    ["fn shadeTone(s: f32) -> vec3f { ", "fn shadeTone(s: f32) -> vec3f { if (F.ridgeX.w > 0.5) { return F.ridgeY.xyz; } "],
    ["fn beamTone(s: f32) -> vec3f { ", "fn beamTone(s: f32) -> vec3f { if (F.ridgeX.w > 0.5) { return F.ridgeU.xyz; } "],
];
/// 太陽光の地面：空気の色は、画素ごとではなく頂点で求める（ゆっくりしか変わらない）
const HIGH: [[&str; 2]; 5] = [
    ["let a = air(height(p)); return c * mix(", "let a = AIR; return c * mix("],
    ["(1.0 - air(height(p)).g)", "(1.0 - AIR.g)"],
    ["@location(5) lon: f32 };", "@location(5) lon: f32, @location(6) air: vec3f };\nvar<private> AIR: vec3f;"],
    ["select(offset.w, offset.w - 4.0, copy), to.w);", "select(offset.w, offset.w - 4.0, copy), to.w, air(height(p)));"],
    ["	/*TORN*/\n", "	AIR = v.air;\n"],
];
/// 重ねるデータを見せるシェーダーの印
const LAID: &str = "\n// laid\n@group(1) @binding(5) var plain: sampler;\n";
/// 衛星の絵を見せるシェーダーの印
const SEEN: &str = "\n// satellite\n";
/// 太陽光のシェーダーの印・描いてある色に掛ける印
const SUNNY: &str = "\n// sunny\n";
const MULTIPLY: &str = "\n// multiply\n";
/// 影の絵を描き直す間隔（建物が届いた・伸びている間）と、範囲の余り（倍）。広いほど、動かしても描き直しが減り、縁は粗くなる
pub const CAST: std::time::Duration = std::time::Duration::from_millis(250);
const SPARE: f64 = 1.4;
/// 太陽光の時の描き方。使うと決まってから、別の糸で作る＝使わないアプリの始まりを遅くしない
struct Sunny {
    ground: [RenderPipeline; 2],
    road: [RenderPipeline; 2],
    town: [RenderPipeline; 2],
    sky: [RenderPipeline; 2],
    /// 地面と道の上に、影を 1 度だけ掛ける
    shadow: [RenderPipeline; 2],
    /// 影の絵を描く
    cast: RenderPipeline,
    /// 引いた地球の街の灯（正距円筒）
    lamps: TextureView,
    /// 影の絵を描く時の数（影の絵そのものは読まない）
    group: BindGroup,
}
/// 影の絵
struct Shade {
    /// 手前と遠く
    views: [TextureView; 2],
    /// 太陽光の描き方が読む物の組
    group: BindGroup,
    range: Option<Reach>,
    /// 描いてある [範囲, 中身の印, 描いた時]
    drawn: [Option<(crate::sun::Patch, u64, std::time::Instant)>; 2],
}
/// 影の絵に描く棟
pub type Cast<'a> = (usize, Vec<(Lot, &'a TownMesh)>);
fn lean(code: &str) -> String {
    let code = OFF.iter().fold(code.to_string(), |c, o| c.replace(o, "0.0"));
    EARLY.iter().fold(code, |c, [a, b]| c.replace(a, b))
}
/// GPU のメモリを確保する 1 まとまりの大きさ。wgpu の既定（128〜256 MB）では、少し溢れただけで 128 MB 増える
pub const BLOCKS: MemoryHints = MemoryHints::Manual { suballocated_device_memory_block_size: 16 << 20..64 << 20 };
/// この芯が使いたい機能のうち、端末に在る物
pub fn features(a: &Adapter) -> Features {
    a.features() & (Features::DEPTH32FLOAT_STENCIL8 | Features::TIMESTAMP_QUERY)
}
/// 描き方（パイプライン）を作る物。太陽光の分は、使う時に別の糸で作る
#[derive(Clone)]
struct Maker {
    device: Device,
    format: TextureFormat,
    depth_format: TextureFormat,
    samples: u32,
    lean: bool,
}
impl Maker {
    fn pipe(&self, code: &str, layouts: &[Option<&BindGroupLayout>], buffers: &[Option<VertexBufferLayout>], solid: bool, line: Option<PrimitiveTopology>, mark: Option<CompareFunction>) -> [RenderPipeline; 2] {
        let mut code = code.to_string();
        if self.lean {
            if code.contains(LAID) {
                code = code.replace("F.veil.z", "1.0");
            }
            if code.contains(SEEN) {
                code = code.replace("F.grow.w", "F.grow.a"); // 同じ値の別の呼び名＝lean に消されない
            }
            if code.contains(SUNNY) {
                code = CALM.iter().fold(code, |c, [a, b]| c.replace(a, b));
                code = code.replace("F.light.w", "1.0").replace("F.more.w", "F.more.a");
            }
            code = lean(&code);
        }
            if code.contains(LAID) {
                // 重ねたデータの在るタイルが 1 枚も無いコマでは、空の絵を読まない（grow.x は木の育ち＝この芯には無い）
                code = code.replace("let data = textureSample(over, smp, v.uv) * 1.0;", "var data = vec4f(0.0); if (F.grow.x > 0.5) { data = textureSample(over, plain, v.uv); }").replace("textureSample(over, smp, v.uv)", "textureSample(over, plain, v.uv)");
            }
        let module = self.device.create_shader_module(ShaderModuleDescriptor { label: None, source: ShaderSource::Wgsl(code.as_str().into()) });
        let layout = self.device.create_pipeline_layout(&PipelineLayoutDescriptor { label: None, bind_group_layouts: layouts, immediate_size: 0 });
        let face = match (solid, line) {
            _ if mark.is_some() => StencilFaceState::IGNORE, // 現在地と跡はタイルをまたぐ
            // 何かに隠れた画素にも印を付ける＝そこへ下敷きが出ない
            (true, Some(_)) => StencilFaceState::IGNORE, // 建物
            (true, _) => StencilFaceState { compare: CompareFunction::GreaterEqual, pass_op: StencilOperation::Replace, depth_fail_op: StencilOperation::Replace, fail_op: StencilOperation::Keep },
            (_, Some(_)) => StencilFaceState { compare: CompareFunction::Equal, ..StencilFaceState::IGNORE },
            _ => StencilFaceState::IGNORE,
        };
        let over = BlendComponent { src_factor: BlendFactor::SrcAlpha, dst_factor: BlendFactor::OneMinusSrcAlpha, operation: BlendOperation::Add };
        let blend = if code.contains(MULTIPLY) {
            let keep = BlendComponent { src_factor: BlendFactor::Zero, dst_factor: BlendFactor::One, operation: BlendOperation::Add };
            Some(BlendState { color: BlendComponent { src_factor: BlendFactor::Dst, dst_factor: BlendFactor::Zero, operation: BlendOperation::Add }, alpha: keep })
        } else {
            line.filter(|_| !solid).map(|_| BlendState { color: over, alpha: BlendComponent { src_factor: BlendFactor::One, ..over } })
        };
        // [ふだん, 動いている間の軽い方]
        [self.samples, 1].map(|samples| self.device.create_render_pipeline(&RenderPipelineDescriptor {
            label: None,
            layout: Some(&layout),
            vertex: VertexState { module: &module, entry_point: None, compilation_options: Default::default(), buffers },
            primitive: PrimitiveState {
                topology: line.unwrap_or(PrimitiveTopology::TriangleList),
                cull_mode: (solid && line.is_none()).then_some(Face::Back),
                ..Default::default()
            },
            depth_stencil: Some(DepthStencilState {
                format: self.depth_format,
                depth_write_enabled: Some(solid),
                depth_compare: Some(mark.unwrap_or(if solid { CompareFunction::Greater } else { CompareFunction::GreaterEqual })),
                stencil: StencilState { front: face, back: face, read_mask: 255, write_mask: 255 },
                bias: Default::default(),
            }),
            multisample: MultisampleState { count: samples, ..Default::default() },
            fragment: Some(FragmentState {
                module: &module,
                entry_point: None,
                compilation_options: Default::default(),
                targets: &[Some(ColorTargetState {
                    format: self.format,
                    blend,
                    write_mask: ColorWrites::ALL,
                })],
            }),
            multiview_mask: None,
            cache: None,
        }))
    }
}
impl Gpu {
    /// format＝描く先の形（sRGB への変換が付かない物）
    pub fn new(device: Device, queue: Queue, format: TextureFormat, tune: Tune) -> Gpu {
        let samples = tune.samples;
        let depth_format = if device.features().contains(Features::DEPTH32FLOAT_STENCIL8) {
            TextureFormat::Depth32FloatStencil8
        } else {
            TextureFormat::Depth24PlusStencil8
        };
        let uniform = |dynamic: bool, size: u64| BindingType::Buffer {
            ty: BufferBindingType::Uniform,
            has_dynamic_offset: dynamic,
            min_binding_size: BufferSize::new(size),
        };
        let picture = BindingType::Texture { sample_type: TextureSampleType::Float { filterable: true }, view_dimension: TextureViewDimension::D2, multisampled: false };
        let smooth = BindingType::Sampler(SamplerBindingType::Filtering);
        let layout = |entries: &[(ShaderStages, BindingType)]| {
            let entries: Vec<_> = (0..).zip(entries).map(|(binding, &(visibility, ty))| BindGroupLayoutEntry { binding, visibility, ty, count: None }).collect();
            device.create_bind_group_layout(&BindGroupLayoutDescriptor { label: None, entries: &entries })
        };
        let (fs, both) = (ShaderStages::FRAGMENT, ShaderStages::VERTEX_FRAGMENT);
        let frame_layout = layout(&[(both, uniform(false, 592)), (fs, smooth), (fs, picture), (fs, picture)]);
        let depths = BindingType::Texture { sample_type: TextureSampleType::Depth, view_dimension: TextureViewDimension::D2Array, multisampled: false };
        let sun_layout = layout(&[(both, uniform(false, 592)), (fs, smooth), (fs, picture), (fs, picture), (fs, depths), (fs, BindingType::Sampler(SamplerBindingType::Comparison))]);
        let pic_layout = layout(&[(fs, picture), (fs, smooth), (fs, picture), (fs, picture), (fs, picture), (fs, smooth)]);
        let kind_layout = layout(&[(both, uniform(true, 32))]);
        let line_layout = layout(&[(ShaderStages::VERTEX, BindingType::Buffer { ty: BufferBindingType::Storage { read_only: true }, has_dynamic_offset: false, min_binding_size: BufferSize::new(40) })]);

        let attr = |shader_location, offset, format| VertexAttribute { shader_location, offset, format };
        use VertexFormat::{Float32, Float32x3, Float32x4, Unorm16x2};
        let corner = [attr(0, 0, Float32x3), attr(1, 12, Unorm16x2), attr(3, 16, Float32)];
        let place = [attr(2, 0, Float32x4)];
        let segment = [attr(0, 0, Float32x3), attr(1, 12, Float32x3), attr(2, 24, Float32x4)];
        let shift = [attr(3, 0, Float32x4), attr(4, 16, Float32x3)];
        let buffer = |array_stride, step_mode, attributes| Some(VertexBufferLayout { array_stride, step_mode, attributes });
        let maker = Maker { device: device.clone(), format, depth_format, samples, lean: tune.lean };
        let pipe = |code: &str, layouts: &[Option<&BindGroupLayout>], buffers: &[Option<VertexBufferLayout>], solid: bool, line: Option<PrimitiveTopology>, mark: Option<CompareFunction>| maker.pipe(code, layouts, buffers, solid, line, mark);
        use VertexStepMode::{Instance, Vertex as Each};
        let code = include_str!("../shaders/ground.wgsl").replace("F.over.w > 0.0 && ink.a", if tune.thin < 0.0 { "false && ink.a" } else { "F.over.w > 0.0 && ink.a" });
        let sunny_ground = HIGH.iter().fold(code.clone(), |c, [a, b]| c.replace(a, b)) + LAID + SEEN + SUNNY;
        let ground = [code.clone(), code.clone() + LAID, code + LAID + SEEN].map(|code| pipe(
            &code,
            &[Some(&frame_layout), Some(&pic_layout)],
            &[buffer(size_of::<Vertex>() as u64, Each, &corner), buffer(32, Instance, &place)],
            true,
            None,
            None,
        ));
        // offsets の歩幅 0＝1 枚のタイルの線分は、どれも同じ差を読む
        let mut code = include_str!("../shaders/road.wgsl").to_string();
        if tune.trim {
            code = TRIM.iter().fold(code, |c, [a, b]| c.replace(a, b));
        } else {
            code = code.replace(TRIM[0][0], "let pad = hw + 1.0 * px / flatness; let tip = pad;");
        }
        code = code.replace("let hw = ", "var hw = ").replace("let pad = ", "var pad = ").replace("let tip = ", "var tip = ");
        code = TAPER.iter().fold(code, |c, [a, b]| c.replace(a, b));
        let plain_road = code.clone();
        let sunny_road = (tune.roads != Roads::Copies).then(|| pulled(&code) + SEEN + SUNNY);
        let road = [code.clone(), code + SEEN].map(|code| if tune.roads != Roads::Copies {
            let mut code = pulled(&code);
            if let Some([a, b]) = probe(tune.roads) {
                assert!(code.contains(a));
                code = code.replace(a, b);
            }
            let layouts = [Some(&frame_layout), Some(&kind_layout), Some(&line_layout)];
            pipe(&code, &layouts, &[None, buffer(0, Instance, &shift)], false, Some(PrimitiveTopology::TriangleList), None)
        } else {
            let buffers = [buffer(size_of::<Segment>() as u64, Instance, &segment), buffer(0, Instance, &shift)];
            pipe(&code, &[Some(&frame_layout), Some(&kind_layout)], &buffers, false, Some(PrimitiveTopology::TriangleStrip), None)
        });
        let corner = vertex_attr_array![0 => Sint16x4, 1 => Float32];
        let lot = vertex_attr_array![2 => Float32x4, 3 => Float32x4];
        let rule_layout = layout(&[(ShaderStages::VERTEX, uniform(false, 32))]);
        let town = pipe(
            concat!(include_str!("../shaders/common.wgsl"), include_str!("buildings.wgsl"), include_str!("buildings-plain.wgsl")),
            &[Some(&frame_layout), Some(&rule_layout)],
            &[buffer(size_of::<Corner>() as u64, Each, &corner), buffer(32, Instance, &lot)],
            true,
            Some(PrimitiveTopology::TriangleList),
            None,
        );
        let rule = device.create_buffer(&BufferDescriptor { label: None, size: 32, usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST, mapped_at_creation: false });
        let rule_group = bind(&device, &rule_layout, &[rule.as_entire_binding()]);
        let sky = pipe(include_str!("../shaders/sky.wgsl"), &[Some(&frame_layout)], &[], false, None, None);

        let mark = vertex_attr_array![0 => Float32x3, 1 => Float32x4, 2 => Unorm8x4];
        // [見える所, 何かに隠れた所（薄く透かす）]
        let here = [(CompareFunction::GreaterEqual, "return shown(v);"), (CompareFunction::Less, "return behind(v);")].map(|(when, how)| {
            let code = concat!(include_str!("../shaders/common.wgsl"), include_str!("here.wgsl")).replace("return shown(v);", how);
            pipe(&code, &[Some(&frame_layout)], &[buffer(size_of::<Corner2>() as u64, Each, &mark)], false, Some(PrimitiveTopology::TriangleList), Some(when))
        });

        let compare = device.create_sampler(&SamplerDescriptor { compare: Some(CompareFunction::LessEqual), mag_filter: FilterMode::Linear, min_filter: FilterMode::Linear, ..Default::default() });
        let frame = device.create_buffer(&BufferDescriptor { label: None, size: 592, usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST, mapped_at_creation: false });
        let dawn: Box<dyn FnOnce() -> Sunny + Send> = {
            let (maker, queue, sun, pic, kind, line, rule, frame) = (maker.clone(), queue.clone(), sun_layout.clone(), pic_layout.clone(), kind_layout.clone(), line_layout.clone(), rule_layout.clone(), frame.clone());
            Box::new(move || {
                let attr = |shader_location, offset, format| VertexAttribute { shader_location, offset, format };
                let grid = [attr(0, 0, Float32x3), attr(1, 12, Unorm16x2), attr(3, 16, Float32)];
                let (place, shift) = ([attr(2, 0, Float32x4)], [attr(3, 0, Float32x4), attr(4, 16, Float32x3)]);
                let segment = [attr(0, 0, Float32x3), attr(1, 12, Float32x3), attr(2, 24, Float32x4)];
                let buffer = |array_stride, step_mode, attributes| Some(VertexBufferLayout { array_stride, step_mode, attributes });
                let tiles = [buffer(size_of::<Vertex>() as u64, Each, &grid), buffer(32, Instance, &place)];
                let towns = [buffer(size_of::<Corner>() as u64, Each, &corner), buffer(32, Instance, &lot)];
                let list = Some(PrimitiveTopology::TriangleList);
                let common = include_str!("../shaders/common.wgsl");
                let lit = include_str!("../shaders/lit.wgsl");
                let town = [common, lit, include_str!("buildings.wgsl"), include_str!("buildings-sun.wgsl"), include_str!("../shaders/windows.wgsl"), SUNNY].concat();
                let road = match &sunny_road {
                    Some(c) => maker.pipe(c, &[Some(&sun), Some(&kind), Some(&line)], &[None, buffer(0, Instance, &shift)], false, list, None),
                    None => maker.pipe(&(plain_road + SEEN + SUNNY), &[Some(&sun), Some(&kind)], &[buffer(size_of::<Segment>() as u64, Instance, &segment), buffer(0, Instance, &shift)], false, Some(PrimitiveTopology::TriangleStrip), None),
                };
                let d = &maker.device;
                let lamps = crate::data::picture(include_bytes!("../shaders/lamps.webp")).map_or_else(
                    |e| {
                        log::warn!("the city lights: {e}");
                        d.create_texture(&flat(1, 1, TextureFormat::Rgba8Unorm))
                    },
                    |p| {
                        let size = Extent3d { width: p.width(), height: p.height(), depth_or_array_layers: 1 };
                        d.create_texture_with_data(&queue, &TextureDescriptor { size, ..flat(1, 1, TextureFormat::Rgba8Unorm) }, Default::default(), p.data())
                    },
                );
                let alone = d.create_bind_group_layout(&BindGroupLayoutDescriptor { label: None, entries: &[BindGroupLayoutEntry { binding: 0, visibility: ShaderStages::VERTEX, ty: BindingType::Buffer { ty: BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None }, count: None }] });
                let cast = {
                    let module = d.create_shader_module(ShaderModuleDescriptor { label: None, source: ShaderSource::Wgsl([common, include_str!("buildings.wgsl"), include_str!("buildings-cast.wgsl")].concat().into()) });
                    let layout = d.create_pipeline_layout(&PipelineLayoutDescriptor { label: None, bind_group_layouts: &[Some(&alone), Some(&rule), Some(&kind)], immediate_size: 0 });
                    d.create_render_pipeline(&RenderPipelineDescriptor {
                        label: None,
                        layout: Some(&layout),
                        vertex: VertexState { module: &module, entry_point: None, compilation_options: Default::default(), buffers: &towns },
                        primitive: Default::default(),
                        depth_stencil: Some(DepthStencilState { format: TextureFormat::Depth32Float, depth_write_enabled: Some(true), depth_compare: Some(CompareFunction::Less), stencil: Default::default(), bias: Default::default() }),
                        multisample: Default::default(),
                        fragment: None,
                        multiview_mask: None,
                        cache: None,
                    })
                };
                Sunny {
                    ground: maker.pipe(&sunny_ground, &[Some(&sun), Some(&pic)], &tiles, true, None, None),
                    road,
                    town: maker.pipe(&town, &[Some(&sun), Some(&rule)], &towns, true, list, None),
                    sky: maker.pipe(&(include_str!("../shaders/sky.wgsl").to_string() + SUNNY), &[Some(&sun)], &[], false, None, None),
                    shadow: maker.pipe(&[common, lit, include_str!("../shaders/shadow.wgsl"), SUNNY, MULTIPLY].concat(), &[Some(&sun)], &tiles, false, list, None),
                    cast,
                    lamps: lamps.create_view(&Default::default()),
                    group: bind(d, &alone, &[frame.as_entire_binding()]),
                }
            })
        };

        let sheet_layout = layout(&[(fs, picture), (fs, smooth)]);
        let label = {
            let module = device.create_shader_module(ShaderModuleDescriptor { label: None, source: ShaderSource::Wgsl(include_str!("labels.wgsl").into()) });
            let layout = device.create_pipeline_layout(&PipelineLayoutDescriptor { label: None, bind_group_layouts: &[Some(&sheet_layout)], immediate_size: 0 });
            let stamp = vertex_attr_array![0 => Float32x4, 1 => Float32x4, 2 => Unorm8x4, 3 => Unorm8x4, 4 => Float32x4, 5 => Float32x2];
            let over = BlendComponent { src_factor: BlendFactor::SrcAlpha, dst_factor: BlendFactor::OneMinusSrcAlpha, operation: BlendOperation::Add };
            [samples, 1].map(|samples| {
                device.create_render_pipeline(&RenderPipelineDescriptor {
                    label: None,
                    layout: Some(&layout),
                    vertex: VertexState { module: &module, entry_point: None, compilation_options: Default::default(), buffers: &[buffer(size_of::<Stamp>() as u64, Instance, &stamp)] },
                    primitive: PrimitiveState { topology: PrimitiveTopology::TriangleStrip, ..Default::default() },
                    depth_stencil: Some(DepthStencilState { format: depth_format, depth_write_enabled: Some(false), depth_compare: Some(CompareFunction::Always), stencil: Default::default(), bias: Default::default() }),
                    multisample: MultisampleState { count: samples, ..Default::default() },
                    fragment: Some(FragmentState {
                        module: &module,
                        entry_point: None,
                        compilation_options: Default::default(),
                        targets: &[Some(ColorTargetState { format, blend: Some(BlendState { color: over, alpha: BlendComponent { src_factor: BlendFactor::One, ..over } }), write_mask: ColorWrites::ALL })],
                    }),
                    multiview_mask: None,
                    cache: None,
                })
            })
        };

        let blank = device.create_texture_with_data(&queue, &flat(1, 1, TextureFormat::Rgba8Unorm), Default::default(), &[0; 4]).create_view(&Default::default());
        let linear = device.create_sampler(&SamplerDescriptor {
            address_mode_u: AddressMode::Repeat,
            mag_filter: FilterMode::Linear,
            min_filter: FilterMode::Linear,
            ..Default::default()
        });
        let sampler = device.create_sampler(&SamplerDescriptor {
            mag_filter: FilterMode::Linear,
            min_filter: FilterMode::Linear,
            mipmap_filter: MipmapFilterMode::Linear,
            anisotropy_clamp: tune.aniso,
            ..Default::default()
        });
        let plain = device.create_sampler(&SamplerDescriptor { mag_filter: FilterMode::Linear, min_filter: FilterMode::Linear, mipmap_filter: MipmapFilterMode::Linear, anisotropy_clamp: tune.aniso.min(2), ..Default::default() });
        let sheet = {
            let texture = device.create_texture(&flat(SHEET, 1, TextureFormat::Rg8Unorm));
            let group = bind(&device, &sheet_layout, &[BindingResource::TextureView(&texture.create_view(&Default::default())), BindingResource::Sampler(&sampler)]);
            Sheet { texture, group, bands: Default::default(), at: 0, clock: 0, stamps: stamps(&device, 256) }
        };
        let view = BindingResource::TextureView;
        let frame_group = bind(&device, &frame_layout, &[frame.as_entire_binding(), BindingResource::Sampler(&linear), view(&blank), view(&blank)]);
        let kinds: Vec<u8> = (0..style().roads.len() as u32 * 2)
            .flat_map(|i| {
                let mut b = [0u8; KIND as usize];
                b[..8].copy_from_slice(bytemuck::cast_slice(&[i / 2, i % 2]));
                b
            })
            .collect();
        let kinds = device.create_buffer_init(&util::BufferInitDescriptor { label: None, contents: &kinds, usage: BufferUsages::UNIFORM });
        let kinds = bind(&device, &kind_layout, &[BindingResource::Buffer(BufferBinding { buffer: &kinds, offset: 0, size: BufferSize::new(32) })]);
        let grid = grid_indices();
        let grid_count = grid.len() as u32;
        let grid = device.create_buffer_init(&util::BufferInitDescriptor { label: None, contents: bytemuck::cast_slice(&grid), usage: BufferUsages::INDEX });
        // 三角形の並びの順まで、帯（triangle-strip）と同じ＝1 つ目の頂点から取る値（flat）が変わらない
        let quads: Vec<u16> = (0..RUN).flat_map(|q| [0, 1, 2, 1, 3, 2].map(|i| (q * 4 + i) as u16)).collect();
        let quads = device.create_buffer_init(&util::BufferInitDescriptor { label: None, contents: bytemuck::cast_slice(&quads), usage: BufferUsages::INDEX });
        let marks = marks(&device, 64);
        let (offsets, lots) = (offsets(&device, 256), offsets(&device, 64));
        let clock = device.features().contains(Features::TIMESTAMP_QUERY).then(|| {
            let buf = |usage| device.create_buffer(&BufferDescriptor { label: None, size: 16, usage, mapped_at_creation: false });
            Clock {
                set: device.create_query_set(&QuerySetDescriptor { label: None, ty: QueryType::Timestamp, count: 2 }),
                resolve: buf(BufferUsages::QUERY_RESOLVE | BufferUsages::COPY_SRC),
                read: buf(BufferUsages::MAP_READ | BufferUsages::COPY_DST),
                busy: Default::default(),
                ns: Default::default(),
                period: queue.get_timestamp_period(),
            }
        });
        Gpu { device, queue, samples, light: false, roads: tune.roads, thin: tune.thin.abs() as f64, line_layout, quads, load: (0, 0), depth_format, frame, frame_group, kinds, offsets, grid, grid_count, sampler, plain, pic_layout, blank, ground, road, satellite: 0.0, town, label, here, marks, sheet, rule, rule_group, lots, sky, targets: [None, None], copies: vec![], clock, sun_layout, linear, compare, sunny: Default::default(), dawn: Some(dawn), shade: None, light_now: None }
    }
    /// このコマの太陽光を決める。描き方がまだ出来ていなければ、作り始めて false（出来たら ready を呼ぶ）
    pub fn shine(&mut self, light: Option<Light>, ready: &Arc<dyn Fn() + Send + Sync>) -> bool {
        self.light_now = None;
        let Some(light) = light else {
            self.shade = None;
            return false;
        };
        if let Some(make) = self.dawn.take() {
            let (to, ready) = (self.sunny.clone(), ready.clone());
            let work = move || {
                let _ = to.set(make());
                ready();
            };
            std::thread::Builder::new().name("dawn".into()).spawn(move || crate::yielding(work)).expect("a thread");
        }
        if self.sunny.get().is_none() {
            return false;
        }
        self.light_now = Some(light);
        if self.shade.is_none() {
            self.shade = Some(self.shade(1));
        }
        true
    }
    /// 太陽光の描き方を作っている途中か
    pub fn dawning(&self) -> bool {
        self.dawn.is_none() && self.sunny.get().is_none()
    }
    /// 影の絵の置き場を作る
    fn shade(&self, size: u32) -> Shade {
        let t = self.device.create_texture(&TextureDescriptor {
            label: None,
            size: Extent3d { width: size, height: size, depth_or_array_layers: 2 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: TextureDimension::D2,
            format: TextureFormat::Depth32Float,
            usage: TextureUsages::TEXTURE_BINDING | TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
            texture_binding_view_dimension: None,
        });
        let both = t.create_view(&TextureViewDescriptor { dimension: Some(TextureViewDimension::D2Array), ..Default::default() });
        let views = [0, 1].map(|k| t.create_view(&TextureViewDescriptor { dimension: Some(TextureViewDimension::D2), base_array_layer: k, array_layer_count: Some(1), ..Default::default() }));
        let v = BindingResource::TextureView;
        let s = BindingResource::Sampler;
        let group = bind(&self.device, &self.sun_layout, &[self.frame.as_entire_binding(), s(&self.linear), v(self.sunny.get().map_or(&self.blank, |y| &y.lamps)), v(&self.blank), v(&both), s(&self.compare)]);
        Shade { views, group, range: None, drawn: [None, None] }
    }
    /// 影の絵の範囲を決める。towns＝影を落とす物が在る。影が要らなければ None
    pub fn aim(&mut self, eye: &Eye, towns: bool) -> Option<Reach> {
        let light = self.light_now.filter(|l| l.shade > 0.0 && towns);
        let Some(light) = light else {
            self.shade.iter_mut().for_each(|s| s.range = None);
            return None;
        };
        let size = style().shadow.size;
        if self.shade.as_ref().is_none_or(|s| s.views[0].texture().width() != size) {
            self.shade = Some(self.shade(size));
        }
        let s = self.shade.as_mut()?;
        s.range = Some(Reach::new(eye, light.dir, s.range, size as f64, SPARE));
        s.range
    }
    /// 影の絵の 1 枚の、今の細かさ（1 画素が何 m か）
    pub fn grain(r: &Reach, k: usize) -> f64 {
        r.patch(k).map_or(0.0, |p| 2.0 * p.r[0] / style().shadow.size as f64)
    }
    /// 影の絵の k 枚目を描き直すか。Err＝描き直したいが、まだ待つ
    pub fn stale(&mut self, k: usize, sign: u64) -> Result<bool, std::time::Duration> {
        let Some(s) = &mut self.shade else { return Ok(false) };
        let Some(patch) = s.range.and_then(|r| r.patch(k)) else { return Ok(false) };
        let now = std::time::Instant::now();
        if let Some((p, old, at)) = s.drawn[k] && p == patch {
            if old == sign {
                return Ok(false);
            }
            if now - at < CAST {
                return Err(CAST - (now - at));
            }
        }
        s.drawn[k] = Some((patch, sign, now));
        Ok(true)
    }
    /// 直近に測れた、GPU が 1 コマを描いた時間（ms）。測れない端末では 0
    pub fn gpu_ms(&self) -> f64 {
        self.clock.as_ref().map_or(0.0, |c| c.ns.load(Ordering::Relaxed) as f64 / 1e6)
    }
    pub fn loader(&self) -> Loader {
        Loader { device: self.device.clone(), line_layout: self.line_layout.clone(), pic_layout: self.pic_layout.clone(), sampler: self.sampler.clone(), plain: self.plain.clone(), blank: self.blank.clone() }
    }
    /// 1 コマを描く。clearance＝地面から目までの高さ・green＝緑が現れ始める zoom
    /// 道の見た目を決める zoom（シェーダーの F.over.w と同じ式）。at＝その場所の zoom・aim＝注視点の zoom
    pub fn road_zoom(&self, at: f64, aim: f64) -> f64 {
        at - self.thin * (aim - 1.3f64.log2() - at).max(0.0)
    }
    /// この近さ（注視点までの何倍の遠さか）のタイルに、道の線が見えるか。遠くでは薄れて消える（road.wgsl の fade）
    pub fn lines_at(&self, near: f64) -> bool {
        self.thin <= 0.0 || near < 2.3
    }
    /// 絵にした字を版に載せる。載らなければ None
    pub fn stamp(&mut self, i: &Inked) -> Option<Cell> {
        if i.w == 0 || i.h == 0 || i.data.len() != (i.w * i.h * 2) as usize {
            return None;
        }
        let c = self.sheet.room(i.w, i.h)?;
        self.queue.write_texture(
            TexelCopyTextureInfo { texture: &self.sheet.texture, mip_level: 0, origin: Origin3d { x: c.x, y: c.y, z: 0 }, aspect: TextureAspect::All },
            &i.data,
            TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(i.w * 2), rows_per_image: None },
            Extent3d { width: i.w, height: i.h, depth_or_array_layers: 1 },
        );
        Some(c)
    }
    /// まだ版に在るか
    pub fn fresh(&self, c: &Cell) -> bool {
        self.sheet.bands[c.band].age == c.age
    }
    /// このコマで使う
    pub fn touch(&mut self, c: &Cell) {
        self.sheet.bands[c.band].used = self.sheet.clock;
    }
    /// 届いたタイルの絵の写しを、次に描く時に送る
    pub fn queue_copies(&mut self, c: Copies) {
        self.copies.push(c);
    }
    pub fn draw(&mut self, to: &TextureView, size: (u32, u32), eye: &Eye, items: &[Item], towns: &(Rule, Vec<(Lot, &TownMesh)>), casts: &[Cast], marks: &[Corner2], labels: &[Stamp], clearance: f64, green: f64) {
        self.sheet.clock += 1;
        if !labels.is_empty() {
            let scale = [2.0 / size.0 as f32, 2.0 / size.1 as f32];
            let all: Vec<Stamp> = labels.iter().map(|s| Stamp { scale, ..*s }).collect();
            if all.len() * size_of::<Stamp>() > self.sheet.stamps.size() as usize {
                self.sheet.stamps = stamps(&self.device, all.len().next_power_of_two());
            }
            self.queue.write_buffer(&self.sheet.stamps, 0, bytemuck::cast_slice(&all));
        }
        if !marks.is_empty() {
            if size_of_val(marks) > self.marks.size() as usize {
                self.marks = self::marks(&self.device, marks.len().next_power_of_two());
            }
            self.queue.write_buffer(&self.marks, 0, bytemuck::cast_slice(marks));
        }
        let (rule, towns) = towns;
        self.queue.write_buffer(&self.rule, 0, bytemuck::cast_slice(&[rule.per, rule.range, rule.plain, UNIT as f32, rule.raise, rule.full, rule.base, 0.0]));
        // 影の絵に描く棟は、画面に描く棟の後ろに並べる
        let off: Vec<[f32; 8]> = towns
            .iter()
            .chain(casts.iter().flat_map(|c| &c.1))
            .map(|(l, _)| {
                let c = l.id.center();
                let (p, u) = (sub(c, eye.pos).map(|v| v as f32), unit(c).map(|v| v as f32));
                [p[0], p[1], p[2], 1.0, u[0], u[1], u[2], l.grown]
            })
            .collect();
        if off.len() as u64 * 32 > self.lots.size() {
            self.lots = offsets(&self.device, off.len().next_power_of_two());
        }
        self.queue.write_buffer(&self.lots, 0, bytemuck::cast_slice(&off));
        let mut frame = uniforms(eye, clearance, green, self.thin, self.satellite, self.light_now, self.shade.as_ref().and_then(|s| s.range), !self.light);
        frame[GROW] = items.iter().any(|t| t.mesh.laid) as u8 as f32;
        self.queue.write_buffer(&self.frame, 0, bytemuck::cast_slice(&frame));
        let off: Vec<[f32; 8]> = items
            .iter()
            .map(|t| {
                let (p, u) = (sub(t.center, eye.pos).map(|v| v as f32), unit(t.center).map(|v| v as f32));
                [p[0], p[1], p[2], 1.0, u[0], u[1], u[2], 1.0]
            })
            .collect();
        if off.len() as u64 * 32 > self.offsets.size() {
            self.offsets = offsets(&self.device, off.len().next_power_of_two());
        }
        self.queue.write_buffer(&self.offsets, 0, bytemuck::cast_slice(&off));
        let samples = if self.light { 1 } else { self.samples };
        if self.targets.iter().flatten().any(|t| t.size != size) {
            self.targets = [None, None]; // 先に手放す
        }
        // 軽い描き方との行き来で作り直さないよう、両方とも持つ
        let slot = self.light as usize;
        if self.targets[slot].is_none() {
            // 描き終えたら要らない絵＝スマホの GPU では、メモリーに置かずに済む
            let make = |format| {
                let d = TextureDescriptor {
                    label: None,
                    size: Extent3d { width: size.0, height: size.1, depth_or_array_layers: 1 },
                    mip_level_count: 1,
                    sample_count: samples,
                    dimension: TextureDimension::D2,
                    format,
                    usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::TRANSIENT_ATTACHMENT,
                    view_formats: &[],
                    texture_binding_view_dimension: None,
                };
                self.device.create_texture(&d).create_view(&Default::default())
            };
            self.targets[slot] = Some(Targets { size, color: (samples > 1).then(|| make(to.texture().format())), depth: make(self.depth_format) });
        }
        let t = self.targets[slot].as_ref().unwrap();
        let clock = self.clock.as_ref().filter(|c| !*c.busy.lock().unwrap());
        let mut enc = self.device.create_command_encoder(&Default::default());
        let sunny = self.light_now.and(self.sunny.get());
        if let (Some(y), Some(s)) = (sunny, &self.shade) {
            let mut i = towns.len() as u32;
            for (k, lots) in casts {
                let mut p = enc.begin_render_pass(&RenderPassDescriptor {
                    depth_stencil_attachment: Some(RenderPassDepthStencilAttachment { view: &s.views[*k], depth_ops: Some(Operations { load: LoadOp::Clear(1.0), store: StoreOp::Store }), stencil_ops: None }),
                    ..Default::default()
                });
                p.set_pipeline(&y.cast);
                p.set_bind_group(0, &y.group, &[]);
                p.set_bind_group(1, &self.rule_group, &[]);
                p.set_bind_group(2, &self.kinds, &[*k as u32 * 2 * KIND as u32]); // 道の種類の番号を、そのまま 0・1 として使う
                p.set_vertex_buffer(1, self.lots.slice(..));
                for (l, m) in lots {
                    p.set_vertex_buffer(0, m.corners.slice(..));
                    p.set_index_buffer(m.indices.slice(..), IndexFormat::Uint32);
                    for &[first, n] in &l.runs {
                        p.draw_indexed(first..first + n, 0, i..i + 1);
                    }
                    i += 1;
                }
            }
        }
        {
            let mut p = enc.begin_render_pass(&RenderPassDescriptor {
                label: None,
                color_attachments: &[Some(RenderPassColorAttachment {
                    view: t.color.as_ref().unwrap_or(to),
                    depth_slice: None,
                    resolve_target: t.color.is_some().then_some(to),
                    ops: Operations { load: LoadOp::Clear(Color::BLACK), store: if t.color.is_some() { StoreOp::Discard } else { StoreOp::Store } },
                })],
                depth_stencil_attachment: Some(RenderPassDepthStencilAttachment {
                    view: &t.depth,
                    depth_ops: Some(Operations { load: LoadOp::Clear(0.0), store: StoreOp::Discard }),
                    stencil_ops: Some(Operations { load: LoadOp::Clear(0), store: StoreOp::Discard }),
                }),
                timestamp_writes: clock.map(|c| RenderPassTimestampWrites { query_set: &c.set, beginning_of_pass_write_index: Some(0), end_of_pass_write_index: Some(1) }),
                occlusion_query_set: None,
                multiview_mask: None,
            });
            p.set_bind_group(0, sunny.and(self.shade.as_ref()).map_or(&self.frame_group, |s| &s.group), &[]);
            // 建物を先に、近い順に＝隠れた地面と道の画素を塗らずに済む
            if !towns.is_empty() {
                p.set_pipeline(&sunny.map_or(&self.town, |y| &y.town)[self.light as usize]);
                p.set_bind_group(1, &self.rule_group, &[]);
                p.set_vertex_buffer(1, self.lots.slice(..));
                for (i, (l, m)) in (0..).zip(towns) {
                    p.set_vertex_buffer(0, m.corners.slice(..));
                    p.set_index_buffer(m.indices.slice(..), IndexFormat::Uint32);
                    for &[first, n] in &l.runs {
                        p.draw_indexed(first..first + n, 0, i..i + 1);
                    }
                }
            }
            p.set_index_buffer(self.grid.slice(..), IndexFormat::Uint16);
            p.set_vertex_buffer(1, self.offsets.slice(..));
            let mut laid = None;
            for (i, t) in (0..).zip(items) {
                let how = if sunny.is_some() { 3 } else if self.satellite > 0.0 { 2 } else { t.mesh.laid as usize };
                if laid != Some(how) {
                    p.set_pipeline(&sunny.map_or_else(|| &self.ground[how], |y| &y.ground)[self.light as usize]);
                    laid = Some(how);
                }
                p.set_stencil_reference(t.rank);
                p.set_bind_group(1, &t.mesh.group, &[]);
                p.set_vertex_buffer(0, t.mesh.vertices.slice(..));
                p.draw_indexed(0..self.grid_count, 0, i..i + 1);
            }
            // 道：縁を全部敷いてから、種類の低い順に中を塗る（タイルを跨いでも重なりの順が同じ）
            p.set_pipeline(&sunny.map_or(&self.road[(self.satellite > 0.0) as usize], |y| &y.road)[self.light as usize]);
            let pulled = self.roads != Roads::Copies;
            if pulled {
                p.set_index_buffer(self.quads.slice(..), IndexFormat::Uint16);
            }
            self.load = (0, 0);
            for edge in [1u32, 0] {
                for (k, road) in (0u32..).zip(&style().roads).filter(|_| !matches!(self.roads, Roads::Off)) {
                    let from = if edge == 1 { road.casing } else { Some(road.from - road.soft) };
                    let Some(from) = from else { continue };
                    let mut ready = false;
                    for (i, t) in (0u64..).zip(items).filter(|(_, t)| t.lined) {
                        let Some((b, group)) = &t.mesh.lines else { continue };
                        let [first, count] = t.mesh.ranges[k as usize];
                        if count == 0 || t.zooms.1 <= from || t.zooms.0 >= road.to + 1.0 {
                            continue;
                        }
                        if !ready {
                            p.set_bind_group(1, &self.kinds, &[(k * 2 + edge) * KIND as u32]);
                            ready = true;
                        }
                        p.set_stencil_reference(t.rank);
                        p.set_vertex_buffer(1, self.offsets.slice(i * 32..i * 32 + 32));
                        self.load = (self.load.0 + 1, self.load.1 + count);
                        if pulled {
                            p.set_bind_group(2, group, &[]);
                            for at in (0..count).step_by(RUN as usize) {
                                p.draw_indexed(0..(count - at).min(RUN) * 6, ((first + at) * 4) as i32, 0..1);
                            }
                            continue;
                        }
                        p.set_vertex_buffer(0, b.slice(..));
                        p.draw(0..4, first..first + count);
                    }
                }
            }
            // 影：地面と道の上に 1 度だけ掛ける
            if let (Some(y), Some(r)) = (sunny, self.shade.as_ref().and_then(|s| s.range)) {
                p.set_pipeline(&y.shadow[self.light as usize]);
                p.set_index_buffer(self.grid.slice(..), IndexFormat::Uint16);
                p.set_vertex_buffer(1, self.offsets.slice(..));
                let wide = r.far.unwrap_or(r.near);
                for (i, t) in (0..).zip(items).filter(|(_, t)| r.touches(&wide, t.center, t.r)) {
                    p.set_stencil_reference(t.rank);
                    p.set_vertex_buffer(0, t.mesh.vertices.slice(..));
                    p.draw_indexed(0..self.grid_count, 0, i..i + 1);
                }
            }
            p.set_pipeline(&sunny.map_or(&self.sky, |y| &y.sky)[self.light as usize]);
            p.draw(0..3, 0..1);
            p.set_bind_group(0, &self.frame_group, &[]);
            if !marks.is_empty() {
                p.set_vertex_buffer(0, self.marks.slice(..));
                for h in &self.here {
                    p.set_pipeline(&h[self.light as usize]);
                    p.draw(0..marks.len() as u32, 0..1);
                }
            }
            if !labels.is_empty() {
                p.set_pipeline(&self.label[self.light as usize]);
                p.set_bind_group(0, &self.sheet.group, &[]);
                p.set_vertex_buffer(0, self.sheet.stamps.slice(..));
                p.draw(0..4, 0..labels.len() as u32);
            }
        }
        if let Some(c) = clock {
            enc.resolve_query_set(&c.set, 0..2, &c.resolve, 0);
            enc.copy_buffer_to_buffer(&c.resolve, 0, &c.read, 0, 16);
            *c.busy.lock().unwrap() = true;
        }
        self.queue.submit(self.copies.drain(..).chain([enc.finish()]));
        if let Some(c) = clock {
            let (busy, ns, read, period) = (c.busy.clone(), c.ns.clone(), c.read.clone(), c.period);
            c.read.slice(..).map_async(MapMode::Read, move |r| {
                if r.is_ok() {
                    if let Ok(v) = read.slice(..).get_mapped_range() {
                        let t: [u64; 2] = bytemuck::pod_read_unaligned(&v);
                        ns.store((t[1].saturating_sub(t[0]) as f64 * period as f64) as u64, Ordering::Relaxed);
                    }
                    read.unmap();
                }
                *busy.lock().unwrap() = false;
            });
        }
    }
}
fn bind(d: &Device, layout: &BindGroupLayout, r: &[BindingResource]) -> BindGroup {
    let entries: Vec<_> = (0..).zip(r).map(|(binding, r)| BindGroupEntry { binding, resource: r.clone() }).collect();
    d.create_bind_group(&BindGroupDescriptor { label: None, layout, entries: &entries })
}
fn offsets(d: &Device, n: usize) -> Buffer {
    d.create_buffer(&BufferDescriptor { label: None, size: n as u64 * 32, usage: BufferUsages::VERTEX | BufferUsages::COPY_DST, mapped_at_creation: false })
}
fn marks(d: &Device, n: usize) -> Buffer {
    d.create_buffer(&BufferDescriptor { label: None, size: (n * size_of::<Corner2>()) as u64, usage: BufferUsages::VERTEX | BufferUsages::COPY_DST, mapped_at_creation: false })
}
fn stamps(d: &Device, n: usize) -> Buffer {
    d.create_buffer(&BufferDescriptor { label: None, size: (n * size_of::<Stamp>()) as u64, usage: BufferUsages::VERTEX | BufferUsages::COPY_DST, mapped_at_creation: false })
}
fn flat(size: u32, mip_level_count: u32, format: TextureFormat) -> TextureDescriptor<'static> {
    TextureDescriptor {
        label: None,
        size: Extent3d { width: size, height: size, depth_or_array_layers: 1 },
        mip_level_count,
        sample_count: 1,
        dimension: TextureDimension::D2,
        format,
        usage: TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST,
        view_formats: &[],
        texture_binding_view_dimension: None,
    }
}
/// Frame の中の、grow の始まり
const GROW: usize = 44;
/// シェーダーの Frame（並びは v3/src/shaders.ts の struct Frame）。太陽光・影・雲・衛星の絵・配色テーマは切ってある
fn uniforms(eye: &Eye, clearance: f64, green: f64, thin: f64, satellite: f64, light: Option<Light>, range: Option<Reach>, smooth: bool) -> Vec<f32> {
    let (r, u, f) = (eye.right, eye.up, eye.fwd);
    let (sx, sy) = (2.0 * eye.focal / eye.w, 2.0 * eye.focal / eye.h);
    let near = (clearance * 0.2).clamp(0.5, 1e5);
    let (lon, lat, alt) = to_lon_lat(eye.pos);
    let h = alt.max(2.0);
    let g = to_lon_lat(along(eye.pos, f, eye.dist));
    let k = frame_at(g.0, g.1);
    let still = unit(along(along(mul(k.u, 0.8), k.n, 0.45), k.e, -0.55));
    // 建物の光は、太陽が出ていれば太陽から（影と合う）・無ければ北西の上から（地面の陰影と同じ向き）
    let turn = light.map_or(0.0, |l| smoothstep(0.0, 0.15, l.shade));
    let real = light.map_or(still, |l| l.dir);
    let sun = unit(along(mul(still, 1.0 - turn), real, turn));
    let on = light.is_some() as u8 as f64;
    let lamps = light.map_or(0.0, |l| l.lamps);
    let mut v: Vec<f64> = vec![];
    v.extend([sx * r[0], sy * u[0], 0., f[0], sx * r[1], sy * u[1], 0., f[1], sx * r[2], sy * u[2], 0., f[2], 0., 0., near, 0.]);
    v.extend([r[0], r[1], r[2], 1.0 / sx, u[0], u[1], u[2], 1.0 / sy]);
    v.extend([f[0], f[1], f[2], (2.0 * 6371000.0 * h + h * h).sqrt()]);
    let top = frame_at(lon, lat).u;
    v.extend([top[0], top[1], top[2], h]); // eye
    v.extend([sun[0], sun[1], sun[2], 0.0]);
    let c = style().building;
    v.extend([c[0], c[1], c[2], 0.85 * (1.0 - smoothstep(2e5, 2e6, alt))]); // tone
    v.extend([(meters_per_pixel(0.0) * eye.focal).log2(), eye.focal, green, lamps]); // more
    debug_assert_eq!(v.len(), GROW);
    v.extend([0.0, 0.0, 0.0, satellite]); // grow
    v.extend([real[0], real[1], real[2], on]); // light
    v.extend([eye.pos[0], eye.pos[1], eye.pos[2], 0.0]); // home
    v.extend([0.0, 1.0 - smoothstep(5e8, 5e9, alt), 0.0, 1.0]); // space
    v.extend([0.0; 12]); // turn
    v.extend([0.0, 1.0 / eye.focal, 1.0, 0.0]); // veil
    v.extend([0.0, 0.0, eye.dist, 0.0]); // chart
    match (light, range) {
        (Some(l), Some(r)) => {
            v.extend(r.rows(eye.pos));
            // 面から浮かせて読む分。Web 版（1 画素）では、低い太陽で屋根に縞が残る
            let lift = if smooth { 1.7 } else { 1.2 };
            v.extend([l.shade, lift * Gpu::grain(&r, 0), lift * Gpu::grain(&r, 1), smooth as u8 as f64]);
        }
        _ => v.extend([0.0; 20]), // sunX〜sunFar・shade
    }
    v.extend([0.0; 11]); // skin 0〜2
    v.extend([1.0, 0.42, 0.302, 0.18, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 0.0, 1.0, 1.0, 1.0, on]);
    // 山の影の格子の席を、光の色に使う（この芯に山の影はまだ無い）
    match light.and_then(|l| l.tones) {
        Some(t) => t.0.iter().for_each(|c| v.extend([c[0], c[1], c[2], 1.0])),
        None => v.extend([0.0; 12]),
    }
    v.extend([0.0; 4]); // ridge
    v.extend([0.0, light.map_or(0.0, |l| l.windows), 0.0, thin]); // over
    debug_assert_eq!(v.len(), 148);
    v.into_iter().map(|x| x as f32).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Web 版のシェーダーが変わって、外す所が見つからなくなったら知らせる
    #[test]
    fn the_lean_shader_finds_everything_it_cuts() {
        assert!(pulled(include_str!("../shaders/road.wgsl")).matches("S[s + 9u]").count() == 1);
        assert!(!pulled(include_str!("../shaders/road.wgsl")).contains("@location(0) a0"));
        let road = include_str!("../shaders/road.wgsl");
        for a in TRIM.iter().chain(&TAPER).map(|t| t[0]) {
            assert_eq!(road.matches(a).count(), 1, "{a}");
        }
        let ground = include_str!("../shaders/ground.wgsl");
        let cut = OFF.iter().fold(ground.to_string(), |c, o| {
            assert!(c.contains(o), "{o}");
            c.replace(o, "0.0")
        });
        for [a, _] in EARLY {
            assert_eq!(cut.matches(a).count(), 1, "{a}");
        }
        for [a, _] in HIGH {
            assert_eq!(ground.matches(a).count(), 1, "{a}");
        }
        for [a, _] in CALM {
            assert_eq!(include_str!("../shaders/common.wgsl").matches(a).count(), 1, "{a}");
        }
    }
}
