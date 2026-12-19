import React from "react";

/**
 * 英语学习插件统一图标：全部使用 24 栅格线性图标，颜色继承 currentColor。
 * 只收录界面实际用到的图标，避免引入整套图标库。
 */
const ICONS = {
  "book-open": (
    <>
      <path d="M12 6.5C10.5 5 8 4.5 4.5 4.8v13.4c3.5-.3 6 .2 7.5 1.7 1.5-1.5 4-2 7.5-1.7V4.8C16 4.5 13.5 5 12 6.5Z" />
      <path d="M12 6.5V20" />
    </>
  ),
  check: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m8.4 12.2 2.5 2.5 4.7-5.1" />
    </>
  ),
  quote: (
    <>
      <path d="M13 5v15" />
      <path d="M17 5v15" />
      <path d="M19 5h-9.5a4.5 4.5 0 0 0 0 9H13" />
    </>
  ),
  grid: (
    <>
      <rect x="4" y="4" width="7" height="7" rx="1.6" />
      <rect x="13" y="4" width="7" height="7" rx="1.6" />
      <rect x="4" y="13" width="7" height="7" rx="1.6" />
      <rect x="13" y="13" width="7" height="7" rx="1.6" />
    </>
  ),
  "file-text": (
    <>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" />
      <path d="M14 3v5h5" />
      <path d="M9 13h6" />
      <path d="M9 17h4" />
    </>
  ),
  "circle-x": (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m9.5 9.5 5 5" />
      <path d="m14.5 9.5-5 5" />
    </>
  ),
  upload: (
    <>
      <path d="M12 16V4" />
      <path d="m7.5 8.5 4.5-4.5 4.5 4.5" />
      <path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
    </>
  ),
  star: <path d="m12 4.6 2.4 4.9 5.4.8-3.9 3.8.9 5.4L12 17l-4.8 2.5.9-5.4-3.9-3.8 5.4-.8L12 4.6Z" />,
  "star-filled": (
    <path
      d="m12 4.6 2.4 4.9 5.4.8-3.9 3.8.9 5.4L12 17l-4.8 2.5.9-5.4-3.9-3.8 5.4-.8L12 4.6Z"
      fill="currentColor"
    />
  ),
  volume: (
    <>
      <path d="M11 5 6.5 9H4v6h2.5L11 19V5Z" />
      <path d="M15 9.2a4 4 0 0 1 0 5.6" />
      <path d="M17.8 6.4a8 8 0 0 1 0 11.2" />
    </>
  ),
  eye: (
    <>
      <path d="M2.8 12S6.2 5.8 12 5.8 21.2 12 21.2 12 17.8 18.2 12 18.2 2.8 12 2.8 12Z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  "eye-off": (
    <>
      <path d="M4 4l16 16" />
      <path d="M9.9 6.1A9.4 9.4 0 0 1 12 5.8c5.8 0 9.2 6.2 9.2 6.2a17.7 17.7 0 0 1-2.4 3.3" />
      <path d="M6.4 7.7A17.4 17.4 0 0 0 2.8 12S6.2 18.2 12 18.2c1.3 0 2.5-.3 3.6-.7" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    </>
  ),
  bell: (
    <>
      <path d="M18 9.2a6 6 0 1 0-12 0c0 3.8-1.5 4.8-1.5 4.8h15S18 13 18 9.2Z" />
      <path d="M10 17.6a2 2 0 0 0 4 0" />
    </>
  ),
  "bell-off": (
    <>
      <path d="M4 4l16 16" />
      <path d="M17 9.2a5.4 5.4 0 0 0-8-4.7" />
      <path d="M6.6 7.4A5.9 5.9 0 0 0 6 9.2c0 3.8-1.5 4.8-1.5 4.8h11" />
      <path d="M10 17.6a2 2 0 0 0 4 0" />
    </>
  ),
  sparkles: (
    <>
      <path d="M11 4l1.4 3.6L16 9l-3.6 1.4L11 14l-1.4-3.6L6 9l3.6-1.4L11 4Z" />
      <path d="M18 14.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z" />
    </>
  ),
  "sparkles-off": (
    <>
      <path d="M4 4l16 16" />
      <path d="M11 4l1.4 3.6L16 9" />
      <path d="M7.6 9.6 6 10.4 9.6 11.8 11 15.4l.9-2.3" />
    </>
  ),
  pencil: (
    <>
      <path d="M15.6 5.4 18.6 8.4 9.2 17.8H6.2v-3l9.4-9.4Z" />
      <path d="m13.6 7.4 3 3" />
    </>
  ),
  "chevron-left": <path d="m14 6-6 6 6 6" />,
  "chevron-right": <path d="m10 6 6 6-6 6" />,
  close: (
    <>
      <path d="M6 6l12 12" />
      <path d="M18 6 6 18" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.4" />
      <path d="m15.8 15.8 4 4" />
    </>
  ),
  inbox: (
    <>
      <path d="M5.5 5h13l1.8 8v4a2 2 0 0 1-2 2H5.7a2 2 0 0 1-2-2v-4L5.5 5Z" />
      <path d="M3.7 13h4.6l1.3 2.2h4.8L15.7 13h4.6" />
    </>
  ),
  layers: (
    <>
      <path d="m12 4 8 4.2-8 4.2-8-4.2L12 4Z" />
      <path d="m4.5 12.4 7.5 4 7.5-4" />
      <path d="m4.5 16.4 7.5 4 7.5-4" />
    </>
  ),
  chart: (
    <>
      <path d="M4 4v16h16" />
      <path d="M8.2 16.4v-4.6" />
      <path d="M12.4 16.4V8.2" />
      <path d="M16.6 16.4V6.4" />
    </>
  ),
};

export const ICON_NAMES = Object.keys(ICONS);

export default function Icon({ name, size = 16, strokeWidth = 1.7, className = "", ...rest }) {
  const glyph = ICONS[name];
  if (!glyph) return null;
  return (
    <svg
      className={`ui-icon${className ? ` ${className}` : ""}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {glyph}
    </svg>
  );
}
