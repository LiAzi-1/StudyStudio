import React from "react";
import cheer from "../assets/luo-xueqian/clean-fix/u02.webp";
import point from "../assets/luo-xueqian/clean-fix/u05.webp";
import pair from "../assets/luo-xueqian/clean-fix/u09.webp";
import write from "../assets/luo-xueqian/clean-fix/u04.webp";
import faces from "../assets/luo-xueqian/clean-fix/u03.webp";
import outdoor from "../assets/luo-xueqian/clean-fix/u07.webp";
import study from "../assets/luo-xueqian/clean-fix/u06.webp";
import reading from "../assets/luo-xueqian/clean-fix/u08.webp";
import gather from "../assets/luo-xueqian/clean-fix/u10.webp";
import shop from "../assets/luo-xueqian/clean-fix/u11.webp";
import duo from "../assets/luo-xueqian/clean-fix/u12.webp";
import headpat from "../assets/luo-xueqian/clean-fix/u13.webp";
import rawDesk from "../assets/luo-xueqian/raw/r_desk.jpg";
import rawFocus from "../assets/luo-xueqian/raw/r_focus.jpg";
import rawSteps from "../assets/luo-xueqian/raw/r_steps.jpg";
import rawTable from "../assets/luo-xueqian/raw/r_table.jpg";
import rawTrio from "../assets/luo-xueqian/raw/r_trio.jpg";

/**
 * 学前篇小贴纸：只做点缀，不承担版式。
 * shape: chip（圆形贴纸）| photo（拍立得相纸）| rect（圆角矩形）
 * variant（人物/场景，尽量分散使用避免重复）：
 *   cheer 欢呼 / point 指向 / pair 并肩 / write 伏案 / faces 表情 / outdoor 户外
 *   study 伏案学习 / reading 看书习字 / gather 门口闲聊 / shop 逛店 / duo 双格读写 / headpat 摸头
 *   desk 伏案写字 / focus 认真书写 / steps 台阶小憩 / lowtable 矮桌苦读 / trio 便利店门口
 */
const ART = {
  cheer, point, pair, write, faces, outdoor, study, reading, gather, shop, duo, headpat,
  desk: rawDesk, focus: rawFocus, steps: rawSteps, lowtable: rawTable, trio: rawTrio,
};


export default function Sticker({
  variant = "cheer",
  size = 64,
  shape = "chip",
  rotate = 0,
  tape = false,
  className = "",
  style,
  alt = "",
  zoom = 1,
  focus = "50% 50%",
}) {
  const src = ART[variant] || cheer;
  const cls = ["sticker", `sticker--${shape}`, tape ? "has-tape" : "", className]
    .filter(Boolean)
    .join(" ");
  const img = (
    <img
      src={src}
      alt={alt}
      aria-hidden={alt ? undefined : "true"}
      draggable="false"
      style={zoom !== 1 ? { transform: `scale(${zoom})`, transformOrigin: focus } : undefined}
    />
  );
  return (
    <span className={cls} style={{ "--sticker-size": `${size}px`, "--sticker-rotate": `${rotate}deg`, ...style }}>
      {tape ? <i className="sticker-tape" aria-hidden="true" /> : null}
      {zoom !== 1 ? <span className="sticker-media">{img}</span> : img}
    </span>
  );
}
