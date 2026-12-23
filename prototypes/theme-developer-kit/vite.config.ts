import { defineConfig } from "vite";
export default defineConfig({
  server: {
    host: "127.0.0.1",
    fs: { strict: true, allow: ["."] },
    cors: false,
  },
  preview: { host: "127.0.0.1", cors: false },
});
