// Pure standalone 3D viewer controller, math, formatting, and hit-testing logic.
//
// Kept separate from `main.ts` so every viewer decision (camera framing, HTML
// escaping, color/size mapping, zero-rect raycast guard, ancestor node lookup,
// tooltip positioning, fetch error handling, `?static` frame budget, and
// resize) runs in Node unit tests without WebGL, Three.js, or DOM globals.
import {
  LINK_COLORS,
  type LegendElement,
  NODE_COLORS,
  UNKNOWN_LINK_COLOR,
  UNKNOWN_NODE_COLOR,
  renderLegend,
} from "./legend";

/**
 * Node payload rendered by the standalone 3D code-graph viewer.
 *
 * @evidence contracts/common.md#principled-implementation Mirrors the reduced viewer JSON contract emitted by reduce().
 * @evidence contracts/common.md#clear-and-simple-design Plain data shape shared by pure viewer helpers and WebGL scene wiring.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Carries only graph projection fields without viewer-specific fixture tags.
 * @evidence contracts/common.md#meaningful-documentation Native headline identifies the viewer node payload.
 * @evidenceExclude contracts/performance.md#efficient-algorithms data shape only.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work data shape only.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources data shape only.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation data shape only.
 */
export type ViewerGraphNode = {
  id: string;
  name: string;
  kind: string;
  file: string;
  degree: number;
};

/**
 * Link payload rendered by the standalone 3D code-graph viewer.
 *
 * @evidence contracts/common.md#principled-implementation Mirrors the reduced viewer edge contract emitted by reduce().
 * @evidence contracts/common.md#clear-and-simple-design Plain data shape shared by color accessors and scene loading.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Carries only endpoint ids and display family kind.
 * @evidence contracts/common.md#meaningful-documentation Native headline identifies the viewer link payload.
 * @evidenceExclude contracts/performance.md#efficient-algorithms data shape only.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work data shape only.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources data shape only.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation data shape only.
 */
export type ViewerGraphLink = {
  source: string;
  target: string;
  kind: string;
};

/**
 * JSON payload fetched by the standalone 3D viewer from `graph.json`.
 *
 * @evidence contracts/common.md#principled-implementation Matches the reduced payload structure served by ttsc-graph view.
 * @evidence contracts/common.md#clear-and-simple-design Minimal typed contract between fetch response parsing and scene population.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses the real reduced payload fields without alternate mock shapes.
 * @evidence contracts/common.md#meaningful-documentation Native headline identifies the viewer payload shape.
 * @evidenceExclude contracts/performance.md#efficient-algorithms data shape only.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work data shape only.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources data shape only.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation data shape only.
 */
export type ViewerGraphPayload = {
  project: string;
  counts: { nodes: number; links: number };
  nodes: ViewerGraphNode[];
  links: ViewerGraphLink[];
};

type ViewerDomElement = LegendElement & {
  textContent: string | null;
  innerHTML: string;
  clientWidth: number;
  clientHeight: number;
  style: {
    background: string;
    display: string;
    left: string;
    top: string;
  };
  appendChild(child: unknown): unknown;
};

/**
 * Structural host boundary injected by `main.ts` (browser WebGL) or by unit
 * tests into {@link mountViewer}.
 *
 * @evidence contracts/common.md#principled-implementation Separates browser DOM/fetch/WebGL effects from viewer state and math via explicit structural capabilities.
 * @evidence contracts/common.md#clear-and-simple-design Exposes only the document, fetch, scene, animation-frame, timer and resize hooks mountViewer uses.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Avoids mutating window, document or fetch globals for testing.
 * @evidence contracts/common.md#meaningful-documentation Native headline identifies the injected host contract.
 * @evidenceExclude contracts/performance.md#efficient-algorithms type contract only.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work type contract only.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources type contract only.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation type contract only.
 */
