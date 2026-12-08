// 検定が起こす Chrome＝検定専用の Chrome for Testing（2026-09-30）。
// なぜ：検定は /Applications/Google Chrome.app を headless で起こしていた＝macOS が「Chrome は動いている」とみなし、
//   本人が Chrome を押しても窓の無い検定用へ渡る（起動しない・再起動できない）。Chrome for Testing は別のアプリ（別の bundle id）＝ぶつからない。
//   版も固定＝自動更新で検定の途中に版が変わらない（2026-09-30 は 153→154 の更新が走っていた）。
// 置き場＝~/.cache/ortho-earth/chrome-for-testing/<版>/（ORTHO_CHROME_DIR で変更）＝worktree とセッションで 1 回の取得を共有。
// 選ぶ順＝env CHROME → 検定専用（無ければ取りに行く）→ 取れなければ /Applications の Chrome（ぶつかる旨を 1 回警告）。
// 手で：node packages/globe/scripts/lib/chrome.mjs --install ｜ --path
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

export const CFT_VERSION = "154.0.8037.92";   // 上げる時はここだけ（取得は次の起動で自動）
export const APP_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const ROOT = process.env.ORTHO_CHROME_DIR || path.join(os.homedir(), ".cache", "ortho-earth", "chrome-for-testing");
const PLATFORM = process.platform === "darwin" ? (process.arch === "arm64" ? "mac-arm64" : "mac-x64")
	: process.platform === "linux" ? "linux64" : process.platform === "win32" ? "win64" : null;
const BIN = {
	"mac-arm64": "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
	"mac-x64": "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
	linux64: "chrome-linux64/chrome",
	win64: "chrome-win64/chrome.exe",
};

// 検定専用の Chrome の実行ファイル（入っていなければ null）
export function cftPath(version = CFT_VERSION) {
	if (!PLATFORM) return null;
	const p = path.join(ROOT, version, BIN[PLATFORM]);
	return fs.existsSync(p) ? p : null;
}

// 取りに行って展開する（同時に複数の検定が呼んでも、置き場への移し替えは 1 回だけ勝つ）
export async function installChrome(version = CFT_VERSION, { log = console.log } = {}) {
	if (!PLATFORM) throw new Error(`Chrome for Testing: unsupported platform ${process.platform}/${process.arch}`);
	const have = cftPath(version); if (have) return have;
	const url = `https://storage.googleapis.com/chrome-for-testing-public/${version}/${PLATFORM}/chrome-${PLATFORM}.zip`;
	log(`[chrome] 検定専用の Chrome for Testing ${version} を取得（初回だけ・約 150MB）→ ${ROOT}`);
	const res = await fetch(url);
	if (!res.ok) throw new Error(`Chrome for Testing: ${res.status} ${url}`);
	fs.mkdirSync(ROOT, { recursive: true });
	const tmp = fs.mkdtempSync(path.join(ROOT, `.dl-${version}-`));
	try {
		const zip = path.join(tmp, "chrome.zip");
		fs.writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
		const out = path.join(tmp, "x");
		fs.mkdirSync(out);
		if (process.platform === "darwin") execFileSync("ditto", ["-x", "-k", zip, out]);   // .app の中の symlink と実行権を保つ
		else execFileSync("unzip", ["-q", zip, "-d", out]);
		try { fs.renameSync(out, path.join(ROOT, version)); }
		catch (e) { if (!cftPath(version)) throw e; }   // 同時に取った相手が先に置いた＝それを使う
	} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
	const p = cftPath(version);
	if (!p) throw new Error(`Chrome for Testing: ${BIN[PLATFORM]} not found after unzip`);
	log(`[chrome] 入った：${execFileSync(p, ["--version"]).toString().trim()}`);
	return p;
}

// macOS のキーチェーンとダウンロードフォルダを触らせない包み（2026-10-15・下載は 2026-12-08）。検定は毎回まっさらの --user-data-dir で起こす＝Chrome は
//   「Chrome for Testing Safe Storage」の鍵をキーチェーンへ取りに行く＝起動のたびに許可の窓が出る（本人の Mac で何度も出た）。
//   --use-mock-keychain＝キーチェーンの代わりに偽の鍵（検定は保存したパスワード等を使わない＝要らない）。
//   起こし方は検定ごとにばらばら（spawn・CDP・playwright の executablePath）＝実行ファイル自体を旗つきの sh に包めば全部に効く
export function noKeychain(bin) {
	if (process.platform !== "darwin") return bin;
	const wrap = path.join(ROOT, `chrome-nokeychain-${createHash("sha1").update(bin).digest("hex").slice(0, 10)}.sh`);
	const q = `'${bin.split("'").join("'\\''")}'`;   // sh の一重引用（' だけを '\'' に＝中では \ も $ も文字のまま）
	// ダウンロードの行き先も同じ包みで封じる（2026-12-08）：検定は本物のボタンを押す（verify-prod の実クリックの #shot-btn 等）
	//   ＝何もしないと本人の ~/Downloads に ortho-earth-<UTC日時>.webp が deploy のたびに 1 枚ずつ溜まった（9/24〜）。
	//   Chrome には行き先の旗が無い＝まっさらのプロファイル（--user-data-dir=…）へ先に Preferences を置き、行き先をそのプロファイルの
	//   Downloads/ にする＝プロファイルと一緒に消える。既に Preferences がある（使い回しの）プロファイルには触らない。
	const body = `#!/bin/sh
udd=""
for a in "$@"; do case "$a" in --user-data-dir=*) udd="\${a#--user-data-dir=}";; esac; done
case "$udd" in *'"'*|*'\\'*) udd="";; esac
if [ -n "$udd" ] && [ ! -e "$udd/Default/Preferences" ]; then
	mkdir -p "$udd/Default" "$udd/Downloads" && printf '{"download":{"default_directory":"%s","prompt_for_download":false},"savefile":{"default_directory":"%s"}}' "$udd/Downloads" "$udd/Downloads" > "$udd/Default/Preferences"
fi
exec ${q} --use-mock-keychain "$@"
`;
	if (!fs.existsSync(wrap) || fs.readFileSync(wrap, "utf8") !== body) { fs.mkdirSync(ROOT, { recursive: true }); fs.writeFileSync(wrap, body, { mode: 0o755 }); }
	return wrap;
}

// 検定が使う Chrome（env CHROME → 検定専用〔無ければ取る〕→ /Applications）。macOS は noKeychain で包む（env CHROME はそのまま）
let warned = false;
export async function resolveChrome() {
	if (process.env.CHROME) return process.env.CHROME;
	const have = cftPath(); if (have) return noKeychain(have);
	try { return noKeychain(await installChrome()); }
	catch (err) {
		if (!warned) { warned = true; console.warn(`[chrome] 検定専用の Chrome を取れなかった（${err.message}）→ /Applications の Chrome を使う＝検定の間は普段の Chrome を開き直せない`); }
		return noKeychain(APP_CHROME);
	}
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	if (process.argv.includes("--install")) console.log(await installChrome());
	else console.log(cftPath() ?? "(未導入：--install で取得)");
}
