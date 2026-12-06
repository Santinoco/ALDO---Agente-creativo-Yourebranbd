// El grafo del agente (creative/graph.py) dibujado con React Flow. Los nodos
// son los de LangGraph más una tarjeta por tool; la reproducción enciende cada
// nodo y manda una partícula por la arista que recorrió el turno.

import { useEffect, useMemo } from "react";
import {
  BaseEdge,
  Background,
  type Edge,
  type EdgeProps,
  getBezierPath,
  Handle,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useStore,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { motion } from "framer-motion";
import type { GraphNodeId, PathStep, Tone } from "../lib/trace";
import { TONE_HEX } from "../lib/trace";

/** Tools registradas en creative/tools.py, en el orden en que se dibujan. */
export const KNOWN_TOOLS = [
  "get_brand_info",
  "get_previous_posts",
  "load_skill",
  "generate_ideas",
  "refine_idea",
  "check_similarity",
  "save_ideas_to_notion",
  "plan_video_edit",
  "render_video",
];

const CORE: { id: GraphNodeId; label: string; sub: string; icon: string; x: number; y: number; tone: Tone }[] = [
  { id: "start", label: "START", sub: "mensaje entrante", icon: "▸", x: 0, y: 190, tone: "neutral" },
  { id: "call_model", label: "call_model", sub: "el modelo decide", icon: "◆", x: 190, y: 190, tone: "model" },
  { id: "await_approval", label: "await_approval", sub: "pausa humana", icon: "⏸", x: 400, y: 40, tone: "pause" },
  { id: "run_tools", label: "run_tools", sub: "ejecuta tools", icon: "⚙", x: 420, y: 190, tone: "tool" },
  { id: "step_limit", label: "step_limit", sub: "tope de pasos", icon: "■", x: 400, y: 340, tone: "bad" },
  { id: "end", label: "END", sub: "respuesta final", icon: "●", x: 190, y: 360, tone: "neutral" },
  { id: "smalltalk", label: "smalltalk", sub: "cortesía, sin modelo", icon: "☺", x: 0, y: 360, tone: "good" },
];

const CORE_EDGES: [GraphNodeId, GraphNodeId][] = [
  ["start", "call_model"],
  ["start", "smalltalk"],
  ["smalltalk", "end"],
  ["call_model", "run_tools"],
  ["call_model", "await_approval"],
  ["call_model", "step_limit"],
  ["call_model", "end"],
  ["await_approval", "run_tools"],
  ["run_tools", "call_model"],
  ["step_limit", "end"],
];

type NodeData = {
  label: string;
  sub: string;
  icon: string;
  tone: Tone;
  state: "idle" | "visited" | "active";
  visits: number;
  live: boolean;
  isTool: boolean;
  caption?: string;
};

function AgentNode({ data }: NodeProps<Node<NodeData>>) {
  const color = TONE_HEX[data.tone];
  const active = data.state === "active";
  const visited = data.state !== "idle";
  return (
    <motion.div
      animate={{ scale: active ? 1.08 : 1, opacity: visited || data.live ? 1 : 0.45 }}
      transition={{ type: "spring", stiffness: 320, damping: 22 }}
      className={`relative rounded-xl border px-3 py-2 backdrop-blur ${data.isTool ? "min-w-[150px]" : "min-w-[130px]"}`}
      style={{
        background: active ? `${color}22` : "rgba(27,26,26,.96)",
        borderColor: visited ? color : "#454343",
        boxShadow: active ? `0 0 0 1px ${color}, 0 0 28px ${color}88` : visited ? `0 0 12px ${color}33` : "none",
      }}
    >
      {(active || data.live) && (
        <motion.span
          className="absolute inset-0 rounded-xl"
          style={{ border: `1px solid ${color}` }}
          initial={{ opacity: 0.8, scale: 1 }}
          animate={{ opacity: 0, scale: 1.25 }}
          transition={{ duration: 1.2, repeat: Infinity }}
        />
      )}
      <Handle type="target" position={Position.Left} className="!opacity-0" />
      <Handle type="source" position={Position.Right} className="!opacity-0" />
      <Handle id="top" type="source" position={Position.Top} className="!opacity-0" />
      <Handle id="bottom" type="source" position={Position.Bottom} className="!opacity-0" />
      <Handle id="ttop" type="target" position={Position.Top} className="!opacity-0" />
      <Handle id="tbottom" type="target" position={Position.Bottom} className="!opacity-0" />
      <div className="flex items-center gap-2">
        <span className="grid h-6 w-6 place-items-center rounded-md text-xs" style={{ background: `${color}26`, color }}>
          {data.icon}
        </span>
        <div className="min-w-0">
          <div className="font-mono text-[12px] leading-tight text-slate-100">{data.label}</div>
          <div className="truncate text-[10px] leading-tight text-slate-400">{data.caption ?? data.sub}</div>
        </div>
        {data.visits > 0 && (
          <span className="ml-auto rounded-full px-1.5 font-mono text-[10px]" style={{ background: `${color}33`, color }}>
            ×{data.visits}
          </span>
        )}
      </div>
    </motion.div>
  );
}

type EdgeData = { state: "idle" | "visited" | "active"; color: string; pulse: number };

function FlowEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data }: EdgeProps<Edge<EdgeData>>) {
  const [path] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const state = data?.state ?? "idle";
  const color = data?.color ?? "#5a5857";
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        style={{
          stroke: state === "idle" ? "#454343" : color,
          strokeWidth: state === "active" ? 2.4 : state === "visited" ? 1.6 : 1,
          strokeDasharray: state === "idle" ? "4 4" : undefined,
          opacity: state === "idle" ? 0.7 : 1,
          transition: "stroke .3s, stroke-width .3s",
        }}
      />
      {state === "active" && (
        <g key={data?.pulse}>
          <circle r="5" fill={color} style={{ filter: `drop-shadow(0 0 6px ${color})` }}>
            <animateMotion dur="0.7s" repeatCount="1" fill="freeze" path={path} />
          </circle>
          <circle r="2.5" fill="#fff">
            <animateMotion dur="0.7s" repeatCount="1" fill="freeze" path={path} />
          </circle>
        </g>
      )}
    </>
  );
}