export type ViewerHost = {
  document: {
    getElementById(id: string): ViewerDomElement | null;
    createElement(tag: string): ViewerDomElement;
  };
  search: string;
  /**
   * Fetch a relative viewer asset URL such as `graph.json`.
   *
   * @evidence contracts/common.md#principled-implementation Injects the host HTTP fetch boundary rather than binding directly to browser globals.
   * @evidence contracts/common.md#clear-and-simple-design Single capability returning status and JSON parsing.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses the real fetch response shape without test-specific overrides.
   * @evidence contracts/common.md#meaningful-documentation Native headline states asset fetching responsibility.
   * @evidenceExclude contracts/performance.md#efficient-algorithms signature only: the host owns network IO.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work signature only: the host owns caching.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources signature only: the host owns response streams.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation signature only: browser fetch abstraction.
   */
  fetch: (
    url: string,
  ) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
  /**
   * Schedule the next animation frame callback.
   *
   * @evidence contracts/common.md#principled-implementation Injects browser animation scheduling so `?static` frame stopping is observable without real timers.
   * @evidence contracts/common.md#clear-and-simple-design Mirrors window.requestAnimationFrame with one callback parameter.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Avoids patching global requestAnimationFrame.
   * @evidence contracts/common.md#meaningful-documentation Native headline states frame scheduling responsibility.
   * @evidenceExclude contracts/performance.md#efficient-algorithms signature only.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work signature only.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources signature only.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation signature only.
   */
  requestAnimationFrame: (callback: () => void) => unknown;
  /**
   * Schedule a delayed one-shot callback such as the initial camera fit.
   *
   * @evidence contracts/common.md#principled-implementation Injects timer scheduling so camera framing settles deterministically.
   * @evidence contracts/common.md#clear-and-simple-design Mirrors window.setTimeout with callback and millisecond delay.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Avoids patching global timers.
   * @evidence contracts/common.md#meaningful-documentation Native headline states delayed callback scheduling.
   * @evidenceExclude contracts/performance.md#efficient-algorithms signature only.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work signature only.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources signature only.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation signature only.
   */
  setTimeout: (callback: () => void, ms: number) => unknown;
  /**
   * Register a viewport resize callback.
   *
   * @evidence contracts/common.md#principled-implementation Injects window resize observation so camera aspect updates remain testable.
   * @evidence contracts/common.md#clear-and-simple-design Single listener registration hook.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Avoids global window listener side effects during unit execution.
   * @evidence contracts/common.md#meaningful-documentation Native headline states resize subscription.
   * @evidenceExclude contracts/performance.md#efficient-algorithms signature only.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work signature only.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources signature only.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation signature only.
   */
  onResize: (listener: () => void) => void;
  /**
   * Construct the 3D scene, camera, controls, force-graph instance, renderer
   * and raycaster bound to the container element.
   *
   * @evidence contracts/common.md#principled-implementation Isolates WebGL/Three.js construction in the browser bootstrap while passing pure value/color accessors in.
   * @evidence contracts/common.md#clear-and-simple-design Returns only the scene handles mountViewer orchestrates.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Keeps Three.js imports out of the pure controller module.
   * @evidence contracts/common.md#meaningful-documentation Native headline states 3D scene construction ownership.
   * @evidenceExclude contracts/performance.md#efficient-algorithms signature only: renderer owns WebGL work.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work signature only: called once per mount.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources signature only: renderer owns GPU resources.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation signature only: browser WebGL boundary.
   */
  createScene: (props: {
    container: unknown;
    width: number;
    height: number;
    nodeVal: (node: ViewerGraphNode) => number;
    nodeColor: (node: ViewerGraphNode) => string;
    linkColor: (link: ViewerGraphLink) => string;
  }) => {
    camera: {
      aspect: number;
      near: number;
      far: number;
      position: { set(x: number, y: number, z: number): unknown };
      updateProjectionMatrix(): void;
    };
    controls: {
      target: { set(x: number, y: number, z: number): unknown };
      update(): void;
    };
    graph: {
      getGraphBbox(): {
        x: [number, number];
        y: [number, number];
        z: [number, number];
      } | null;
      onEngineStop(callback: () => void): unknown;
      tickFrame(): void;
      graphData(data: {
        nodes: ViewerGraphNode[];
        links: ViewerGraphLink[];
      }): unknown;
    };
    renderer: {
      setSize(width: number, height: number): void;
      render(): void;
      getBoundingClientRect(): {
        left: number;
        top: number;
        width: number;
        height: number;
      };
      onPointerMove(
        listener: (event: { clientX: number; clientY: number }) => void,
      ): void;
      onPointerLeave(listener: () => void): void;
    };
    raycast(
      ndcX: number,
      ndcY: number,
    ): readonly {
      object: {
        __graphObjType?: string;
        __data?: unknown;
        parent: {
          __graphObjType?: string;
          __data?: unknown;
          parent: unknown;
        } | null;
      };
    }[];
  };
};

