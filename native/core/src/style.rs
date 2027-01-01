//! 地図の見た目。正本は v3/src/style.ts（tools/export-shaders.mjs が shaders/style.json へ書き出す）。
use serde_json::Value;
use std::collections::HashMap;
use std::sync::OnceLock;

pub type Rgb = [u8; 3];
/// [zoom, 値] の並び。間は線形につなぐ
pub type Stops = Vec<(f64, f64)>;
pub fn at(s: &Stops, z: f64) -> f64 {
    let i = s.partition_point(|p| p.0 < z);
    match (i.checked_sub(1).map(|i| s[i]), s.get(i)) {
        (Some(a), Some(b)) => a.1 + (b.1 - a.1) * (z - a.0) / (b.0 - a.0),
        (Some(a), None) => a.1,
        (None, Some(b)) => b.1,
        (None, None) => 0.0,
    }
}
pub struct Road {
    pub kinds: Vec<String>,
    /// 空なら絞らない
    pub detail: Vec<String>,
    pub from: f64,
    pub to: f64,
    pub soft: f64,
    /// 縁が現れる zoom
    pub casing: Option<f64>,
    pub color: Rgb,
    pub width: Stops,
    /// 縁の色と、縁の分だけ増える太さ
    pub edge: Option<(Rgb, Stops)>,
}
impl Road {
    /// この種類の線か
    pub fn takes(&self, f: &crate::data::Feature) -> bool {
        self.kinds.contains(&f.kind) && (self.detail.is_empty() || self.detail.contains(&f.detail))
    }
}
pub struct River {
    pub from: f64,
    pub width: Stops,
}
pub struct Style {
    pub land: Rgb,
    pub water: Rgb,
    /// 建物の色（0〜1）
    pub building: [f64; 3],
    pub river: Rgb,
    pub green: HashMap<String, Rgb>,
    pub green_order: u32,
    pub small_order: u32,
    pub small: Vec<f64>,
    pub rivers: HashMap<String, River>,
    pub lakes_to: f64,
    pub roads: Vec<Road>,
}
pub fn style() -> &'static Style {
    static S: OnceLock<Style> = OnceLock::new();
    S.get_or_init(|| read(&serde_json::from_str(include_str!("../shaders/style.json")).expect("style.json")))
}
fn read(v: &Value) -> Style {
    let rgb = |v: &Value| -> Rgb {
        let n = u32::from_str_radix(&v.as_str().expect("a colour")[1..], 16).expect("a hex colour");
        [(n >> 16) as u8, (n >> 8) as u8, n as u8]
    };
    let num = |v: &Value| v.as_f64().expect("a number");
    let stops = |v: &Value| -> Stops { v.as_array().into_iter().flatten().map(|p| (num(&p[0]), num(&p[1]))).collect() };
    let list = |v: &Value| v.as_array().cloned().unwrap_or_default();
    let words = |v: &Value| list(v).iter().map(|s| s.as_str().expect("a word").to_string()).collect();
    let map = |v: &Value| v.as_object().cloned().unwrap_or_default();
    Style {
        land: rgb(&v["land"]),
        water: rgb(&v["water"]),
        building: [0, 1, 2].map(|i| num(&v["building"][i])),
        river: rgb(&v["river"]),
        green: map(&v["green"]).iter().map(|(k, c)| (k.clone(), rgb(c))).collect(),
        green_order: num(&v["greens"]["order"]) as u32,
        small_order: num(&v["greens"]["smallOrder"]) as u32,
        small: list(&v["greens"]["small"]).iter().map(num).collect(),
        rivers: map(&v["rivers"])
            .iter()
            .map(|(k, r)| (k.clone(), River { from: num(&r["from"]), width: stops(&r["width"]) }))
            .collect(),
        lakes_to: num(&v["lakesTo"]),
        roads: list(&v["roads"])
            .iter()
            .map(|r| Road {
                kinds: words(&r["kinds"]),
                detail: words(&r["detail"]),
                from: num(&r["from"]),
                to: r["to"].as_f64().unwrap_or(99.0),
                soft: r["soft"].as_f64().unwrap_or(1.0),
                casing: r["casing"]["from"].as_f64(),
                color: rgb(&r["color"]),
                width: stops(&r["width"]),
                edge: r["casing"].as_object().map(|c| (rgb(&c["color"]), stops(&c["add"]))),
            })
            .collect(),
    }
}
