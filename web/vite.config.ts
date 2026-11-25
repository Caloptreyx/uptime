import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4100",
        changeOrigin: true,
      },
      "/ws": {
        target: "ws://127.0.0.1:4100",
        ws: true,
      },
      "/status/": {
        target: "http://127.0.0.1:4100",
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
