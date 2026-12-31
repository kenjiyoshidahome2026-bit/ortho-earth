// クラウドの保存と公開の台帳：V2（packages/globe の gadgets/cloud.ts）と同じ相手（同じ置き場の /auth と /me）と、同じ中身。ログインは頁ごと移る（作業は geoedit が端末に控えているので、戻ると続きから）。
import "./edit.css";
import { make } from "../kit/make.ts";
import type { Globe } from "../src/globe.ts";
import type { Words } from "../kit/words.ts";

interface Spec {
	getFile(): Promise<File | Blob | null>;
	open(b: ArrayBuffer): Promise<boolean>;
	accept(name: string): boolean;
	defaultName(): string;
	ext: string;
	contentType: string;
	className: string;
	overlayEl(): Element | null | undefined;
}
interface Me {
	user: { name?: string };
	usage: { files: number; bytes: number; maxBytes: number };
}
const WHY: Record<string, string> = {
	file_too_large: "Each file is limited to 200MB",
	quota_exceeded: "The 1GB total limit has been reached (delete files you no longer need)",
	too_many_files: "Up to 100 files",
	bad_request: "Invalid file name",
	unauthorized: "Session expired (reopen the panel)",
	bad_url: "Invalid URL (use https:// or gh:user/repo/path)",
	too_many_works: "The catalog holds up to 50 entries",
	rate_limited: "Up to 20 publications per day (try again tomorrow)",
};
export const bytes = (n: number): string =>
	n >= 1e9 ? (n / 1e9).toFixed(2) + " GB" : n >= 1e6 ? (n / 1e6).toFixed(1) + " MB" : n >= 1e3 ? (n / 1e3).toFixed(1) + " KB" : n + " B";
