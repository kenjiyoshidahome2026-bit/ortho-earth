import { defineConfig } from "vite";
// base "./"＝どのパスに置いても動く。worker は ES モジュール（equaltiles・MLT の復号を中で読む）
export default defineConfig({ base: "./", worker: { format: "es" }, build: { target: "es2022", outDir: "dist" } });
