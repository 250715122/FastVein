import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    host: true, // 监听所有网卡,允许用局域网 IP 访问
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:8765",
    },
  },
});