/** 保存した物は gzip で縮めてある（geoedit は縮んだままでは読めない） */
export async function plain(b: Blob): Promise<ArrayBuffer> {
	const h = new Uint8Array(await b.slice(0, 2).arrayBuffer());
	return h[0] === 0x1f && h[1] === 0x8b
		? new Response(b.stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()
		: b.arrayBuffer();
}
/** 台帳の行の、見る人に渡す URL。view＝登録した時の視点（#…） */
export const shareUrl = (page: string, w: { url: string; view?: string }): string => {
	const u = new URL(page),
		v = new URL(u.pathname, u.origin);
	v.searchParams.set("g", w.url);
	v.hash = w.view?.replace(/^#/, "") ?? "";
	return v.href;
};
/** 保存する名前。使えなければ null */
export const fileName = (s: string, ext: string): string | null => {
	const n = s.trim();
	return !n || /[/\\]/.test(n) || n.length > 100 ? null : /\.[A-Za-z0-9]+$/.test(n) ? n : n + ext;
};

export function cloudPanel(
	el: HTMLElement,
	spec: Spec,
	toast: (s: string) => void,
	t: Words,
	globe: Globe,
	stage: HTMLElement,
): HTMLElement {
	el.querySelector(".oj-cloud")?.remove();
	const box = make("div", { className: `oj-cloud ${spec.className}` });
	el.append(box);
	const say = (s: string): HTMLElement => make("p", { textContent: s }),
		title = (s: string): HTMLElement => make("h3", { textContent: s }),
		row = (...l: HTMLElement[]): HTMLElement => make("div", { className: "row" }, ...l),
		foot = (): HTMLElement[] => [make("hr", {}), button(t("Close"), () => box.remove())];
	const button = (s: string, f: (b: HTMLButtonElement) => unknown, more = ""): HTMLButtonElement => {
			const b = make("button", { type: "button", textContent: s, className: more });
			b.onclick = () => void f(b);
			return b;
		},
		field = (placeholder: string, value = ""): HTMLInputElement => make("input", { placeholder, value });
	const fail = async (r: Response): Promise<void> => {
			const { error } = (await r.json().catch(() => ({}))) as { error?: string };
			toast(error && WHY[error] ? t(WHY[error]) : t("Failed (HTTP $1)", r.status));
		},
		ask = (path: string, o: RequestInit = {}): Promise<Response> => fetch(path, { credentials: "same-origin", ...o });
	const show = async (): Promise<void> => {
		box.replaceChildren(title(t("Cloud save")), say(t("Connecting…")));
		let r: Response;
		try {
			r = await ask("/me");
		} catch {
			box.replaceChildren(title(t("Cloud save")), say(t("Cannot reach the server")), ...foot());
			return;
		}
		if (r.status === 401) {
			const back = encodeURIComponent(location.pathname + location.search);
			box.replaceChildren(
				title(t("Cloud save")),
				say(t("Log in to save your work on the server.")),
				...[
					["github", "GitHub"],
					["google", "Google"],
				].map(([id, name]) =>
					make("a", { className: "login", href: `/auth/login/${id}?return=${back}`, textContent: t("Log in with $1", name) }),
				),
				say(t("Your work is autosaved, so you will return here after logging in.")),
				...foot(),
			);
			return;
		}
		if (!r.ok || !r.headers.get("content-type")?.includes("json")) {
			box.replaceChildren(title(t("Cloud save")), say(t("Cloud save is not available yet")), ...foot());
			return;
		}
		const me = (await r.json()) as Me,
			listed = await ask("/me/files");
		if (!listed.ok) return fail(listed);
		const files = (((await listed.json()).files as { name: string; size: number; updated_at: number }[]) ?? []).filter((f) =>
			spec.accept(f.name),
		);
		const name = field(`${t("File name")} (${spec.ext})`, spec.defaultName());
		const save = button(t("Save"), async (b) => {
			const n = fileName(name.value, spec.ext);
			if (!n) return toast(t(name.value.trim() ? "File names cannot contain / (max 100 chars)" : "Enter a file name"));
			b.disabled = true;
			try {
				const f = await spec.getFile();
				if (!f) return toast(t("Nothing to save"));
				const r = await ask(`/me/files/${encodeURIComponent(n)}`, {
					method: "PUT",
					body: f,
					headers: { "content-type": spec.contentType },
				});
				if (!r.ok) return void (await fail(r));
				toast(t("Saved to the cloud: $1", n));
				void show();
			} catch (e) {
				console.error(e);
				toast(t("Save failed"));
			} finally {
				b.disabled = false;
			}
		});
		const items = files.map((f) => {
			const o = button(
				f.name,
				async () => {
					toast(t("Loading… $1", f.name));
					try {
						const r = await ask(`/me/files/${encodeURIComponent(f.name)}`);
						if (!r.ok) return void (await fail(r));
						const b = await plain(await r.blob());
						box.remove();
						if (!(await spec.open(b))) toast(t("This editor cannot open that file"));
					} catch (e) {
						console.error(e);
						toast(t("Failed to load"));
					}
				},
				"name",
			);
			o.title = t("Open (replaces the current work)");
			return row(
				o,
				make("span", {
					className: "meta",
					textContent: `${bytes(f.size)} · ${new Date(f.updated_at * 1000).toLocaleDateString()}`,
				}),
				gone(t("Delete “$1” from the cloud?", f.name), t("Delete"), `/me/files/${encodeURIComponent(f.name)}`),
			);
		});
		const out = button(t("Log out"), async () => {
			await ask("/auth/logout", { method: "POST" }).catch(() => {});
			void show();
		});
		box.replaceChildren(
			make("div", { className: "head" }, title(me.user.name || t("Logged in")), out),
			row(name, save),
			...(items.length ? items : [say(t("No saved files yet"))]),
			say(t("Usage: $1 files, $2 / $3", me.usage.files, bytes(me.usage.bytes), bytes(me.usage.maxBytes))),
			...(await works()),
			...foot(),
		);
	};
	/** 2 度押すと消す（確認の窓は出さない） */ const gone = (sure: string, tip: string, path: string): HTMLButtonElement => {
		const b = button("✕", async () => {
			if (!b.dataset.sure) {
				b.dataset.sure = "1";
				b.textContent = t("Delete");
				toast(sure);
				setTimeout(() => {
					delete b.dataset.sure;
					b.textContent = "✕";
				}, 4000);
				return;
			}
			const r = await ask(path, { method: "DELETE" });
			if (r.ok) void show();
			else void fail(r);
		});
		b.title = tip;
		return b;
	};
	/** 公開の台帳：データは預からず、置いてある所の URL だけを載せる */ const works = async (): Promise<HTMLElement[]> => {
		const url = field(t("Public URL (gh:user/repo/map.geopbf or https://…)")),
			name = field(t("Title")),
			r = await ask("/me/works"),
			l = r.ok ? ((await r.json()).works as { id: string; title: string; url: string; view?: string }[]) : [];
		const put = button(t("Publish"), async (b) => {
			const u = url.value.trim(),
				title = name.value.trim();
			if (!u || !title) return toast(t("Enter the public URL and a title"));
			b.disabled = true;
			try {
				const r = await ask("/me/works", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ title, url: u }),
				});
				if (!r.ok) return void (await fail(r));
				const { id, updated } = await r.json(),
					pic = await thumb();
				if (pic)
					await ask(`/me/works/${id}/thumb`, { method: "PUT", body: pic, headers: { "content-type": "image/webp" } }).catch(
						() => {},
					);
				toast(t(updated ? "Catalog entry updated" : "Published to the catalog"));
				void show();
			} catch (e) {
				console.error(e);
				toast(t("Save failed"));
			} finally {
				b.disabled = false;
			}
		});
		return [
			make("hr", {}),
			title(t("Public catalog")),
			row(url),
			row(name, put),
			...l.map((w) => {
				const c = button(
					w.title,
					async () => {
						await navigator.clipboard.writeText(shareUrl(location.href, w));
						toast(t("Share URL copied"));
					},
					"name",
				);
				c.title = t("Copy share URL");
				return row(
					c,
					gone(
						t("Remove “$1” from the catalog?", w.title),
						t("Remove from the catalog (the data itself stays where you host it)"),
						`/me/works/${w.id}`,
					),
				);
			}),
		];
	};
	/** 今の画面の小さい絵。撮れなければ、絵なしで載せる */ const thumb = async (): Promise<Blob | null> => {
		try {
			const c = await globe.snapshot({ wait: 5000 }),
				W = 480,
				H = 300,
				o = make("canvas", { width: W, height: H }),
				g = o.getContext("2d")!,
				k = Math.max(W / c.width, H / c.height),
				w = c.width * k,
				h = c.height * k;
			for (const p of [c, ...stage.querySelectorAll<HTMLCanvasElement>(".edit-shapes, .ge-overlay")])
				g.drawImage(p, (W - w) / 2, (H - h) / 2, w, h);
			return await new Promise((ok) => o.toBlob(ok, "image/webp", 0.8));
		} catch (e) {
			console.warn("[cloud]", e);
			return null;
		}
	};
	void show();
	return box;
}
