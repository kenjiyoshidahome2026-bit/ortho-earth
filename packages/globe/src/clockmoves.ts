import type { ClockAnchor } from "@ortho-earth/ephem/clock";

// 時計の基準が届いた時、それが「動き」か。main は再生中に 1 秒ごとに基準を送り直す（壁時計との差を詰めるだけ）＝等速の送り直しで毎回 1x へ落とすと、
// 過去の t= を開いたまま静まっても、0.5 秒の 1x と 4x の品質フレームを行き来して輪郭が点滅した（2026-12-04 実機）。
// 動き＝基準の出入り・速さが変わる・時刻が跳ぶ・速い早送り（1 秒で 1 分より速い＝空や影が目に見えて動く）
export function clockMoves(prev: ClockAnchor | null, next: ClockAnchor | null): boolean {
	if (!prev || !next) return prev !== next;
	if (prev.rate !== next.rate || Math.abs(next.rate) > 60) return true;
	return Math.abs(prev.sim + prev.rate * (next.wall - prev.wall) - next.sim) > 1000;   // 続きの時刻から 1 秒より跳んだ（ms）
}
