import React from "react";

export function ToolbarGroup({ className = "", children, ...rest }) {
  return (
    <div className={["ui-toolbar-group", className].filter(Boolean).join(" ")} {...rest}>
      {children}
    </div>
  );
}

export default function Toolbar({ className = "", children, ...rest }) {
  return (
    <div className={["ui-toolbar", className].filter(Boolean).join(" ")} {...rest}>
      {children}
    </div>
  );
}