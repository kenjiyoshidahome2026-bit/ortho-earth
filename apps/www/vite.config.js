import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { renderDemos, renderStories } from './cards.js';
import { renderFeatures, renderPages } from './home-html.js';
import { recipeBlock } from './recipe.js';
import { buildSitemap, TWINS } from './sitemap.js';
import { buildFacts, fillFacts } from './facts.js';
import { buildLlmsFull } from './llms-full.js';
import { buildCompat, refFiles } from './agent-data.js';
import { crossOriginIsolation, CSS_TARGET, bootScreen } from '../../packages/globe/scripts/lib/vite-app.mjs';   // アプリ共通の決まり（2026-10-03）

// デモカード＝demos.json から静的 HTML に焼く（<!--DEMOS-->）。dev でも毎回読む＝demos.json を足せば即反映
const readDemos = () => JSON.parse(readFileSync(new URL('./demos.json', import.meta.url), 'utf8'));
// ヘッダーの版（[logo] Ortho Earth 2.4）＝ @ortho-earth/core の package.json から焼く（手で書き換えない・2026-11-09 本人）。表示は major.minor（main.ts）
const SITE_VERSION = JSON.parse(readFileSync(new URL('../../packages/ortho-core/package.json', import.meta.url), 'utf8')).version;
let factsCache = null;
const facts = () => (factsCache ??= buildFacts());
const readHome = () => JSON.parse(readFileSync(new URL('./home.json', import.meta.url), 'utf8'));   // V3 のホームページ（<!--FEATURES-->・<!--PAGES-->）
const readStories = () => JSON.parse(readFileSync(new URL('./stories.json', import.meta.url), 'utf8'));   // Stories タブ（<!--STORIES-->）
const demosHtml = () => ({
	name: 'www-demos',
	transformIndexHtml(html) {
		const langs = JSON.parse(readFileSync(new URL('../../packages/world/i18n/langs.json', import.meta.url), 'utf8'));
		return html.replace('<!--DEMOS-->', renderDemos(readDemos())).replace('<!--STORIES-->', renderStories(readStories()))
			.replace('<!--FEATURES-->', renderFeatures(readHome())).replace('<!--PAGES-->', renderPages(readHome()))
			.replace(/<!--CODE (\d) (\w+)-->/g, (_, n, lang) => recipeBlock(+n, lang))   // Get started のコード＝手順書 start-v3.md の片
			.replace('__RELEASE_VERSION__', facts().release.version).replace('__RELEASE_DATE__', facts().release.date)
			.replace('__V3_VERSION__', facts().v3.package.version)
			.replace('__LANG_CODES__', langs.map(l => l.code).join(' ')).replace('__RTL_CODES__', langs.filter(l => l.rtl).map(l => l.code).join(' '));
	},
	// llms.txt の Apps 節も demos.json から（サンプルが増えても目次が古びない）。sitemap.xml も同じ所で（sitemap.js・Issue #308）
	generateBundle() {
		this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: buildSitemap() });
		// V3 に同じ頁が在る物は V3 の頁を載せる（v3-twins.json＝検索も V3 へ集める・2027-01-02）
		const appHref = (href) => TWINS[href.replace(/[?#].*$/, '')]?.v3 ?? href;
		const apps = readDemos().demos.map(d => `- [${d.title}](https://www.ortho-earth.com${appHref(d.href)}): ${d.desc}`).join('\n');
		// AI エージェント向け（2026-11-11）：今の事実（版・公開日・互換の数）は facts.js が正本から数える＝llms.txt の {{…}}・/facts.json・JSON-LD が同じ数を言う
		const f = facts();
		const llms = fillFacts(readFileSync(new URL('./llms.template.txt', import.meta.url), 'utf8').replace('<!--APPS-->', apps), f);
		this.emitFile({ type: 'asset', fileName: 'llms.txt', source: llms });
		this.emitFile({ type: 'asset', fileName: 'llms-full.txt', source: buildLlmsFull(llms) });
		this.emitFile({ type: 'asset', fileName: 'facts.json', source: JSON.stringify(f, null, '\t') + '\n' });
		// MCP サーバー（packages/mcp）が読む資料（2026-11-11）：例ごとの互換の採点・style-spec の性質の状態・公開面の型
		this.emitFile({ type: 'asset', fileName: 'compat.json', source: JSON.stringify(buildCompat()) + '\n' });
		for (const [fileName, source] of Object.entries(refFiles())) this.emitFile({ type: 'asset', fileName, source });
	},
});

// 背景の地球は globe-lite.js（webp 1 枚＋WebGL）＝エンジンは載せない。prefetch.js が geopbf/altpbf で /japan/ の世界データを IDB へ先読みする。
export default defineConfig({
	define: { __SITE_VERSION__: JSON.stringify(SITE_VERSION) },
	plugins: [crossOriginIsolation(), demosHtml(), bootScreen],   // COOP/COEP credentialless＝dev と preview の全リクエスト（旧 server.headers＝dev だけ）。本番は _headers が刻む
	optimizeDeps: {
		exclude: ['common', 'geopbf', 'altpbf', 'native-bucket', 'himekuri', 'pbf', '@ortho-earth/core'],
	},
	server: {
		fs: { allow: ['../..'] },
		// 開発だけ：デモ一覧の iframe（同じオリジンのパス）を開けるよう、デモのパスを中継する＝既定は本番・JAPAN_DEV で /japan/ だけ手元へ
		// （例：JAPAN_DEV=http://localhost:5322 npx vite ＝ apps/ortho-japan の開発サーバー）。本番は同じドメインの別 Worker が返す
		// 鍵は正規表現＝パスの区切りで止める（素の '/globe' は前方一致で /globe-lite.js まで本番へ送り、手元のトップが素の HTML で壊れた・2026-09-25）
		proxy: Object.fromEntries(['/japan', '/globe', '/equal', '/world', '/solar', '/geopbf', '/gishub-jp', '/nl', '/maps', '/docs'].map(p => [`^${p}(/|\\?|$)`, {
			target: (p === '/japan' && process.env.JAPAN_DEV) || 'https://www.ortho-earth.com', changeOrigin: true, secure: true,
		}])),
	},
	worker: { format: 'es' },
	// sourcemap: 'hidden' = .mapは出すがJS末尾に参照を書かない＝実質非公開（gishub-jpと同じ方針）
	// CSS_TARGET＝vite 8 の既定の実体（target esnext で -webkit-backdrop-filter が消えるのを防ぐ・2026-09-25 実測・理由は vite-app.mjs）
	build: { target: 'esnext', cssTarget: CSS_TARGET, sourcemap: 'hidden',
		rollupOptions: { input: { index: 'index.html', v2: 'v2/index.html', start: 'get-started/index.html' } } }   // /＝V3 のホームページ・/v2/＝前のホームページ（2026-12-31）
});
