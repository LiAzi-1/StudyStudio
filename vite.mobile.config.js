const { defineConfig } = require("vite");
const react = require("@vitejs/plugin-react");
const path = require("path");

/** 单独的移动端构建产物，供 Capacitor Android 壳加载（dist-mobile/mobile.html）。 */
module.exports = defineConfig({
  base: "./",
  plugins: [react()],
  root: path.resolve(__dirname, "src/renderer"),
  publicDir: path.resolve(__dirname, "src/renderer/public"),
  build: {
    outDir: path.resolve(__dirname, "dist-mobile"),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: path.resolve(__dirname, "src/renderer/mobile.html")
      }
    }
  }
});