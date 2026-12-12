import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const api = process.env.HIROBA_API ?? "http://localhost:3000";

export default defineConfig(({ command }) => ({
  // built files refer to each other relatively, so the app can be served under any path
  // (PUBLIC_URL=https://example.com/hiroba): the server points index.html at the right place (D52)
  base: command === "build" ? "./" : "/",
  plugins: [
    react(),
    {
      // the bundled fonts (D58): every browser we support reads woff2, so leave out the woff copies
      name: "hiroba-woff2-only",
      enforce: "pre",
      transform(code, id) {
        if (!id.includes("@fontsource") || !id.endsWith(".css")) return null;
        return code.replace(/,\s*url\([^)]*\.woff\)\s*format\('woff'\)/g, "");
      },
    },
  ],
  // "assets/" is the server's image path; keep the build output apart
  build: {
    assetsDir: "static",
    // font slices stay files even when tiny: the CSP allows fonts from 'self' only (no data:), and static exports copy them
    assetsInlineLimit: (file: string) => (file.endsWith(".woff2") ? false : undefined),
  },
  server: {
    host: true,
    port: 5173,
    proxy: {
      "/api": api,
      "/assets": api,
      "/healthz": api,
      "/sync": { target: api.replace(/^http/, "ws"), ws: true },
    },
  },
  preview: { host: true, port: 4173 },
}));
