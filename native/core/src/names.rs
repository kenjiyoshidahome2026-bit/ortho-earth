//! 名前をどの言語で見せるか（v3/src/tongue.ts と words.ts から）。
//! その言語の名前 → 土地の名前（その言語の文字で書かれていれば、そのまま）→ 英語 → 土地の名前。
use crate::bundle::{Res, err};
use serde::de::{Deserializer, IgnoredAny, MapAccess, Visitor};

/// 言語ごとの地名の表：wikidata の番号 → 名前。数十万件に成り得る＝1 本の文字列と、番号の順の並びだけで持つ
#[derive(Default)]
pub struct Words {
    text: String,
    /// 番号と、text の中の初め
    at: Vec<(u32, u32)>,
}
/// 表の在る言語
pub const WORDED: [&str; 15] = ["ru", "zh", "ko", "ja", "uk", "ar", "fa", "de", "el", "hi", "fr", "ur", "pl", "vi", "he"];
fn number(q: &str) -> Option<u32> {
    q.strip_prefix('Q')?.parse().ok()
}
impl Words {
    pub fn read(json: &[u8]) -> Res<Words> {
        struct Rows;
        impl<'de> Visitor<'de> for Rows {
            type Value = Words;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a table of names")
            }
            fn visit_map<M: MapAccess<'de>>(self, mut m: M) -> Result<Words, M::Error> {
                let mut w = Words::default();
                while let Some(k) = m.next_key::<String>()? {
                    let Some(n) = number(&k) else {
                        m.next_value::<IgnoredAny>()?;
                        continue;
                    };
                    w.at.push((n, w.text.len() as u32));
                    w.text.push_str(&m.next_value::<String>()?);
                    w.text.push('\0');
                }
                w.at.sort_unstable();
                Ok(w)
            }
        }
        serde_json::Deserializer::from_slice(json).deserialize_map(Rows).map_err(err)
    }
    pub fn get(&self, q: &str) -> Option<&str> {
        let n = number(q)?;
        let i = self.at.binary_search_by_key(&n, |e| e.0).ok()?;
        self.text[self.at[i].1 as usize..].split('\0').next().filter(|s| !s.is_empty())
    }
}
/// その言語の人が読める字か。初めの字で決める（数字や記号だけの名前は、誰でも読める）
pub fn readable(name: &str, lang: &str) -> bool {
    let Some(c) = name.chars().find(|c| c.is_alphabetic()) else { return true };
    let c = c as u32;
    let within = |r: &[(u32, u32)]| r.iter().any(|&(a, b)| (a..=b).contains(&c));
    const HAN: [(u32, u32); 4] = [(0x3005, 0x3007), (0x3400, 0x4dbf), (0x4e00, 0x9fff), (0xf900, 0xfaff)];
    let han = within(&HAN) || (0x20000..=0x3ffff).contains(&c);
    match lang {
        "ja" => han || within(&[(0x3041, 0x30ff), (0x31f0, 0x31ff), (0xff66, 0xff9d)]),
        "zh" => han,
        "ko" => within(&[(0x1100, 0x11ff), (0x3131, 0x318e), (0xac00, 0xd7a3)]),
        "el" => within(&[(0x370, 0x3ff), (0x1f00, 0x1fff)]),
        "he" => within(&[(0x590, 0x5ff)]),
        "th" => within(&[(0xe00, 0xe7f)]),
        "bn" => within(&[(0x980, 0x9ff)]),
        "ru" | "uk" | "be" | "bg" | "sr" | "mk" | "kk" | "ky" | "mn" => within(&[(0x400, 0x52f)]),
        "ar" | "fa" | "ur" => within(&[(0x600, 0x6ff), (0x750, 0x77f), (0x8a0, 0x8ff), (0xfb50, 0xfdff), (0xfe70, 0xfefe)]),
        "hi" | "mr" | "ne" => within(&[(0x900, 0x97f)]),
        _ => within(&[(0x41, 0x24f), (0x1e00, 0x1eff), (0xff21, 0xff5a)]),
    }
}
/// 1 つの地名が束に持つ名前
#[derive(Default, Clone, Debug)]
pub struct Names {
    /// 土地の名前
    pub local: String,
    /// 見せる言語の名前
    pub said: String,
    pub english: String,
    pub wikidata: String,
}
/// 見せる名前。lang＝"local" はいつも土地の名前
pub fn say<'a>(n: &'a Names, lang: &str, words: Option<&'a Words>) -> &'a str {
    if lang == "local" {
        return &n.local;
    }
    if !n.said.is_empty() {
        return &n.said;
    }
    if let Some(w) = words.and_then(|w| w.get(&n.wikidata)) {
        return w;
    }
    if n.english.is_empty() || (!n.local.is_empty() && readable(&n.local, lang)) { &n.local } else { &n.english }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn names_follow_the_web_rules() {
        let w = Words::read(r#"{"Q90":"パリ","P1":"x","Q64":"ベルリン"}"#.as_bytes()).unwrap();
        let n = |local: &str, english: &str, q: &str| Names { local: local.into(), english: english.into(), wikidata: q.into(), ..Default::default() };
        let (tokyo, paris, moscow) = (n("東京", "Tokyo", "Q1490"), n("Paris", "", "Q90"), n("Москва", "Moscow", ""));
        assert_eq!(say(&tokyo, "ja", Some(&w)), "東京");
        assert_eq!(say(&tokyo, "en", None), "Tokyo");
        assert_eq!(say(&paris, "ja", Some(&w)), "パリ");
        assert_eq!(say(&paris, "ja", None), "Paris");
        assert_eq!(say(&moscow, "ja", Some(&w)), "Moscow");
        assert_eq!(say(&moscow, "local", Some(&w)), "Москва");
        assert!(readable("1-2", "ja"));
    }
}
