import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ReactFlow, Background, BackgroundVariant, Controls, Handle, Position, ReactFlowProvider, useEdgesState, useNodesState } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { applyGraphAction } from '../../utils/controlGraph.js';
import './controlTheme.css';

const hidden = { width: 8, height: 8, background: 'transparent', border: 'none', opacity: 0 };

function InputNode({ data }) {
  return (
    <div className="ctrl-node input" style={{ width: 88, height: 34, display: 'grid', placeItems: 'center', position: 'relative' }}>
      {data.label}
      <Handle type="source" id="out" position={Position.Right} style={hidden} />
    </div>
  );
}

function OutputNode({ data }) {
  return (
    <div className="ctrl-node output" style={{ width: 88, height: 34, display: 'grid', placeItems: 'center', position: 'relative' }}>
      {data.label}
      <Handle type="target" id="in" position={Position.Left} style={hidden} />
    </div>
  );
}

function BlockNode({ data }) {
  const text = String(data.gain || '1');
  return (
    <div className="ctrl-node" style={{ width: 104, height: 48, display: 'grid', placeItems: 'center', padding: 4, position: 'relative' }}>
      <div style={{ fontSize: 11, fontWeight: 600 }}>{data.label || data.id}</div>
      <div style={{ fontSize: 10, color: 'var(--muted)', maxWidth: 92, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={text}>
        {text.length > 14 ? `${text.slice(0, 14)}…` : text}
      </div>
      <Handle type="target" id="in" position={Position.Left} style={hidden} />
      <Handle type="source" id="out" position={Position.Right} style={hidden} />
    </div>
  );
}

function SumNode({ data }) {
  const signs = Array.isArray(data.signs) && data.signs.length ? data.signs : ['+', '+'];
  return (
    <div className="ctrl-node sum" style={{ width: 40, height: 40, position: 'relative' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 2, fontSize: 10, justifyContent: 'center' }}>
        {signs.map((sign, index) => (
          <span key={`${sign}-${index}`}>{sign}</span>
        ))}
      </div>
      <Handle type="target" id="in" position={Position.Left} style={hidden} />
      <Handle type="source" id="out" position={Position.Right} style={hidden} />
    </div>
  );
}

function TakeoffNode() {
  return (
    <div className="ctrl-node takeoff" style={{ position: 'relative', display: 'grid', placeItems: 'center' }}>
      <span style={{ width: 10, height: 10, borderRadius: '50%', background: 'var(--text)' }} />
      <Handle type="target" id="in" position={Position.Left} style={hidden} />
      <Handle type="source" id="out" position={Position.Right} style={hidden} />
    </div>
  );
}

function VariableNode({ data }) {
  return (
    <div className="ctrl-node" style={{ width: 46, height: 46, borderRadius: '50%', display: 'grid', placeItems: 'center', position: 'relative', fontSize: 11 }}>
      {data.label || data.id}
      <Handle type="target" id="in" position={Position.Left} style={hidden} />
      <Handle type="source" id="out" position={Position.Right} style={hidden} />
    </div>
  );
}

const NODE_TYPES = {
  ctrlInput: InputNode,
  ctrlOutput: OutputNode,
  ctrlBlock: BlockNode,
  ctrlSum: SumNode,
  ctrlTakeoff: TakeoffNode,
  ctrlVar: VariableNode,
};

const TYPE_MAP = {
  input: 'ctrlInput',
  output: 'ctrlOutput',
  block: 'ctrlBlock',
  sum: 'ctrlSum',
  takeoff: 'ctrlTakeoff',
  node: 'ctrlVar',
};

function toFlowNodes(graph) {
  return (graph?.nodes || []).map((node) => ({
    id: node.id,
    type: TYPE_MAP[node.type] || 'ctrlBlock',
    position: { x: Number(node.x) || 0, y: Number(node.y) || 0 },
    data: { id: node.id, label: node.label || node.id, gain: node.gain, signs: node.signs },
    draggable: !node.locked,
  }));
}

function toFlowEdges(graph) {
  return (graph?.edges || []).map((edge) => ({
    id: edge.id,
    source: edge.from,
    target: edge.to,
    sourceHandle: 'out',
    targetHandle: 'in',
    type: 'smoothstep',
    label: edge.gain && edge.gain !== '1' ? edge.gain : '',
    style: { stroke: 'var(--ctrl-axis)', strokeWidth: 1.4 },
    markerEnd: { type: 'arrowclosed', color: 'var(--ctrl-axis)' },
    labelStyle: { fontSize: 10, fill: 'var(--muted)' },
    labelBgStyle: { fill: 'var(--surface)' },
  }));
}

function InnerCanvas({ graph, editable, onChange, onInvalid, onSelect, fitSignal, height = 480 }) {
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const flowNodes = useMemo(() => toFlowNodes(graph), [graph]);
  const flowEdges = useMemo(() => toFlowEdges(graph), [graph]);

  useEffect(() => {
    setNodes(flowNodes);
    setEdges(flowEdges);
  }, [flowNodes, flowEdges, setNodes, setEdges]);

  const commit = useCallback((action) => {
    if (!editable) {
      onInvalid?.('只读模式');
      return;
    }
    const result = applyGraphAction(graph, action, { gridSize: graph.gridSize });
    if (result.ok) onChange(result.graph);
    else onInvalid?.(result.error);
  }, [editable, graph, onChange, onInvalid]);

  const handleDragStop = useCallback((event, node) => {
    commit({ type: 'moveNodesTo', positions: [{ id: node.id, x: node.position.x, y: node.position.y }] });
  }, [commit]);

  return (
    <div style={{ height, width: '100%' }} className="control-diagram">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        nodeTypes={NODE_TYPES}
        onNodeDragStop={handleDragStop}
        onConnect={(params) => commit({ type: 'addEdge', from: params.source, to: params.target, fromPort: 'out', toPort: 'in', gain: '1' })}
        onEdgesDelete={(deleted) => commit({ type: 'deleteEdges', ids: deleted.map((edge) => edge.id) })}
        onNodesDelete={(deleted) => commit({ type: 'deleteNodes', ids: deleted.map((node) => node.id) })}
        onSelectionChange={({ nodes: selected }) => onSelect?.(selected.map((node) => node.id))}
        nodesDraggable={editable}
        nodesConnectable={editable}
        elementsSelectable={editable}
        fitView
        fitViewOptions={{ padding: 0.2 }}
        panOnScroll
        zoomOnPinch
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="var(--ctrl-grid)" />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}

export default function BlockCanvas(props) {
  return (
    <ReactFlowProvider>
      <InnerCanvas {...props} />
    </ReactFlowProvider>
  );
}

export { NODE_TYPES as CONTROL_NODE_TYPES };