/**
 * Escape HTML-significant characters before inserting symbol metadata into
 * tooltip markup.
 *
 * @evidence contracts/common.md#principled-implementation Encodes ampersands before angle brackets so arbitrary symbol names and file paths render as literal text.
 * @evidence contracts/common.md#clear-and-simple-design Single pure string helper shared by tooltip formatting.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Performs exact entity escaping rather than stripping characters or relying on trusted input.
 * @evidence contracts/common.md#meaningful-documentation Native headline states escaping purpose.
 * @evidenceExclude contracts/performance.md#efficient-algorithms linear three-pass string replace on short tooltip labels.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work pure string formatting, nothing to share.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources returns one escaped string and retains nothing.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation pure string transform in memory.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Format the viewer header summary for rendered node and edge totals.
 *
 * @evidence contracts/common.md#principled-implementation Formats non-negative counts with locale separators matching the viewer header contract.
 * @evidence contracts/common.md#clear-and-simple-design Pure formatter isolated from DOM mutation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses exact counts from the fetched payload.
 * @evidence contracts/common.md#meaningful-documentation Native headline states header formatting output.
 * @evidenceExclude contracts/performance.md#efficient-algorithms formats two numbers.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work pure string formatting.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources returns one string.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation pure string transform.
 */
export function formatViewerCounts(nodes: number, links: number): string {
  return `${nodes.toLocaleString()} nodes · ${links.toLocaleString()} edges`;
}

/**
 * Compute visual sphere volume weight for a graph node from its degree.
 *
 * @evidence contracts/common.md#principled-implementation Sublinear square-root scaling keeps hub nodes prominent without obscuring lower-degree neighbors.
 * @evidence contracts/common.md#clear-and-simple-design Pure numeric accessor passed directly to three-forcegraph.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Derived solely from node degree without kind-specific overrides.
 * @evidence contracts/common.md#meaningful-documentation Native headline states visual weight formula basis.
 * @evidenceExclude contracts/performance.md#efficient-algorithms constant-time arithmetic.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work pure numeric formula.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources returns one number.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation pure arithmetic.
 */
export function nodeRadiusValue(node: Pick<ViewerGraphNode, "degree">): number {
  return 1 + Math.sqrt(node.degree);
}

/**
 * Map a node's declaration kind to its display color, falling back to
 * {@link UNKNOWN_NODE_COLOR} for unrecognized kinds.
 *
 * @evidence contracts/common.md#principled-implementation Reads the shared NODE_COLORS table from legend.ts so rendered colors and documentation agree.
 * @evidence contracts/common.md#clear-and-simple-design Single lookup helper passed to three-forcegraph.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unrecognized kinds use the distinct unknown fallback rather than aliasing a real kind.
 * @evidence contracts/common.md#meaningful-documentation Native headline states table lookup and fallback.
 * @evidenceExclude contracts/performance.md#efficient-algorithms one null-prototype property lookup.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work borrows the shared constant table.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources returns a static color string.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation pure table lookup.
 */
export function nodeDisplayColor(node: Pick<ViewerGraphNode, "kind">): string {
  return NODE_COLORS[node.kind] ?? UNKNOWN_NODE_COLOR;
}

