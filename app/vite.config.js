import { defineConfig } from "vite";
export default defineConfig({
    // relative base so the built site works from any path (GitHub Pages, etc.)
    base: "./",
    build: {
        outDir: "dist",
        emptyOutDir: true,
    },
});
