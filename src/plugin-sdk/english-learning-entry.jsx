// 英语学习插件（english-learning）前端入口：默认导出宿主原先的 EnglishHome 页面组件。
// 打包时会被编译成独立的 ESM 产物（web/plugin.js），由宿主通过 plugin:// 运行时加载。
import EnglishHome from "../renderer/pages/english/EnglishHome.jsx";

export default EnglishHome;
