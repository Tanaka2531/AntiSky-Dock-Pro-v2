import { defineConfig } from "vite";
import { resolve } from "path";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    target: "es2022",
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        calendar: resolve(__dirname, "calendar.html"),
        preview: resolve(__dirname, "preview.html"),
        contextmenu: resolve(__dirname, "contextmenu.html"),
        settings: resolve(__dirname, "settings.html"),
        notifications: resolve(__dirname, "notifications.html"),
        restore: resolve(__dirname, "restore.html"),
        launcher: resolve(__dirname, "launcher.html"),
        island: resolve(__dirname, "island.html"),
        snip: resolve(__dirname, "snip.html"),
        desktopwidget: resolve(__dirname, "desktopwidget.html"),
      },
    },
  },
});