const nodeTypes = { agent: AgentNode };
const edgeTypes = { flow: FlowEdge };

/** Arista que representa el paso de `from` a `to` en el dibujo. */
function edgeFor(from: GraphNodeId, to: GraphNodeId): string | null {
  const isTool = (n: string) => n.startsWith("tool:");
  if (isTool(to)) return `run_tools->${to}`;
  if (isTool(from) && to === "call_model") return "run_tools->call_model";
  if (isTool(from) && to === "await_approval") return "call_model->await_approval";
  if (isTool(from)) return null;
  return `${from}->${to}`;
}

interface Props {
  path: PathStep[];
  cursor: number;
  live: boolean;
  extraTools: string[];
}

function GraphInner({ path, cursor, live, extraTools }: Props) {
  const tools = useMemo(() => [...KNOWN_TOOLS, ...extraTools.filter((t) => !KNOWN_TOOLS.includes(t))], [extraTools]);

  const { nodes, edges } = useMemo(() => {
    const shown = live ? [] : path.slice(0, cursor + 1);
    const visits = new Map<string, number>();
    for (const s of shown) visits.set(s.node, (visits.get(s.node) ?? 0) + 1);
    const current = live ? null : shown[shown.length - 1];
    const traversed = new Set<string>();
    for (let i = 1; i < shown.length; i++) {
      const e = edgeFor(shown[i - 1].node, shown[i].node);
      if (e) traversed.add(e);
      // Volver de una tool al modelo pasa por run_tools.
      if (shown[i - 1].node.startsWith("tool:") && !shown[i].node.startsWith("tool:")) traversed.add(`run_tools->${shown[i].node}`);
      if (shown[i].node.startsWith("tool:") && !shown[i - 1].node.startsWith("tool:") && shown[i - 1].node !== "run_tools") traversed.add(`${shown[i - 1].node}->run_tools`);
    }
    const activeEdge = !live && cursor > 0 && path[cursor] ? edgeFor(path[cursor - 1].node, path[cursor].node) : null;
    const liveNodes = new Set<string>(live ? ["call_model"] : []);

    const stateOf = (id: string): NodeData["state"] => (current?.node === id ? "active" : visits.has(id) ? "visited" : "idle");

    const nodes: Node<NodeData>[] = CORE.map((n) => ({
      id: n.id,
      type: "agent",
      position: { x: n.x, y: n.y },
      draggable: false,
      data: {
        label: n.label,
        sub: n.sub,
        icon: n.icon,
        tone: current?.node === n.id ? current.tone : n.tone,
        state: stateOf(n.id),
        visits: visits.get(n.id) ?? 0,
        live: liveNodes.has(n.id),
        isTool: false,
        caption: live && n.id === "call_model" ? "pensando…" : current?.node === n.id ? current.label : undefined,
      },
    }));
    const spacing = Math.min(46, 420 / Math.max(1, tools.length - 1));
    tools.forEach((tool, i) => {
      const id = `tool:${tool}`;
      nodes.push({
        id,
        type: "agent",
        position: { x: 660, y: 10 + i * spacing },
        draggable: false,
        data: {
          label: tool,
          sub: "tool",
          icon: "⚙",
          tone: current?.node === id ? current.tone : "tool",
          state: stateOf(id),
          visits: visits.get(id) ?? 0,
          live: false,
          isTool: true,
          caption: current?.node === id ? current.label : undefined,
        },
      });
    });

    const edgeState = (id: string): EdgeData["state"] => (id === activeEdge ? "active" : traversed.has(id) ? "visited" : "idle");
    const colorFor = (target: string) => {
      if (target.startsWith("tool:") || target === "run_tools") return TONE_HEX.tool;
      if (target === "await_approval") return TONE_HEX.pause;
      if (target === "step_limit") return TONE_HEX.bad;
      if (target === "smalltalk") return TONE_HEX.good;
      return TONE_HEX.model;
    };
    const handles: Record<string, { sourceHandle?: string; targetHandle?: string }> = {
      "start->smalltalk": { sourceHandle: "bottom", targetHandle: "ttop" },
      "call_model->await_approval": { sourceHandle: "top" },
      "call_model->step_limit": { sourceHandle: "bottom" },
      "call_model->end": { sourceHandle: "bottom", targetHandle: "ttop" },
      "await_approval->run_tools": { sourceHandle: "bottom", targetHandle: "ttop" },
      "run_tools->call_model": { sourceHandle: "bottom", targetHandle: "tbottom" },
      "step_limit->end": { sourceHandle: "bottom", targetHandle: "tbottom" },
    };
    const edges: Edge<EdgeData>[] = [
      ...CORE_EDGES.map(([s, t]) => [s, t] as [string, string]),
      ...tools.map((tool) => ["run_tools", `tool:${tool}`] as [string, string]),
    ].map(([s, t]) => {
      const id = `${s}->${t}`;
      return {
        id,
        source: s,
        target: t,
        type: "flow",
        ...handles[id],
        data: { state: edgeState(id), color: colorFor(t), pulse: cursor },
      };
    });
    return { nodes, edges };
  }, [path, cursor, live, tools]);

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      fitView
      fitViewOptions={{ padding: 0.12 }}
      proOptions={{ hideAttribution: true }}
      nodesConnectable={false}
      elementsSelectable={false}
      zoomOnScroll={false}
      panOnDrag
      minZoom={0.4}
    >
      <Background color="#3a3939" gap={22} size={1.2} />
      <AutoFit />
    </ReactFlow>
  );
}

/**
 * `fitView` de React Flow encuadra solo al montar. Como el panel cambia de alto
 * al prender o apagar vistas, se vuelve a encuadrar cada vez que cambia el tamaño.
 */
function AutoFit() {
  const { fitView } = useReactFlow();
  const width = useStore((st) => st.width);
  const height = useStore((st) => st.height);
  useEffect(() => {
    if (!width || !height) return;
    const id = requestAnimationFrame(() => fitView({ padding: 0.12, duration: 250 }));
    return () => cancelAnimationFrame(id);
  }, [width, height, fitView]);
  return null;
}

export default function GraphView(props: Props) {
  return (
    <ReactFlowProvider>
      <GraphInner {...props} />
    </ReactFlowProvider>
  );
}