/**
 * Map a link's display family kind to its display color, falling back to
 * {@link UNKNOWN_LINK_COLOR} for unrecognized families.
 *
 * @evidence contracts/common.md#principled-implementation Reads the shared LINK_COLORS table from legend.ts so rendered edges and legend swatches agree.
 * @evidence contracts/common.md#clear-and-simple-design Single lookup helper passed to three-forcegraph.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unrecognized families render with the distinct translucent fallback.
 * @evidence contracts/common.md#meaningful-documentation Native headline states table lookup and fallback.
 * @evidenceExclude contracts/performance.md#efficient-algorithms one null-prototype property lookup.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work borrows the shared constant table.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources returns a static color string.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation pure table lookup.
 */
export function linkDisplayColor(link: Pick<ViewerGraphLink, "kind">): string {
  return LINK_COLORS[link.kind] ?? UNKNOWN_LINK_COLOR;
}

/**
 * Compute camera position, target center, and clipping planes that frame a
 * graph bounding box, returning null when no bounding box is available.
 *
 * @evidence contracts/common.md#principled-implementation Centers on the bounding-box midpoint with a minimum radius clamp of 10 so single-node or collapsed layouts never place the camera inside the origin.
 * @evidence contracts/common.md#clear-and-simple-design Pure geometry calculation separated from Three.js camera mutation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses exact bounding-box geometry without project-specific framing offsets.
 * @evidence contracts/common.md#meaningful-documentation Native headline states framing output and null absence.
 * @evidenceExclude contracts/performance.md#efficient-algorithms constant-time scalar math.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work pure math helper.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources returns a plain geometry object and retains nothing.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation pure floating-point math.
 */
export function computeCameraFit(
  bbox:
    | {
        x: [number, number];
        y: [number, number];
        z: [number, number];
      }
    | null
    | undefined,
): {
  center: [number, number, number];
  position: [number, number, number];
  near: number;
  far: number;
} | null {
  if (!bbox) return null;
  const cx = (bbox.x[0] + bbox.x[1]) / 2;
  const cy = (bbox.y[0] + bbox.y[1]) / 2;
  const cz = (bbox.z[0] + bbox.z[1]) / 2;
  const radius = Math.max(
    (bbox.x[1] - bbox.x[0]) / 2,
    (bbox.y[1] - bbox.y[0]) / 2,
    (bbox.z[1] - bbox.z[0]) / 2,
    10,
  );
  const dist = radius * 2.6;
  return {
    center: [cx, cy, cz],
    position: [cx + dist * 0.5, cy + dist * 0.32, cz + dist * 0.8],
    near: Math.max(0.1, dist / 200),
    far: dist * 20,
  };
}

/**
 * Project viewport pointer coordinates into normalized device coordinates
 * (`[-1, 1]`), returning null when the canvas bounding rect is collapsed.
 *
 * @evidence contracts/common.md#principled-implementation Guards non-positive width or height before dividing so hidden or collapsed canvases never feed NaN or Infinity into raycasting.
 * @evidence contracts/common.md#clear-and-simple-design Pure coordinate projection reusable by pointer handlers and tests.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects collapsed dimensions explicitly rather than clamping to fake pixels.
 * @evidence contracts/common.md#meaningful-documentation Native headline states NDC output and collapsed-rect null return.
 * @evidenceExclude contracts/performance.md#efficient-algorithms constant-time arithmetic.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work pure coordinate transform.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources returns one point object or null.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation pure arithmetic.
 */
export function pointerToNdc(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
): { x: number; y: number } | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  return {
    x: ((clientX - rect.left) / rect.width) * 2 - 1,
    y: -((clientY - rect.top) / rect.height) * 2 + 1,
  };
}

/**
 * Walk raycast hit objects up their parent chains to locate the nearest
 * three-forcegraph node payload, returning null when no node was hit.
 *
 * @evidence contracts/common.md#principled-implementation Inspects hits in depth order and climbs parent pointers until an object tagged `__graphObjType === "node"` with `__data` is found.
 * @evidence contracts/common.md#clear-and-simple-design Pure traversal over structural scene-graph nodes without importing Three.js.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Reads three-forcegraph's documented metadata tags without mutating hit objects.
 * @evidence contracts/common.md#meaningful-documentation Native headline states parent-chain traversal and null return.
 * @evidence contracts/performance.md#efficient-algorithms Stops immediately on the first hit carrying a node ancestor, visiting only hit-to-root parent chains.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work depends on live pointer raycast hits.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources borrows scene objects and retains nothing.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation traverses in-memory objects only.
 */
