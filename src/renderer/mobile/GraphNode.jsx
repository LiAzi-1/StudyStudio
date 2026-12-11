import React, { useState } from 'react';

export default function GraphNode({ node, depth = 0, onSelect }) {
  const [expanded, setExpanded] = useState(depth === 0);
  const children = Array.isArray(node.children) ? node.children : [];
  const hasChildren = children.length > 0;

  return (
    <div className="m-graph-branch">
      <button
        type="button"
        className={`m-graph-row${depth === 0 ? ' root' : ''}`}
        onClick={() => { if (hasChildren) setExpanded((value) => !value); }}
      >
        <span className={`m-graph-dot ${node.type || ''}`} />
        <span className="m-graph-label">{node.label}</span>
        <span className="m-graph-count">{node.count}</span>
        {hasChildren ? <span className="m-graph-arrow">{expanded ? '▾' : '▸'}</span> : null}
        {node.count > 0 && node.category ? (
          <span
            className="m-graph-open"
            role="button"
            tabIndex={0}
            onClick={(event) => { event.stopPropagation(); onSelect?.(node); }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                event.stopPropagation();
                onSelect?.(node);
              }
            }}
          >
            去练
          </span>
        ) : null}
      </button>
      {expanded && hasChildren ? (
        <div className="m-graph-children">
          {children.map((child) => (
            <GraphNode key={child.id} node={child} depth={depth + 1} onSelect={onSelect} />
          ))}
        </div>
      ) : null}
    </div>
  );
}