const { defineConfig } = require("vite");
const react = require("@vitejs/plugin-react");
const path = require("path");

/**
 * 外置插件独立打包：把 EnglishHome（含 TranslationReview 及其依赖）编译成
 * 一个自包含的 ESM 产物 plugin.js，React / react-dom 用「宿主替身」避免双实例。
 * 产物放到 .plugin-build/english-learning/plugin.js，再由发布脚本拷贝到插件目录 web/。
 */

// 把构建产出的 .css 资源内联成运行时注入 <style> 的 JS 片段，避免浏览器直接 import css。
function inlineCssPlugin() {
  return {
    name: "plugin-inline-css",
    enforce: "post",
    generateBundle(_options, bundle) {
      const cssAssets = Object.values(bundle).filter(
        (f) => f.type === "asset" && String(f.fileName || "").endsWith(".css"),
      );
      if (!cssAssets.length) return;
      let css = "";
      for (const asset of cssAssets) {
        css += typeof asset.source === "string" ? asset.source : Buffer.from(asset.source).toString("utf8");
        delete bundle[asset.fileName];
      }
      const inject = `(function(){try{var s=document.createElement('style');s.setAttribute('data-plugin','english-learning');s.textContent=${JSON.stringify(
        css,
      )};(document.head||document.documentElement).appendChild(s);}catch(e){}})();\n`;
      for (const chunk of Object.values(bundle)) {
        if (chunk.type === "chunk") chunk.code = inject + chunk.code;
      }
    },
  };
}

const R = (p) => path.resolve(__dirname, p);

module.exports = defineConfig({
  plugins: [react(), inlineCssPlugin()],
  resolve: {
    alias: [
      { find: /^react\/jsx-runtime$/, replacement: R("src/plugin-sdk/jsx-runtime-shim.js") },
      { find: /^react-dom\/client$/, replacement: R("src/plugin-sdk/react-dom-client-shim.js") },
      { find: /^react-dom$/, replacement: R("src/plugin-sdk/react-dom-shim.js") },
      { find: /^react$/, replacement: R("src/plugin-sdk/react-shim.js") },
    ],
  },
  define: {
    // 兜底：任何第三方残留对 process.env.NODE_ENV 的引用都替换成字面量
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  build: {
    outDir: R(".plugin-build/english-learning"),
    emptyOutDir: true,
    cssCodeSplit: false,
    minify: "esbuild",
    target: "esnext",
    lib: {
      entry: R("src/plugin-sdk/english-learning-entry.jsx"),
      formats: ["es"],
      fileName: () => "plugin.js",
    },
    rollupOptions: {
      output: { inlineDynamicImports: true },
    },
  },
});
