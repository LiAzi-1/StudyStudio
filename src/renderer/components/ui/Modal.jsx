import React, { useId } from "react";
import PortalOverlay from "./PortalOverlay.jsx";

export default function Modal({
  open,
  onClose,
  title,
  description,
  footer = null,
  children,
  width = 520,
  className = "",
  closeOnOverlay = true,
}) {
  const titleId = useId();
  const descriptionId = useId();

  return (
    <PortalOverlay
      open={open}
      onClose={onClose}
      variant="modal"
      width={width}
      className={className}
      closeOnOverlay={closeOnOverlay}
      labelledBy={title ? titleId : undefined}
      describedBy={description ? descriptionId : undefined}
    >
      {title || description ? (
        <div className="ui-modal-head">
          {title ? <h3 className="ui-modal-title" id={titleId}>{title}</h3> : null}
          {description ? <p className="ui-modal-desc" id={descriptionId}>{description}</p> : null}
        </div>
      ) : null}
      <div className="ui-modal-body">{children}</div>
      {footer ? <div className="ui-modal-foot">{footer}</div> : null}
    </PortalOverlay>
  );
}