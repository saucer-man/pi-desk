import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { cpSync } from "node:fs";

// PDF.js resolves these files by name at runtime, including in offline builds.
for (const folder of ["cmaps", "standard_fonts", "wasm"]) {
  cpSync(new URL(`../node_modules/pdfjs-dist/${folder}`, import.meta.url),
    new URL(`./public/pdfjs/${folder}`, import.meta.url), {recursive:true});
}

// https://vitejs.dev/config/
export default defineConfig({
  base: "./",
  root: fileURLToPath(new URL(".", import.meta.url)),
  resolve: { alias: { "@": fileURLToPath(new URL("./src/web", import.meta.url)) } },
  optimizeDeps: { include: ["xlsx", "xlsx/dist/cpexcel"] },
  plugins: [react()],
});
