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
  // `vite preview` rejects unknown Host headers by default, which breaks serving
  // the build behind the tailnet reverse proxy. These are the hosts this panel is
  // actually published on; add your own if you mirror it elsewhere.
  preview: {
    port: 4599,
    host: "127.0.0.1",
    allowedHosts: [
      "xm1221-4c8g.tail29e57f.ts.net",
      "xm1221.github.io",
      "localhost",
      "127.0.0.1",
    ],
  },
}));
