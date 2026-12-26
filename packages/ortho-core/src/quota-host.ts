// 読みの回数に上限のある置き場（huggingface.co＝1 つの IP から 5 分 3,000 回まで）。依存なし＝dem-src が pmtiles-src を読まずに見分けられる
const QUOTA_HOST = /^https:\/\/(?:[\w-]+\.)*(?:huggingface\.co|hf\.co)\//i;
export const isQuotaHost = (src: string): boolean => QUOTA_HOST.test(src);
export const isQuotaPMTiles = (url: string): boolean => url.startsWith("pmtiles://") && isQuotaHost(url.slice("pmtiles://".length));
