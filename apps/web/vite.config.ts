import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * `base` is the GitHub Pages sub-path. The tailnet mirror serves the same build
 * from the site root, so the panel uses relative asset URLs wherever it can and
 * only the router-free single page needs the base.
 */
export default defineConfig(({ mode }) => ({
  base: mode === "development" ? "/" : "/voxel-buildkit/",
  plugins: [react()],
  worker: { format: "es" },
  build: {
    target: "es2022",
    assetsInlineLimit: 0, // keep PNG textures as files so the cache works
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
  },
  server: { port: 5173 },
}));