export function findHitNode(
  hits: readonly {
    object: {
      __graphObjType?: string;
      __data?: unknown;
      parent?: unknown;
    };
  }[],
): ViewerGraphNode | null {
  for (const hit of hits) {
    let obj: {
      __graphObjType?: string;
      __data?: unknown;
      parent?: unknown;
    } | null = hit.object;
    while (obj) {
      if (obj.__graphObjType === "node" && obj.__data) {
        return obj.__data as ViewerGraphNode;
      }
      obj =
        (obj.parent as {
          __graphObjType?: string;
          __data?: unknown;
          parent?: unknown;
        } | null) ?? null;
    }
  }
  return null;
}

/**
 * Build escaped HTML content for a hovered node's tooltip.
 *
 * @evidence contracts/common.md#principled-implementation Escapes node name, kind and file through escapeHtml before assembling tooltip markup.
 * @evidence contracts/common.md#clear-and-simple-design Pure string builder separated from tooltip DOM assignment.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never interpolates unescaped symbol metadata into innerHTML.
 * @evidence contracts/common.md#meaningful-documentation Native headline states escaped tooltip HTML output.
 * @evidenceExclude contracts/performance.md#efficient-algorithms escapes three short strings.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work pure string formatting.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources returns one string.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation pure string transform.
 */
export function formatTooltipHtml(
  node: Pick<ViewerGraphNode, "name" | "kind" | "file">,
): string {
  return (
    `${escapeHtml(node.name)}<br/>` +
    `<span class="muted">${escapeHtml(node.kind)} · ${escapeHtml(node.file)}</span>`
  );
}

/**
 * Mount the standalone 3D viewer over an injected browser or unit-test host:
 * render the legend before fetching `graph.json`, report fetch failures without
 * hiding the legend, frame the settled layout, manage `?static` frame stopping,
 * wire pointer tooltips, and handle window resizes.
 *
 * @evidence contracts/common.md#principled-implementation Legend rendering precedes fetching so load failures keep the legend intact; collapsed canvas rects return before raycasting, and `?static` stops scheduling animation frames once settled.
 * @evidence contracts/common.md#clear-and-simple-design Orchestrates viewer lifecycle over injected host capabilities while delegating math, color lookup, hit traversal and escaping to named pure helpers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses structural host injection rather than patching browser globals or branching on test flags.
 * @evidence contracts/common.md#meaningful-documentation Native headline enumerates legend-first order, error handling, `?static` stopping, hover tooltips and resize responsibilities.
 * @evidence contracts/performance.md#efficient-algorithms Pointer moves short-circuit on collapsed rects with zero raycasts, and `?static` halts requestAnimationFrame four frames after engine stop.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Runs once per viewer page mount; fetched data populates one scene instance.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Retains only the active scene's listeners for the lifetime of the mounted viewer document, and stops animation frames in `?static` mode.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Operates on injected browser/DOM abstractions without OS path or process APIs.
 */
