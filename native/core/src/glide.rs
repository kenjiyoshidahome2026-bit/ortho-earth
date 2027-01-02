//! 指を離した後の滑り。量と減り方は Web 版（v3/src/input.ts の PAN・glideOf）と同じ。
use std::collections::VecDeque;
use std::time::{Duration, Instant};

/// 離した時の速さを、これだけ前までの動きで測る
const WINDOW: Duration = Duration::from_millis(160);
/// 効き・速さの上限（目盛り px／秒）・減速
const PAN: [f64; 3] = [0.3, 1400.0, 2500.0];

#[derive(Default)]
pub struct Glide {
    trail: VecDeque<(Instant, f64, f64)>,
    run: Option<Run>,
}
struct Run {
    from: Instant,
    secs: f64,
    by: (f64, f64),
    /// ここまでに動かした割合
    done: f64,
}
impl Glide {
    /// 止める。触れた時・2 本の指の動き・眺めを決められた時
    pub fn stop(&mut self) {
        *self = Glide::default();
    }
    /// 1 本の指の動き（目盛り px）
    pub fn track(&mut self, now: Instant, dx: f64, dy: f64) {
        self.run = None;
        self.trail.push_back((now, dx, dy));
        while self.trail.front().is_some_and(|t| now - t.0 > WINDOW) {
            self.trail.pop_front();
        }
    }
    /// 指が離れた。離した時までで測る＝止めてから離せば、ほとんど滑らない
    pub fn release(&mut self, now: Instant) {
        let t: Vec<_> = self.trail.drain(..).filter(|t| now - t.0 <= WINDOW).collect();
        let Some((first, rest)) = t.split_first().filter(|t| !t.1.is_empty()) else { return };
        let s = (now - first.0).as_secs_f64().max(1e-3); // 初めの 1 つは、測り始めの印
        let (x, y) = rest.iter().fold((0.0, 0.0), |a, r| (a.0 + r.1 / s, a.1 + r.2 / s));
        let speed = f64::hypot(x, y);
        let [ease, max, slow] = PAN;
        let v = (speed * ease).min(max);
        let secs = v / (slow * ease);
        if secs > 0.016 {
            let by = v * secs / 2.0 / speed;
            self.run = Some(Run { from: now, secs, by: (x * by, y * by), done: 0.0 });
        }
    }
    /// このコマで動かす量。滑っていなければ None
    pub fn step(&mut self, now: Instant) -> Option<(f64, f64)> {
        let r = self.run.as_mut()?;
        let t = ((now - r.from).as_secs_f64() / r.secs).min(1.0);
        let k = 1.0 - (1.0 - t).powi(3);
        let d = k - std::mem::replace(&mut r.done, k);
        let by = (r.by.0 * d, r.by.1 * d);
        if t >= 1.0 {
            self.run = None;
        }
        Some(by)
    }
    pub fn running(&self) -> bool {
        self.run.is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn flick(wait: u64) -> (Glide, Instant) {
        let (mut g, t) = (Glide::default(), Instant::now());
        for i in 0..10 {
            g.track(t + Duration::from_millis(i * 16), 16.0, 0.0);
        }
        let end = t + Duration::from_millis(9 * 16 + wait);
        g.release(end);
        (g, end)
    }
    #[test]
    fn a_flick_glides_and_slows_down() {
        // 1000 px／秒 ＝ v 300・0.4 秒・60 px
        let (mut g, t) = flick(0);
        let mut steps = vec![];
        let mut at = t;
        while g.running() {
            at += Duration::from_millis(16);
            steps.push(g.step(at).unwrap().0);
        }
        assert!((steps.iter().sum::<f64>() - 60.0).abs() < 1e-6, "{}", steps.iter().sum::<f64>());
        assert!(steps.windows(2).all(|s| s[1] <= s[0] + 1e-9));
        assert!((at - t).as_millis() <= 416);
    }
    #[test]
    fn resting_before_letting_go_or_touching_again_stops_it() {
        assert!(!flick(200).0.running());
        let mut g = flick(0).0;
        g.stop();
        assert!(g.step(Instant::now()).is_none());
    }
}
