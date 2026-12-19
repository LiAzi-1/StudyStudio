/* StudyStudio 下载页数据与渲染。
 * 数据内联，避免 file:// 预览时 fetch 失败；更新版本时改这里即可。 */
const APP_REPO = "https://github.com/LiAzi-1/StudyStudio";

const DATA = {
  releases: [
    {
      version: "0.8.1",
      date: "2026-12-19",
      size: 161820253,
      file: "StudyStudio-0.8.1-win-x64.exe",
      latest: true,
      notes: "修复全新安装英语学习插件缺失（内置模板+首启自动安装），补齐英语插件下载渠道。",
    },
    {
      version: "0.8.0",
      date: "2026-12-19",
      size: 159940939,
      file: "StudyStudio-0.8.0-win-x64.exe",
      latest: false,
      notes: "英语插件升级为外置插件，新增外刊 AI 出题、学习诊断、记忆树词网与移动端。",
    },
    {
      version: "0.7.8",
      date: "2026-12-11",
      size: 156324823,
      file: "StudyStudio-0.7.8-win-x64.exe",
      latest: false,
      notes: "英语插件联网释义、浮窗协同与小测提示体验。",
    },
    {
      version: "0.7.1",
      date: "2026-11-19",
      size: null,
      file: "StudyStudio-0.7.1-win-x64.exe",
      latest: false,
      notes: "相量图新增定性分析模板与分步作图，完善 AI 助教会话、分析缓存与题目参考答案。",
    },
  ],
  plugins: [
    {
      id: "english-learning",
      name: "英语学习插件",
      short: "英",
      version: "0.2.0",
      minAppVersion: "0.8.1",
      repo: "https://github.com/LiAzi-1/studystudio-plugin-english-learning",
      desc: "把考点词组整理成默写卡片，按 FSRS 安排复习；支持真题卷结构化阅读、长难句解析与英译中练习。",
      tags: ["英语", "默写", "FSRS"],
    },
    {
      id: "circuit-diagram",
      name: "电路图绘制",
      short: "电",
      version: "1.0.0",
      minAppVersion: "0.7.6",
      repo: "https://github.com/LiAzi-1/studystudio-plugin-circuit-diagram",
      desc: "把题干或图片转成元件连接图、母线支路或电力系统接线图，并完成电路求解与稳态计算。",
      tags: ["电路", "电力系统"],
    },
    {
      id: "electrical-machines-diagram",
      name: "电机学图示",
      short: "机",
      version: "1.0.0",
      minAppVersion: "0.7.6",
      repo: "https://github.com/LiAzi-1/studystudio-plugin-electrical-machines-diagram",
      desc: "绘制电压 / 电流相量图，输出同步发电机的定性相量轨迹与分步作图。",
      tags: ["电机学", "相量图"],
    },
    {
      id: "automation-diagram",
      name: "自动控制原理绘图",
      short: "控",
      version: "1.0.0",
      minAppVersion: "0.7.6",
      repo: "https://github.com/LiAzi-1/studystudio-plugin-automation-diagram",
      desc: "把方框图、传递函数题转成伯德图、奈奎斯特图、根轨迹等结构化图形，完成化简与指标计算。",
      tags: ["自动控制", "频域"],
    },
    {
      id: "math-diagram",
      name: "高等数学图示",
      short: "数",
      version: "1.0.0",
      minAppVersion: "0.7.8",
      repo: "https://github.com/LiAzi-1/studystudio-plugin-math-diagram",
      desc: "把函数、极限、导数、积分、级数与微分方程题转成结构化 2D 图示，辅助理解题意。",
      tags: ["高等数学", "函数图像"],
    },
  ],
  changelog: [
    {
      version: "0.8.1",
      date: "2026-12-19",
      summary: "修复全新安装英语学习插件缺失，补齐英语插件下载渠道。",
      items: [
        "安装包内置英语学习插件模板（web/plugin.js + 离线词典，data/dict），首次启动自动安装到插件根",
        "启动自动安装只补缺失目录，不覆盖已有用户数据，并尊重删除记录",
        "新增英语学习插件独立下载仓库 studystudio-plugin-english-learning 并在下载站加入口",
      ],
    },
    {
      version: "0.8.0",
      date: "2026-12-19",
      summary: "英语学习插件升级为外置插件，新增外刊 AI 出题、学习诊断、记忆树词网与移动端。",
      items: [
        "外置插件体系：plugin:// 运行时加载插件前端、插件 SDK 与独立打包",
        "外刊文章 AI 出题、阅读 AI 讲评、学习诊断报告、错词诊断与词库 AI 批处理",
        "记忆树离线词网、权威词根词缀、内置四六级考研词库",
        "移动端英语学习中心与学习页、搭配/近义拆分、写作资料导入",
      ],
    },
    {
      version: "0.7.8",
      date: "2026-12-11",
      summary: "补齐英语学习插件的联网释义、浮窗协同与小测提示体验。",
      items: [
        "单词浮窗新增联网释义，并与词典浮窗协同",
        "小测提示分级：首字母预填、逐格填充、退格回退",
        "例句挖空覆盖率提升到 85% 以上",
      ],
    },
    {
      version: "0.7.7",
      date: "2026-11-27",
      summary: "学习数据与插件存储分离，补齐英语插件独立数据目录与双端同步。",
      items: [
        "插件统一放在独立插件根，可重新指定",
        "新增插件根路径安全校验",
      ],
    },
  ],
};