export async function mountViewer(host: ViewerHost): Promise<void> {
  // Before the fetch, so a graph that fails to load still shows the legend the
  // static markup used to guarantee.
  renderLegend(host.document);

  const container = host.document.getElementById("graph");
  if (!container) return;

  let data: ViewerGraphPayload;
  try {
    const res = await host.fetch("graph.json");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = (await res.json()) as ViewerGraphPayload;
  } catch (err) {
    container.textContent = `could not load the graph (${String(err)})`;
    return;
  }

  const setText = (id: string, text: string): void => {
    const el = host.document.getElementById(id);
    if (el) el.textContent = text;
  };
  if (data.project) setText("project", data.project);
  setText("counts", formatViewerCounts(data.nodes.length, data.links.length));

  const width = container.clientWidth || 800;
  const height = container.clientHeight || 600;
  const { camera, controls, graph, renderer, raycast } = host.createScene({
    container,
    width,
    height,
    nodeVal: nodeRadiusValue,
    nodeColor: nodeDisplayColor,
    linkColor: linkDisplayColor,
  });

  const fit = (): void => {
    const framed = computeCameraFit(graph.getGraphBbox());
    if (!framed) return;
    camera.position.set(...framed.position);
    camera.near = framed.near;
    camera.far = framed.far;
    camera.updateProjectionMatrix();
    controls.target.set(...framed.center);
    controls.update();
  };

  // `?static` settles the layout, frames it, then stops the render loop, for a
  // low-CPU snapshot (and headless screenshots). Default mode keeps animating.
  const staticMode = new URLSearchParams(host.search).has("static");
  let stopAtFrame = -1;
  let frame = 0;
  graph.onEngineStop(() => {
    fit();
    if (staticMode && stopAtFrame < 0) stopAtFrame = frame + 4;
  });

  const tooltip = host.document.createElement("div");
  tooltip.className = "tooltip";
  container.appendChild(tooltip);
  renderer.onPointerMove((event) => {
    const rect = renderer.getBoundingClientRect();
    const ndc = pointerToNdc(event.clientX, event.clientY, rect);
    if (!ndc) return;
    const node = findHitNode(raycast(ndc.x, ndc.y));
    if (!node) {
      tooltip.style.display = "none";
      return;
    }
    tooltip.style.display = "block";
    tooltip.style.left = `${event.clientX - rect.left + 12}px`;
    tooltip.style.top = `${event.clientY - rect.top + 12}px`;
    tooltip.innerHTML = formatTooltipHtml(node);
  });
  renderer.onPointerLeave(() => {
    tooltip.style.display = "none";
  });

  const animate = (): void => {
    if (stopAtFrame >= 0 && frame > stopAtFrame) {
      renderer.render();
      return;
    }
    host.requestAnimationFrame(animate);
    graph.tickFrame();
    controls.update();
    renderer.render();
    frame++;
  };
  animate();

  host.onResize(() => {
    const w = container.clientWidth || width;
    const h = container.clientHeight || height;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  });

  graph.graphData({ nodes: data.nodes, links: data.links });
  host.setTimeout(fit, 700);
}

interface ThreeForceGraphInstance {
  children: unknown[];
  nodeId(id: string): this;
  nodeRelSize(size: number): this;
  nodeResolution(res: number): this;
  nodeOpacity(opacity: number): this;
  nodeVal(fn: (node: ViewerGraphNode) => number): this;
  nodeColor(fn: (node: ViewerGraphNode) => string): this;
  linkColor(fn: (link: ViewerGraphLink) => string): this;
  linkOpacity(opacity: number): this;
  linkWidth(width: number): this;
  warmupTicks(ticks: number): this;
  cooldownTicks(ticks: number): this;
  getGraphBbox(): {
    x: [number, number];
    y: [number, number];
    z: [number, number];
  } | null;
  onEngineStop(callback: () => void): unknown;
  tickFrame(): void;
  graphData(data: {
    nodes: ViewerGraphNode[];
    links: ViewerGraphLink[];
  }): unknown;
}

/**
 * Construct and wire the Three.js scene, camera, lights, WebGL renderer, orbit
 * controls, force-graph instance, and raycaster from injected constructors.
 *
 * Keeps all scene configuration (background color, lighting, camera FOV,
 * pixel-ratio clamp, orbit damping, force-graph styling, and raycast plumbing)
 * pure and unit-testable while `main.ts` passes the real Three.js modules.
 *
 * @evidence contracts/common.md#principled-implementation Injects exact Three.js and three-forcegraph constructors so browser builds preserve tree-shaking while unit tests verify every scene configuration value.
 * @evidence contracts/common.md#clear-and-simple-design Separates Three.js object configuration from browser globals in main.ts.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses explicit constructor injection without monkey-patching global Three.js modules or adding test branches.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs list the configured scene, lighting, camera, renderer, controls, graph and raycast behavior.
 * @evidenceExclude contracts/performance.md#efficient-algorithms runs once on viewer mount with O(1) setup; raycast delegates to Three.js.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work reuses a single Raycaster and Vector2 instance across pointermove events.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources scene and renderer lifetimes belong to the mounted browser document.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation configures injected browser WebGL abstractions without OS APIs.
 */
