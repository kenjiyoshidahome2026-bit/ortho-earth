// v3/src/math.ts から、雲に要る 3 つだけ
export const D2R = Math.PI / 180;
export const clamp = (x: number, a: number, b: number): number => Math.min(Math.max(x, a), b);
export const smoothstep = (a: number, b: number, x: number): number => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
