import "@xyflow/react/dist/style.css";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Maximize2Icon,
  MinusIcon,
  PlusIcon,
  Redo2Icon,
  Undo2Icon,
} from "lucide-react";
import {
  type Edge,
  Handle,
  type Node,
  type NodeProps,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesStore,
  useReactFlow,
  useReactFlowStoreApi,
  useViewportStore,
} from "@xyflow/react";
import ELK from "elkjs/lib/elk-api.js";
import { useFocusThroughRedraws } from "./use-focus-through-redraws.ts";
import { CanvasFrame, CanvasPanHint } from "@/components/workflow/canvas-frame";
import { Button } from "@/components/ui/button";
import {
  type CanvasBlock,
  type CanvasGraph,
  elkGraph,
  END_SIZE,
  type Placement,
  placements,
  type Size,
  STEP_SIZE,
  WIRE_LENGTH,
  editorFitZoom,
} from "./canvas-graph.ts";
import {
  type CanvasRest,
  revealRunStep,
  revealSelected,
  viewBefore,
} from "./canvas-reveal.ts";

export type WorkflowCanvasProps = Readonly<{
  graph: CanvasGraph;
  mode: "page" | "editor";
  renderBlock: (block: CanvasBlock) => ReactNode;
  renderAdd: (block: CanvasBlock) => ReactNode;
  selectedId: string | null;
  onClear?: (() => void) | undefined;
  view?: string | undefined;
  history?: CanvasHistory | undefined;
  readable?: boolean | undefined;
  focusId?: string | null | undefined;
  labels: Readonly<
    {
      canvas: string;
      zoomIn: string;
      zoomOut: string;
      fit: string;
      drag: string;
      undo: string;
      redo: string;
      zoom: (percent: number) => string;
    }
  >;
}>;

export type CanvasHistory = Readonly<{
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
}>;

type Render = Pick<WorkflowCanvasProps, "renderBlock" | "renderAdd">;
const RenderContext = createContext<Render>({
  renderBlock: () => null,
  renderAdd: () => null,
});

const PAD = 16;
const PANEL_CLEARANCE = 24;
const PAGE_MIN_ZOOM = 0.6;
const FIT_FLOOR = 0.75;
const PAN_ZOOM = 0.9;

const isContainer = (block: CanvasBlock) =>
  block.kind === "box" || block.kind === "if" || block.kind === "arm" ||
  block.kind === "lane";

const LAYOUT_PATIENCE_MS = 6000;

const TOOL_ROOM = 56;

let engine: InstanceType<typeof ELK> | undefined;
function elk(): InstanceType<typeof ELK> {
  engine ??= new ELK({
    workerFactory: () =>
      new Worker(new URL("elkjs/lib/elk-worker.min.js", import.meta.url)),
  });
  return engine;
}

type BlockData = { block: CanvasBlock };

const ignoreNodeClick = () => {};

function CanvasNode({ data }: NodeProps<Node<BlockData>>) {
  const { renderBlock, renderAdd } = useContext(RenderContext);
  const { block } = data;
  return (
    <>
      <Handle
        className="invisible"
        isConnectable={false}
        position={Position.Top}
        type="target"
      />
      {renderBlock(block)}
      <Handle
        className="invisible"
        isConnectable={false}
        position={Position.Bottom}
        type="source"
      />
      {renderAdd(block)}
    </>
  );
}
const NODE_TYPES = { step: CanvasNode, box: CanvasNode };

function estimatedHeight(graph: CanvasGraph): number {
  const drawn = graph.blocks.filter((block) => !isContainer(block)).length;
  return drawn * (STEP_SIZE.height + WIRE_LENGTH) + 2 * PAD;
}

