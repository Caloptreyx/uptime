import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Dev proxy target; override with UPTIME_API_URL to point the dev server at another Uptime server.
const apiTarget = process.env.UPTIME_API_URL || "http://127.0.0.1:4100";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: apiTarget,
        changeOrigin: true,
      },
      "/ws": {
        target: apiTarget.replace(/^http/, "ws"),
        ws: true,
      },
      "/status/": {
        target: apiTarget,
        changeOrigin: true,
        bypass(req) {
          // Only proxy machine endpoints (.json, .svg, .xml); let React Router render HTML status pages
          const url = req.url || "";
          if (
            url.endsWith(".json") ||
            url.endsWith(".svg") ||
            url.endsWith(".xml")
          ) {
            return undefined;
          }
          return "/index.html";
        },
      },
    },
  },
});
