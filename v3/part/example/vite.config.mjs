import { defineConfig } from "vite";
import { v3Part } from "../vite.mjs";
export default defineConfig({ root: import.meta.dirname, base: "/part-example/", plugins: [v3Part()] });