function Surface(props: WorkflowCanvasProps) {
  const {
    graph,
    history,
    labels,
    mode,
    renderAdd,
    renderBlock,
    selectedId,
    view,
  } = props;
  useFocusThroughRedraws("workflow-canvas");
  const flow = useReactFlow();
  const stores = useReactFlowStoreApi();
  const width = useViewportStore((state) => state.width);
  const height = useViewportStore((state) => state.height);

  const signature = useMemo(
    () =>
      graph.blocks.map((block) =>
        `${block.id}:${block.kind}:${block.empty ? 1 : 0}`
      ).join("|"),
    [graph],
  );
  const [sizes, setSizes] = useState<ReadonlyMap<string, Size>>(new Map());
  const [laid, setLaid] = useState<readonly Placement[] | null>(null);
  const [laidKey, setLaidKey] = useState<string | null>(null);
  const [stable, setStable] = useState(false);
  const passes = useRef(0);
  const sizesKey = useMemo(
    () =>
      [...sizes].map(([id, size]) =>
        `${id}:${Math.round(size.width)}x${Math.round(size.height)}`
      ).join("|"),
    [sizes],
  );

  const [failure, setFailure] = useState<Error | null>(null);
  useEffect(() => {
    let live = true;
    const fail = (reason: unknown) => {
      if (!live) return;
      engine?.terminateWorker();
      engine = undefined;
      setFailure(reason instanceof Error ? reason : new Error(String(reason)));
    };
    const giveUp = globalThis.setTimeout(
      () => fail(new Error("The layout engine gave no answer")),
      LAYOUT_PATIENCE_MS,
    );
    elk().layout(elkGraph(graph, sizes)).then((result) => {
      globalThis.clearTimeout(giveUp);
      if (!live) return;
      setLaid(placements(result));
      setLaidKey(sizesKey);
    }, fail);
    return () => {
      live = false;
      globalThis.clearTimeout(giveUp);
    };
  }, [signature, sizesKey]);
  if (failure !== null) throw failure;
  useEffect(() => {
    passes.current = 0;
    setStable(false);
  }, [signature]);

  const placed = useMemo(
    () => new Map((laid ?? []).map((one) => [one.id, one])),
    [laid],
  );

  const measured = useNodesStore((state) => {
    let out = "";
    for (const [id, node] of state.nodeLookup) {
      out += `${id}:${node.measured.width ?? 0}x${node.measured.height ?? 0};`;
    }
    return out;
  });
  useEffect(() => {
    if (laid === null || laidKey !== sizesKey) return;
    if (passes.current >= 6) {
      setStable(true);
      return;
    }
    const next = new Map(sizes);
    let changed = false;
    let unmeasured = false;
    for (const block of graph.blocks) {
      if (isContainer(block)) continue;
      const found = stores.nodesStore.getState().nodeLookup.get(block.id)
        ?.measured;
      if (found?.width === undefined || found.height === undefined) {
        unmeasured = true;
        continue;
      }
      const known = sizes.get(block.id) ??
        (block.kind === "end" ? END_SIZE : STEP_SIZE);
      if (
        Math.abs(known.width - found.width) > 1 ||
        Math.abs(known.height - found.height) > 1
      ) {
        next.set(block.id, { width: found.width, height: found.height });
        changed = true;
      }
    }
    if (changed) {
      passes.current += 1;
      setStable(false);
      setSizes(next);
    } else if (!unmeasured) {
      setStable(true);
    }
  }, [measured, laidKey]);
  useEffect(() => {
    const timer = globalThis.setTimeout(() => setStable(true), 3000);
    return () => globalThis.clearTimeout(timer);
  }, [signature]);
  const settled = stable && laid !== null && laidKey === sizesKey;
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    if (settled) setRevealed(true);
  }, [settled]);

  const nodes = useMemo<Node<BlockData>[]>(
    () =>
      laid === null ? [] : graph.blocks.flatMap((block) => {
        const one = placed.get(block.id);
        if (one === undefined) return [];
        const container = isContainer(block);
        return [{
          id: block.id,
          type: container ? "box" : "step",
          position: { x: one.x, y: one.y },
          measured: stores.nodesStore.getState().nodeLookup.get(block.id)
            ?.measured,
          ...(block.parent === null ? {} : { parentId: block.parent }),
          data: { block },
          width: one.width,
          ...(container ? { height: one.height } : {}),
          draggable: false,
          selectable: false,
          connectable: false,
          focusable: false,
        }];
      }),
    [graph, laid, placed],
  );
  const edges = useMemo<Edge[]>(
    () =>
      graph.edges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        type: "straight",
        focusable: false,
        selectable: false,
        deletable: false,
      })),
    [graph],
  );

  const bounds = useMemo(() => {
    let w = 0;
    let h = 0;
    for (const block of graph.blocks) {
      if (block.parent !== null) continue;
      const one = placed.get(block.id);
      if (one === undefined) continue;
      w = Math.max(w, one.x + one.width);
      h = Math.max(h, one.y + one.height);
    }
    return { w, h };
  }, [graph, placed]);

  const pageFit = bounds.w === 0 ? 1 : width / (bounds.w + 2 * PAD);
  const pans = mode === "page" && width > 0 && pageFit < FIT_FLOOR;
  const readable = props.readable === true;
  const zoom = mode !== "page"
    ? editorFitZoom(
      { width: width - 2 * PAD, height: height - 2 * PAD - TOOL_ROOM },
      { width: bounds.w, height: bounds.h },
      readable,
    )
    : width === 0 || pageFit >= 1
    ? 1
    : pans
    ? PAN_ZOOM
    : pageFit;

  const centred = useRef(false);
  const centredFor = useRef(view);
  const centredReadable = useRef(readable);
  useEffect(() => {
    if (laid === null || width === 0 || bounds.w === 0) return;
    const changed = centredFor.current !== view;
    const kept = centredReadable.current === readable;
    if (mode === "editor" && centred.current && !changed && kept) return;
    centredReadable.current = readable;
    if (changed && !settled) return;
    centred.current = true;
    centredFor.current = view;
    const focus = pans && selectedId !== null
      ? placed.get(selectedId)
      : undefined;
    flow.setViewport(
      focus === undefined
        ? { x: Math.max(PAD, (width - bounds.w * zoom) / 2), y: PAD, zoom }
        : {
          x: Math.min(PAD, width / 2 - (focus.x + focus.width / 2) * zoom),
          y: PAD,
          zoom,
        },
    );
  }, [laid, width, bounds.w, bounds.h, zoom, mode, view, settled, readable]);

  const panelOpen = selectedId !== null;
  const panelWasOpen = useRef(panelOpen);
  const userZoom = useRef<number | null>(null);
  const refitPending = useRef(false);
  useEffect(() => {
    if (mode !== "editor" || panelWasOpen.current === panelOpen) {
      panelWasOpen.current = panelOpen;
      return;
    }
    panelWasOpen.current = panelOpen;
    if (panelOpen) {
      userZoom.current = stores.viewportStore.getState().transform[2];
    }
    refitPending.current = true;
  }, [panelOpen]);

  const lastWidth = useRef(0);
  useEffect(() => {
    const before = lastWidth.current;
    lastWidth.current = width;
    if (
      mode !== "editor" || before === 0 || before === width ||
      bounds.w === 0 || width <= 2 * PAD
    ) {
      return;
    }
    const [viewX, viewY, scale] = stores.viewportStore.getState().transform;
    const shifted = viewX + (width - before) / 2;
    const clampX = (graphWidth: number) =>
      graphWidth + 2 * PAD > width
        ? PAD
        : Math.min(Math.max(shifted, PAD), width - PAD - graphWidth);
    if (!refitPending.current) {
      flow.setViewport({ x: clampX(bounds.w * scale), y: viewY, zoom: scale });
      return;
    }
    refitPending.current = false;
    const wanted = userZoom.current ?? scale;
    if (!panelOpen) {
      userZoom.current = null;
    }
    const fit = (width - 2 * PAD) / bounds.w;
    const zoom = Math.max(Math.min(0.5, fit), Math.min(wanted, fit));
    flow.setViewport({ x: clampX(bounds.w * zoom), y: viewY, zoom });
  }, [width]);

  const rest = useRef<CanvasRest | null>(null);
  const keepZoom = () => {
    rest.current = null;
  };
  useEffect(() => {
    if (mode !== "editor" || laid === null) return;
    if (selectedId === null) {
      const back = rest.current === null
        ? null
        : viewBefore(rest.current, width);
      rest.current = null;
      if (back !== null) flow.setViewport(back);
      return;
    }
    const node = stores.nodesStore.getState().nodeLookup.get(selectedId);
    if (node === undefined) return;
    const [x, y, zoom] = stores.viewportStore.getState().transform;
    const view = { x, y, zoom };
    const shown = revealSelected(
      {
        ...node.internals.positionAbsolute,
        width: node.measured.width ?? 0,
        height: node.measured.height ?? 0,
      },
      view,
      {
        width,
        height,
        side: PANEL_CLEARANCE,
        end: PAD + TOOL_ROOM,
        floor: PAGE_MIN_ZOOM,
      },
      rest.current,
    );
    rest.current = shown.rest;
    if (shown.view === view) return;
    const calm = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")
      .matches ?? false;
    flow.setViewport(shown.view, { duration: calm ? 0 : 200 });
  }, [selectedId, laid, width, height]);

  const focusId = props.focusId ?? null;
  const focusedFor = useRef<string | null>(null);
  useEffect(() => {
    if (focusId === null) {
      focusedFor.current = null;
      return;
    }
    if (!settled || width === 0 || focusedFor.current === focusId) return;
    const node = stores.nodesStore.getState().nodeLookup.get(focusId);
    if (node === undefined) return;
    focusedFor.current = focusId;
    const [x, y, scale] = stores.viewportStore.getState().transform;
    const view = { x, y, zoom: scale };
    const shown = revealRunStep(
      {
        ...node.internals.positionAbsolute,
        width: node.measured.width ?? 0,
        height: node.measured.height ?? 0,
      },
      view,
      { width, height, side: PAD, end: PAD + TOOL_ROOM },
    );
    if (shown === view) return;
    const calm = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")
      .matches ?? false;
    flow.setViewport(shown, { duration: calm ? 0 : 300 });
  }, [focusId, settled, width, height]);

  const wider = (bounds.w + 2 * PAD) * zoom > width;
  const larger = (bounds.h + 2 * PAD) * zoom > height || wider;
  const sideways = pans || (mode === "page" && width > 0 && wider);
  const fitted = mode === "page"
    ? Math.min(1, (width - 2 * PAD) / bounds.w)
    : Math.min(
      1,
      (width - 2 * PAD) / bounds.w,
      (height - 2 * PAD - TOOL_ROOM) / bounds.h,
    );
  const frameHeight = laid === null
    ? estimatedHeight(graph)
    : Math.ceil(bounds.h * zoom + 2 * PAD);

  return (
    <RenderContext.Provider value={{ renderBlock, renderAdd }}>
      <CanvasFrame
        className="[--xy-background-color:var(--bg-panel)] [--xy-controls-box-shadow:var(--shadow-card)] [--xy-controls-button-background-color-hover:var(--bg-subtle)] [--xy-controls-button-background-color:var(--bg-workspace)] [--xy-controls-button-border-color:var(--border-hairline)] [--xy-controls-button-color:var(--ink-primary)] [--xy-edge-stroke-width:var(--border-default)] [--xy-edge-stroke:var(--border-input)] data-[layout=settling]:[&_.react-flow]:opacity-0"
        data-layout={settled ? "ready" : "settling"}
        data-popover-boundary="true"
        pans={pans}
        data-ui-region="workflow-canvas"
        height={frameHeight}
        settling={!revealed}
        variant={mode === "editor" ? "fill" : "page"}
      >
        <ReactFlow
          aria-label={labels.canvas}
          ariaLabelConfig={{
            "node.a11yDescription.default": "",
            "node.a11yDescription.keyboardDisabled": "",
            "edge.a11yDescription.default": "",
            "controls.ariaLabel": labels.canvas,
            "controls.zoomIn.ariaLabel": labels.zoomIn,
            "controls.zoomOut.ariaLabel": labels.zoomOut,
            "controls.fitView.ariaLabel": labels.fit,
          }}
          connectOnClick={false}
          edges={edges}
          edgesFocusable={false}
          elementsSelectable={false}
          maxZoom={1.5}
          minZoom={sideways ? 0.2 : Math.min(0.5, fitted)}
          nodes={nodes}
          nodesConnectable={false}
          nodesDraggable={false}
          nodesFocusable={false}
          onNodeClick={ignoreNodeClick}
          onPaneClick={props.onClear}
          onMove={(event, moved) => {
            if (event !== null && moved.zoom !== rest.current?.applied) {
              keepZoom();
            }
          }}
          nodeTypes={NODE_TYPES}
          panOnDrag={mode === "editor" || sideways}
          panOnScroll={mode === "editor"}
          preventScrolling={mode === "editor"}
          proOptions={{ hideAttribution: true }}
          zoomOnDoubleClick={false}
          zoomOnPinch={mode === "editor"}
          zoomOnScroll={false}
        >
          {mode === "editor" || larger || sideways
            ? (
              <Panel
                aria-label={labels.canvas}
                className="flex items-center gap-0.5 rounded-lg border border-border bg-popover/95 p-1 text-popover-foreground shadow-sm backdrop-blur"
                data-canvas-tools="true"
                position="bottom-left"
                role="toolbar"
              >
                {history === undefined ? null : (
                  <>
                    <ToolButton
                      disabled={!history.canUndo}
                      label={labels.undo}
                      onClick={history.undo}
                    >
                      <Undo2Icon />
                    </ToolButton>
                    <ToolButton
                      disabled={!history.canRedo}
                      label={labels.redo}
                      onClick={history.redo}
                    >
                      <Redo2Icon />
                    </ToolButton>
                    <span
                      aria-hidden="true"
                      className="mx-1 h-5 w-px bg-border"
                    />
                  </>
                )}
                <ToolButton
                  label={labels.zoomOut}
                  onClick={() => {
                    keepZoom();
                    void flow.zoomOut();
                  }}
                >
                  <MinusIcon />
                </ToolButton>
                <ZoomReadout label={labels.zoom} />
                <ToolButton
                  label={labels.zoomIn}
                  onClick={() => {
                    keepZoom();
                    void flow.zoomIn();
                  }}
                >
                  <PlusIcon />
                </ToolButton>
                <ToolButton
                  data-fit="true"
                  label={labels.fit}
                  onClick={() => {
                    keepZoom();
                    void flow.setViewport({
                      x: Math.max(PAD, (width - bounds.w * fitted) / 2),
                      y: PAD,
                      zoom: fitted,
                    });
                  }}
                >
                  <Maximize2Icon />
                </ToolButton>
              </Panel>
            )
            : null}
        </ReactFlow>
      </CanvasFrame>
      {pans && revealed ? <CanvasPanHint>{labels.drag}</CanvasPanHint> : null}
    </RenderContext.Provider>
  );
}

function ToolButton(
  { children, disabled = false, label, onClick, ...data }: Readonly<{
    children: ReactNode;
    disabled?: boolean;
    label: string;
    onClick: () => void;
    "data-fit"?: string;
  }>,
) {
  return (
    <Button
      {...data}
      aria-label={label}
      className="pointer-coarse:size-11"
      disabled={disabled}
      onClick={onClick}
      size="icon-sm"
      title={label}
      type="button"
      variant="ghost"
    >
      {children}
    </Button>
  );
}

export default function WorkflowCanvas(props: WorkflowCanvasProps) {
  return (
    <ReactFlowProvider>
      <Surface {...props} />
    </ReactFlowProvider>
  );
}

function ZoomReadout({ label }: { label: (percent: number) => string }) {
  const scale = useViewportStore((state) => state.transform[2]);
  return (
    <span
      className="w-11 text-center text-xs text-muted-foreground tabular-nums"
      data-canvas-zoom="true"
    >
      {label(Math.round(scale * 100))}
    </span>
  );
}
