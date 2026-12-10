import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const apiPort = process.env.API_PORT ?? "4310";

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: Number(process.env.WEB_PORT ?? 5310),
    strictPort: true,
    // The browser only talks to Vite; Vite forwards /api to the local server.
    proxy: { "/api": `http://127.0.0.1:${apiPort}` },
  },
});
