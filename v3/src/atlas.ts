// 字の版：縁取りした字を 1 度だけ焼き、あとは貼る。毎コマ strokeText すると GPU の仕事が重い（M1・5K の街で、地名だけで 1 コマ 20 ms かかっていた）。
// 貼った後の版に焼くと、その版の全部の写しが作られる＝小さい版を何枚も使い、描く側は、焼くのを全部済ませてから貼る。
const W = 1024,
	H = 512,
	PAGES = 16;
/** 焼いた所（版の画素） */
export interface Cell {
	cv: OffscreenCanvas;
	u: number;
	v: number;
	w: number;
	h: number;
}
export class Atlas {
	private pages: OffscreenCanvas[] = [];
	private at = new Map<string, Cell>();
	private x = 0;
	private y = 0;
	private row = 0;
	has(key: string): boolean {
		return this.at.has(key);
	}
	/** key の字。まだなら w×h 画素の升を取り、paint に焼かせる（原点＝升の左上）。版に収まらない大きさなら null */
	get(key: string, w: number, h: number, paint: (g: OffscreenCanvasRenderingContext2D) => void): Cell | null {
		const got = this.at.get(key);
		if (got) return got;
		w = Math.ceil(w);
		h = Math.ceil(h);
		if (w > W || h > H) return null;
		if (this.x + w > W) {
			this.x = 0;
			this.y += this.row;
			this.row = 0;
		}
		if (!this.pages.length || this.y + h > H) {
			if (this.pages.length >= PAGES) {
				this.pages = [];
				this.at.clear();
			} // 一杯なら初めから（貼る前の升は、古い版を持ったままなので壊れない）
			this.pages.push(new OffscreenCanvas(W, H));
			this.x = this.y = this.row = 0;
		}
		const cv = this.pages[this.pages.length - 1],
			c: Cell = { cv, u: this.x, v: this.y, w, h },
			g = cv.getContext("2d")!;
		this.x += w;
		this.row = Math.max(this.row, h);
		this.at.set(key, c);
		g.save();
		g.beginPath();
		g.rect(c.u, c.v, w, h);
		g.clip();
		g.translate(c.u, c.v);
		paint(g);
		g.restore();
		return c;
	}
}
