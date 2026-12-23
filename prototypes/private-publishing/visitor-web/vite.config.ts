import { defineConfig } from "vite";

export default defineConfig({
  base: "/gallery/",
  server: {
    proxy: { "/api": "http://127.0.0.1:18081" },
  },
});
