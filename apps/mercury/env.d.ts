// 頁の入口（main.ts）の型の補い。window.__map＝console 検証用
/// <reference path="../../packages/equal/src/ambient.d.ts" />
interface Window { __map?: unknown }