export function createThreeViewerScene(
  three: {
    Scene: new () => {
      background: unknown;
      add(object: unknown): unknown;
    };
    Color: new (hex: number) => unknown;
    AmbientLight: new (hex: number, intensity: number) => unknown;
    DirectionalLight: new (
      hex: number,
      intensity: number,
    ) => {
      position: { set(x: number, y: number, z: number): unknown };
    };
    PerspectiveCamera: new (
      fov: number,
      aspect: number,
      near: number,
      far: number,
    ) => {
      aspect: number;
      near: number;
      far: number;
      position: { set(x: number, y: number, z: number): unknown };
      updateProjectionMatrix(): void;
    };
    WebGLRenderer: new (options: { antialias: boolean }) => {
      domElement: {
        getBoundingClientRect(): {
          left: number;
          top: number;
          width: number;
          height: number;
        };
        addEventListener(
          type: string,
          listener: (event: { clientX: number; clientY: number }) => void,
        ): void;
      };
      setPixelRatio(ratio: number): void;
      setSize(width: number, height: number): void;
      render(scene: unknown, camera: unknown): void;
    };
    OrbitControls: new (
      camera: unknown,
      domElement: unknown,
    ) => {
      enableDamping: boolean;
      dampingFactor: number;
      target: { set(x: number, y: number, z: number): unknown };
      update(): void;
    };
    ThreeForceGraph: new () => ThreeForceGraphInstance;
    Raycaster: new () => {
      setFromCamera(pointer: unknown, camera: unknown): void;
      intersectObjects(objects: unknown[], recursive: boolean): unknown[];
    };
    Vector2: new () => { set(x: number, y: number): unknown };
    devicePixelRatio: number;
  },
  props: Parameters<ViewerHost["createScene"]>[0],
): ReturnType<ViewerHost["createScene"]> {
  const { container, width, height, nodeVal, nodeColor, linkColor } = props;
  const scene = new three.Scene();
  scene.background = new three.Color(0x0a0c10);
  scene.add(new three.AmbientLight(0xffffff, 2));
  const keyLight = new three.DirectionalLight(0xffffff, 0.8);
  keyLight.position.set(1, 1, 1);
  scene.add(keyLight);

  const camera = new three.PerspectiveCamera(50, width / height, 0.1, 1e6);
  camera.position.set(0, 0, 320);

  const renderer = new three.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(three.devicePixelRatio, 2));
  renderer.setSize(width, height);
  (container as { appendChild(child: unknown): unknown }).appendChild(
    renderer.domElement,
  );

  const controls = new three.OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.18;

  const graph = new three.ThreeForceGraph()
    .nodeId("id")
    .nodeRelSize(4)
    .nodeResolution(12)
    .nodeOpacity(0.95)
    .nodeVal(nodeVal)
    .nodeColor(nodeColor)
    .linkColor(linkColor)
    .linkOpacity(0.4)
    .linkWidth(0)
    .warmupTicks(20)
    .cooldownTicks(160) as ReturnType<ViewerHost["createScene"]>["graph"] & {
    children: unknown[];
  };
  scene.add(graph);

  const raycaster = new three.Raycaster();
  const pointer = new three.Vector2();
  return {
    camera,
    controls,
    graph,
    renderer: {
      setSize: (w, h) => renderer.setSize(w, h),
      render: () => renderer.render(scene, camera),
      getBoundingClientRect: () => renderer.domElement.getBoundingClientRect(),
      onPointerMove: (listener) =>
        renderer.domElement.addEventListener("pointermove", listener),
      onPointerLeave: (listener) =>
        renderer.domElement.addEventListener("pointerleave", listener),
    },
    raycast: (ndcX, ndcY) => {
      pointer.set(ndcX, ndcY);
      raycaster.setFromCamera(pointer, camera);
      return raycaster.intersectObjects(graph.children, true) as ReturnType<
        ReturnType<ViewerHost["createScene"]>["raycast"]
      >;
    },
  };
}
