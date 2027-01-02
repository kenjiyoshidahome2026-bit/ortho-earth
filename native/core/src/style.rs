//! 地図の見た目。正本は v3/src/style.ts（tools/export-shaders.mjs が shaders/style.json へ書き出す）。
use crate::ground::Bake;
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
    /// 地面の絵だけに描く種類か。残り（高速道路と境）は、いつも線＝絵に描くと、橋や高架の形に隠れる
    pub fn inked(&self) -> bool {
        self.kinds.iter().any(|k| ["path", "minor_road", "major_road", "rail"].contains(&k.as_str()))
    }
    /// 線にせず、地面の絵に描き込むか
    pub fn baked(&self, b: Bake) -> bool {
        b == Bake::All || b == Bake::Most && self.inked()
    }
    /// この種類の線か
    pub fn takes(&self, f: &crate::data::Feature) -> bool {
        self.kinds.contains(&f.kind) && (self.detail.is_empty() || self.detail.contains(&f.detail))
    }
}
pub struct River {
    pub from: f64,
    pub width: Stops,
}
pub struct Dot {
    pub color: Rgb,
    /// 半径（目盛り px）
    pub r: f64,
    pub ring: Option<Rgb>,
}
/// 地名 1 種の見た目（v3/src/style.ts の PlaceStyle）
pub struct PlaceStyle {
    /// 小さいほど先に置く
    pub rank: f64,
    pub from: f64,
    pub to: f64,
    pub size: Stops,
    pub color: Rgb,
    pub bold: bool,
    pub dot: Option<Dot>,
    /// 引いた地球の縁では出さない
    pub world: bool,
}
/// 線に沿う名前 1 種。先に書いた物ほど優先
pub struct StreetStyle {
    pub layer: String,
    /// 空なら絞らない
    pub kinds: Vec<String>,
    pub from: f64,
    pub size: f64,
    pub color: Rgb,
}
pub struct Night {
    /// 引いた地球の街の灯が消える zoom
    pub lamps: [f64; 2],
    pub words: f64,
    pub text: Rgb,
    pub halo: (Rgb, f64),
}
/// 影（意味は v3/src/style.ts の SHADOW）
pub struct Shadow {
    pub low: [f64; 2],
    pub reach: f64,
    pub relief: f64,
    pub size: u32,
}
/// 夜更けに窓明かりが減る時刻（その場所の太陽の時刻）と、残る割合
pub struct Windows {
    pub off: [f64; 2],
    pub on: [f64; 2],
    pub least: f64,
}
pub struct Style {
    pub streets: Vec<StreetStyle>,
    /// 線の名前を読む束の段 [この zoom から, 段]
    pub street_orders: Vec<(f64, u32)>,
    /// 地中のトンネルが消える傾き（視線がどれだけ真下を向くか）
    pub bore: (f64, f64),
    pub places: HashMap<String, PlaceStyle>,
    /// 字の縁取りの色と濃さ
    pub halo: (Rgb, f64),
    /// 夜の所の字の色と縁。太陽の高さの正弦が words より低い所
    pub night: Night,
    pub shadow: Shadow,
    pub windows: Windows,
    /// 街でこの傾き（度）の間に字を消す
    pub tilt_fade: (f64, f64),
    /// 街とみなす zoom
    pub feet: f64,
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
    let tint = |v: &Value| ([0, 1, 2].map(|i| num(&v[i]) as u8), num(&v[3]));
    let two = |v: &Value| [num(&v[0]), num(&v[1])];
    let (night, shadow, windows) = (&v["night"], &v["shadow"], &v["windows"]);
    Style {
        streets: list(&v["streets"])
            .iter()
            .map(|s| StreetStyle { layer: s["layer"].as_str().expect("a layer").into(), kinds: words(&s["kinds"]), from: num(&s["from"]), size: num(&s["size"]), color: rgb(&s["color"]) })
            .collect(),
        street_orders: stops(&v["streetOrders"]).iter().map(|s| (s.0, s.1 as u32)).collect(),
        bore: (num(&v["bore"][0]), num(&v["bore"][1])),
        places: map(&v["places"])
            .iter()
            .map(|(k, p)| {
                let flag = |k: &str| p[k].as_bool().unwrap_or(false);
                let dot = p["dot"].as_object().map(|d| Dot { color: rgb(&d["color"]), r: num(&d["r"]), ring: d.get("ring").map(rgb) });
                (k.clone(), PlaceStyle { rank: num(&p["rank"]), from: num(&p["from"]), to: num(&p["to"]), size: stops(&p["size"]), color: rgb(&p["color"]), bold: flag("bold"), dot, world: flag("world") })
            })
            .collect(),
        halo: tint(&v["halo"]),
        night: Night { lamps: two(&night["lamps"]), words: num(&night["words"]), text: [0, 1, 2].map(|i| num(&night["text"][i]) as u8), halo: tint(&night["halo"]) },
        shadow: Shadow { low: two(&shadow["low"]), reach: num(&shadow["reach"]), relief: num(&shadow["relief"]), size: num(&shadow["size"]) as u32 },
        windows: Windows { off: two(&windows["off"]), on: two(&windows["on"]), least: num(&windows["least"]) },
        tilt_fade: (num(&v["tiltFade"][0]), num(&v["tiltFade"][1])),
        feet: num(&v["feet"]),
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
