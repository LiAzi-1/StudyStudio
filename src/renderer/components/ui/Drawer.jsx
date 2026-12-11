import React, { useId } from "react";
import PortalOverlay from "./PortalOverlay.jsx";

export default function Drawer({
  open,
  onClose,
  title,
  description,
  footer = null,
  children,
  side = "right",
  width = 420,
  className = "",
  closeOnOverlay = true,
}) {
  const titleId = useId();
  const descriptionId = useId();

  return (
    <PortalOverlay
      open={open}
      onClose={onClose}
      variant="drawer"
      side={side}
      width={width}
      className={className}
      closeOnOverlay={closeOnOverlay}
      labelledBy={title ? titleId : undefined}
      describedBy={description ? descriptionId : undefined}
    >
      <div className="ui-drawer-head">
        <div>
          {title ? <h3 className="ui-modal-title" id={titleId}>{title}</h3> : null}
          {description ? <p className="ui-modal-desc" id={descriptionId}>{description}</p> : null}
        </div>
        <button type="button" className="ui-drawer-close" onClick={onClose} aria-label="关闭">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div className="ui-drawer-body">{children}</div>
      {footer ? <div className="ui-drawer-foot">{footer}</div> : null}
    </PortalOverlay>
  );
}