// 頁の入口の型の補い（検証用の窓の手すり）
interface Window { __studio?: unknown }
/** 公開版（www.ortho-earth.com/studio/＝サーバー無し）か。vite.config.js が決める */
declare const __STUDIO_WEB__: boolean;
