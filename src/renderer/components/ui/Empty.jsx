import React from "react";
import Sticker from "../Sticker.jsx";

export default function Empty({
  icon = null,
  sticker = "point",
  stickerSize,
  title = "暂无内容",
  description = "",
  action = null,
  size = "md",
  className = "",
}) {
  const small = size === "sm";
  return (
    <div className={["ui-empty", small ? "ui-empty--sm" : "", className].filter(Boolean).join(" ")}>
      {icon ? (
        <div className="ui-empty-icon">{icon}</div>
      ) : sticker ? (
        <div className="ui-empty-art">
          <Sticker variant={sticker} size={stickerSize || (small ? 104 : 156)} rotate={-4} />
        </div>
      ) : null}
      <div className="ui-empty-title">{title}</div>
      {description ? <div className="ui-empty-desc">{description}</div> : null}
      {action ? <div className="ui-empty-action">{action}</div> : null}
    </div>
  );
}
