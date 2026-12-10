import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const api = process.env.HIROBA_API ?? "http://localhost:3000";

export default defineConfig({
  plugins: [react()],
  // "assets/" is the server's image path; keep the build output apart
  build: { assetsDir: "static" },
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
});
