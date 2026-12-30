// 頁と一緒に配る物（public/ の空の絵・粗い世界・言葉の表）の置き場。V3 自身の頁では頁の隣、ほかの頁の部品の時は part/vite.mjs が決めた場所。
declare const __V3_HOME__: string | undefined;
const HOME = typeof __V3_HOME__ === "undefined" ? "" : __V3_HOME__;
/** public/ の中のファイルの URL。https:// などで始まる物は、そのまま */
export const asset = (path: string): string => new URL(path, new URL(HOME, document.baseURI)).href;