function formatSize(bytes) {
  if (!bytes) return "";
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(0)} MB`;
}

function formatDate(date) {
  if (!date) return "历史版本";
  return date.replace(/-/g, ".");
}

function releaseUrl(item) {
  // 最新版走 latest 别名，不依赖 tag 命名；历史版本用固定 tag。
  if (item.latest) return `${APP_REPO}/releases/latest/download/${item.file}`;
  return `${APP_REPO}/releases/download/v${item.version}/${item.file}`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderPrimary() {
  const latest = DATA.releases.find((r) => r.latest) || DATA.releases[0];
  const btn = document.getElementById("primary-download");
  const meta = document.getElementById("primary-meta");
  if (btn) {
    btn.href = releaseUrl(latest);
    const label = btn.childNodes[btn.childNodes.length - 1];
    if (label && label.nodeType === Node.TEXT_NODE) {
      label.textContent = ` 下载 Windows 版 · v${latest.version}`;
    }
  }
  if (meta) {
    const size = formatSize(latest.size);
    meta.textContent = `Windows 10 / 11 · x64${size ? " · 约 " + size : ""} · 安装包托管在 GitHub Releases`;
  }
  const fv = document.getElementById("footer-version");
  if (fv) fv.textContent = `© ${new Date().getFullYear()} StudyStudio · 当前版本 v${latest.version}`;
}

function renderDownloads() {
  const host = document.getElementById("app-downloads");
  if (!host) return;
  host.textContent = "";
  DATA.releases.forEach((item) => {
    const card = el("div", "download-card" + (item.latest ? " is-latest" : ""));
    const top = el("div", "dl-top");
    top.appendChild(el("span", "dl-version", `v${item.version}`));
    if (item.latest) top.appendChild(el("span", "badge", "最新"));
    else top.appendChild(el("span", "badge neutral", "历史版本"));
    card.appendChild(top);
    card.appendChild(el("div", "dl-meta", `Windows x64 · ${formatDate(item.date)}${item.size ? " · " + formatSize(item.size) : ""}`));
    card.appendChild(el("p", "plugin-desc", item.notes || ""));
    const cta = el("div", "dl-cta");
    const a = el("a", "btn btn-primary", "下载安装包");
    a.href = releaseUrl(item);
    a.setAttribute("download", "");
    cta.appendChild(a);
    card.appendChild(cta);
    host.appendChild(card);
  });
}

function renderPlugins() {
  const host = document.getElementById("plugin-grid");
  if (!host) return;
  host.textContent = "";
  DATA.plugins.forEach((p) => {
    const card = el("div", "plugin-card");
    const head = el("div", "plugin-head");
    head.appendChild(el("div", "plugin-icon", p.short));
    const title = el("div", "plugin-title");
    title.appendChild(el("span", "plugin-name", p.name));
    title.appendChild(el("span", "plugin-sub", `v${p.version} · 需应用 v${p.minAppVersion}+`));
    head.appendChild(title);
    card.appendChild(head);
    card.appendChild(el("p", "plugin-desc", p.desc));
    const foot = el("div", "plugin-foot");
    const tags = el("div", "plugin-tags");
    (p.tags || []).forEach((t) => tags.appendChild(el("span", "tag", t)));
    foot.appendChild(tags);
    const link = el("a", "plugin-link", "插件下载 →");
    link.href = `${p.repo}/releases/latest`;
    link.target = "_blank";
    link.rel = "noopener";
    foot.appendChild(link);
    card.appendChild(foot);
    host.appendChild(card);
  });
}

function renderChangelog() {
  const host = document.getElementById("changelog-list");
  if (!host) return;
  host.textContent = "";
  DATA.changelog.forEach((entry) => {
    const item = el("div", "log-item");
    const head = el("div", "log-head");
    head.appendChild(el("span", "log-version", `v${entry.version}`));
    if (entry.date) head.appendChild(el("span", "log-date", entry.date));
    item.appendChild(head);
    if (entry.summary) item.appendChild(el("p", "log-summary", entry.summary));
    if (entry.items && entry.items.length) {
      const ul = el("ul", "log-list");
      entry.items.forEach((t) => ul.appendChild(el("li", "", t)));
      item.appendChild(ul);
    }
    host.appendChild(item);
  });
}

function init() {
  renderPrimary();
  renderDownloads();
  renderPlugins();
  renderChangelog();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}