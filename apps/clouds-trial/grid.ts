export const SPAN = 36, TILE = 512;
export interface Ask { key: string; time: number | null; tiles: [number, number][] }
export interface Patch { key: string; row: number; col: number; levels: Uint8Array[]; times: number[]; lost: boolean }
