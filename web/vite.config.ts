import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { resolve } from "node:path";

// 产物落在仓库根的 dist/web,由控制台同源托管(03 §9)
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@shared": resolve(import.meta.dirname, "../src/shared"),
    },
  },
  build: {
    outDir: "../dist/web",
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      // 写接口与 WebSocket 都走控制台。代理默认改写 Host（changeOrigin），
      // 控制台的跨站校验比对 Origin 与 Host——不同源就拒写，故把 Origin 一并改写成
      // 目标源。`ws: true` 是会话屏的 AG-UI over WebSocket 通道所需。
      "/api": {
        target: "http://127.0.0.1:8787",
        ws: true,
        changeOrigin: true,
        headers: { origin: "http://127.0.0.1:8787" },
      },
      // 安装脚本由控制台下发,开发期与生产同源路径
      "/artifacts": "http://127.0.0.1:8787",
    },
  },
});
