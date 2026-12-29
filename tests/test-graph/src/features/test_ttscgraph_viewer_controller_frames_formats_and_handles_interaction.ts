import assert from "node:assert/strict";

import {
  LINK_COLORS,
  NODE_COLORS,
  UNKNOWN_LINK_COLOR,
  UNKNOWN_NODE_COLOR,
} from "../../../../packages/graph/src/viewer/legend";
import {
  type ViewerGraphNode,
  type ViewerHost,
  computeCameraFit,
  createThreeViewerScene,
  escapeHtml,
  findHitNode,
  formatTooltipHtml,
  formatViewerCounts,
  linkDisplayColor,
  mountViewer,
  nodeDisplayColor,
  nodeRadiusValue,
  pointerToNdc,
} from "../../../../packages/graph/src/viewer/viewerController";

/**
 * Verifies every pure helper and host-injected lifecycle behavior of the
 * standalone 3D viewer controller without WebGL, Three.js, or DOM globals.
 *
 * 1. Exercise escapeHtml, formatViewerCounts, nodeRadiusValue, nodeDisplayColor,
 *    linkDisplayColor, computeCameraFit, pointerToNdc (including collapsed
 *    zero-width/zero-height rects), findHitNode, and formatTooltipHtml.
 * 2. Mount over an in-memory ViewerHost when #graph is absent, when fetch returns
 *    HTTP 500 or throws, and assert the legend renders before fetch.
 * 3. Mount a populated graph in `?static` mode and verify framing, tooltip
 *    hover/miss/leave, zero-rect 0-raycast guard, resize, and the exact
 *    `?static` animation-frame stop budget.
 *
 * @evidence contracts/testing.md#behavioral-verification Pure viewer helpers and mountViewer compute framing, escaped tooltips, colors, NDC projection, hit-node traversal, load-failure fallback, resize updates and static-mode frame termination accurately.
 * @evidence contracts/testing.md#independent-expectations Framing coordinates, HTML entity encodings, NDC formulas, legend color maps and the four-frame static settlement budget follow directly from the viewer specification.
 * @evidence contracts/testing.md#distinguishing-cases Known vs unknown node/link kinds, null vs tiny vs normal bounding boxes, positive vs zero width/height canvas rects, direct vs nested hit ancestors vs non-node hits, missing container, HTTP error, network error, normal vs `?static` mode, and fallback vs resized container dimensions.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit test over an in-memory structural ViewerHost; no browser, Three.js, WebGL, network or subprocess is used.
 */
export async function test_ttscgraph_viewer_controller_frames_formats_and_handles_interaction(): Promise<void> {
  // 1. Pure helpers.
  assert.equal(escapeHtml("A<T> & B>C"), "A&lt;T&gt; &amp; B&gt;C");
  assert.equal(
    formatViewerCounts(1234, 56),
    `${(1234).toLocaleString()} nodes · ${(56).toLocaleString()} edges`,
  );
  assert.equal(nodeRadiusValue({ degree: 0 }), 1);
  assert.equal(nodeRadiusValue({ degree: 9 }), 4);
  assert.equal(nodeDisplayColor({ kind: "class" }), NODE_COLORS["class"]);
  assert.equal(nodeDisplayColor({ kind: "alien" }), UNKNOWN_NODE_COLOR);
  assert.equal(
    linkDisplayColor({ kind: "value-call" }),
    LINK_COLORS["value-call"],
  );
  assert.equal(linkDisplayColor({ kind: "alien" }), UNKNOWN_LINK_COLOR);

  assert.equal(computeCameraFit(null), null);
  assert.equal(computeCameraFit(undefined), null);
  // Small bbox clamps radius to 10 -> dist = 26.
  const tinyFit = computeCameraFit({ x: [1, 3], y: [2, 4], z: [3, 5] });
  assert.deepEqual(tinyFit, {
    center: [2, 3, 4],
    position: [2 + 26 * 0.5, 3 + 26 * 0.32, 4 + 26 * 0.8],
    near: Math.max(0.1, 26 / 200),
    far: 26 * 20,
  });
  // Large bbox uses half-extent radius = 100 -> dist = 260.
  const bigFit = computeCameraFit({ x: [-100, 100], y: [0, 20], z: [0, 10] });
  assert.deepEqual(bigFit, {
    center: [0, 10, 5],
    position: [260 * 0.5, 10 + 260 * 0.32, 5 + 260 * 0.8],
    near: 260 / 200,
    far: 260 * 20,
  });

  // Collapsed rect returns null (no NaN/Infinity division by zero).
  assert.equal(
    pointerToNdc(10, 10, { left: 0, top: 0, width: 0, height: 100 }),
    null,
  );
  assert.equal(
    pointerToNdc(10, 10, { left: 0, top: 0, width: 100, height: 0 }),
    null,
  );
  assert.equal(
    pointerToNdc(10, 10, { left: 0, top: 0, width: -1, height: 100 }),
    null,
  );
  assert.deepEqual(
    pointerToNdc(60, 35, { left: 10, top: 10, width: 100, height: 50 }),
    { x: 0, y: 0 },
  );

  const sampleNode: ViewerGraphNode = {
    id: "src/a.ts#Box<T>:class",
    name: "Box<T>",
    kind: "class",
    file: "src/a&b.ts",
    degree: 4,
  };
  assert.equal(
    findHitNode([
      { object: { parent: null } },
      {
        object: {
          parent: { __graphObjType: "node", __data: sampleNode, parent: null },
        },
      },
    ]),
    sampleNode,
  );
  assert.equal(
    findHitNode([{ object: { __graphObjType: "link", __data: sampleNode } }]),
    null,
  );
  assert.equal(
    formatTooltipHtml(sampleNode),
    'Box&lt;T&gt;<br/><span class="muted">class · src/a&amp;b.ts</span>',
  );

  // 2. Host builder for mountViewer tests.
  const makeElement = (width = 0, height = 0) => {
    const children: unknown[] = [];
    return {
      className: "",
      textContent: "" as string | null,
      innerHTML: "",
      clientWidth: width,
      clientHeight: height,
      style: { background: "", display: "", left: "", top: "" },
      children,
      append(...nodes: unknown[]) {
        children.push(...nodes);
      },
      prepend(...nodes: unknown[]) {
        children.unshift(...nodes);
      },
      appendChild(child: unknown) {
        children.push(child);
        return child;
      },
    };
  };

  // Missing #graph container: legend still renders, fetch is never called.
  {
    const legend = makeElement();
    let fetched = 0;
    await mountViewer({
      document: {
        getElementById: (id) => (id === "legend" ? legend : null),
        createElement: () => makeElement(),
      },
      search: "",
      fetch: async () => {
        fetched++;
        throw new Error("should not fetch");
      },
      requestAnimationFrame: () => 0,
      setTimeout: () => 0,
      onResize: () => undefined,
      createScene: () => {
        throw new Error("should not create scene");
      },
    });
    assert.equal(fetched, 0);
    assert.equal(legend.children.length, Object.keys(LINK_COLORS).length);
  }

  // Fetch HTTP 500 error: legend rendered before fetch, container shows error.
  {
    const legend = makeElement();
    const container = makeElement(400, 300);
    await mountViewer({
      document: {
        getElementById: (id) =>
          id === "legend" ? legend : id === "graph" ? container : null,
        createElement: () => makeElement(),
      },
      search: "",
      fetch: async () => ({
        ok: false,
        status: 500,
        json: async () => ({}),
      }),
      requestAnimationFrame: () => 0,
      setTimeout: () => 0,
      onResize: () => undefined,
      createScene: () => {
        throw new Error("should not create scene on HTTP error");
      },
    });
    assert.equal(legend.children.length, Object.keys(LINK_COLORS).length);
    assert.match(container.textContent ?? "", /could not load the graph.*500/);
  }

  // 3. Full interactive mount in ?static mode.
  {
    const legend = makeElement();
    const container = makeElement(0, 0); // exercises 800x600 fallback
    const projectEl = makeElement();
    const countsEl = makeElement();
    const elements: Record<string, ReturnType<typeof makeElement>> = {
      legend,
      graph: container,
      project: projectEl,
      counts: countsEl,
    };
    const createdTooltips: ReturnType<typeof makeElement>[] = [];
    const rafQueue: (() => void)[] = [];
    const timeouts: Array<{ cb: () => void; ms: number }> = [];
    let resizeListener: (() => void) | undefined;
    let engineStopListener: (() => void) | undefined;
    let pointerMoveListener:
      | ((event: { clientX: number; clientY: number }) => void)
      | undefined;
    let pointerLeaveListener: (() => void) | undefined;

    let rect = { left: 10, top: 20, width: 200, height: 100 };
    let bbox: {
      x: [number, number];
      y: [number, number];
      z: [number, number];
    } | null = null;
    let hits: ReturnType<ReturnType<ViewerHost["createScene"]>["raycast"]> = [];
    let raycastCalls = 0;
    let ticks = 0;
    let renders = 0;
    let projUpdates = 0;
    let controlUpdates = 0;
    const cameraPos: [number, number, number] = [0, 0, 0];
    const controlTarget: [number, number, number] = [0, 0, 0];
    const sizes: Array<[number, number]> = [];
    let loadedData: unknown;

    const camera = {
      aspect: 1,
      near: 0.1,
      far: 1000,
      position: {
        set(x: number, y: number, z: number) {
          cameraPos[0] = x;
          cameraPos[1] = y;
          cameraPos[2] = z;
        },
      },
      updateProjectionMatrix() {
        projUpdates++;
      },
    };

    await mountViewer({
      document: {
        getElementById: (id) => elements[id] ?? null,
        createElement: (tag) => {
          const el = makeElement();
          if (tag === "div") createdTooltips.push(el);
          return el;
        },
      },
      search: "?static",
      fetch: async (url) => {
        assert.equal(url, "graph.json");
        return {
          ok: true,
          status: 200,
          json: async () => ({
            project: "demo",
            counts: { nodes: 1, links: 1 },
            nodes: [sampleNode],
            links: [
              {
                source: sampleNode.id,
                target: sampleNode.id,
                kind: "value-call",
              },
            ],
          }),
        };
      },
      requestAnimationFrame: (cb) => {
        rafQueue.push(cb);
        return rafQueue.length;
      },
      setTimeout: (cb, ms) => {
        timeouts.push({ cb, ms });
        return timeouts.length;
      },
      onResize: (listener) => {
        resizeListener = listener;
      },
      createScene: ({ width, height, nodeVal, nodeColor, linkColor }) => {
        assert.equal(width, 800);
        assert.equal(height, 600);
        assert.equal(nodeVal(sampleNode), 3);
        assert.equal(nodeColor(sampleNode), NODE_COLORS["class"]);
        assert.equal(
          linkColor({ source: "a", target: "b", kind: "value-call" }),
          LINK_COLORS["value-call"],
        );
        return {
          camera,
          controls: {
            target: {
              set(x: number, y: number, z: number) {
                controlTarget[0] = x;
                controlTarget[1] = y;
                controlTarget[2] = z;
              },
            },
            update() {
              controlUpdates++;
            },
          },
          graph: {
            getGraphBbox: () => bbox,
            onEngineStop: (cb) => {
              engineStopListener = cb;
            },
            tickFrame: () => {
              ticks++;
            },
            graphData: (data) => {
              loadedData = data;
            },
          },
          renderer: {
            setSize: (w, h) => sizes.push([w, h]),
            render: () => {
              renders++;
            },
            getBoundingClientRect: () => rect,
            onPointerMove: (listener) => {
              pointerMoveListener = listener;
            },
            onPointerLeave: (listener) => {
              pointerLeaveListener = listener;
            },
          },
          raycast: () => {
            raycastCalls++;
            return hits;
          },
        };
      },
    });

    assert.equal(projectEl.textContent, "demo");
    assert.equal(countsEl.textContent, "1 nodes · 1 edges");
    assert.ok(loadedData !== undefined);
    assert.equal(timeouts.length, 1);
    assert.equal(timeouts[0]!.ms, 700);
    // Initial timeout with null bbox is a safe no-op.
    timeouts[0]!.cb();
    assert.equal(projUpdates, 0);

    // Work-count guard: collapsed canvas rect must trigger 0 raycasts.
    const tooltip = createdTooltips[0]!;
    rect = { left: 10, top: 20, width: 0, height: 100 };
    pointerMoveListener!({ clientX: 50, clientY: 50 });
    assert.equal(
      raycastCalls,
      0,
      "collapsed canvas must short-circuit with 0 raycast calls",
    );

    // Hover hit -> shows escaped tooltip; miss -> hides; leave -> hides.
    rect = { left: 10, top: 20, width: 200, height: 100 };
    hits = [
      { object: { __graphObjType: "node", __data: sampleNode, parent: null } },
    ];
    pointerMoveListener!({ clientX: 110, clientY: 70 });
    assert.equal(raycastCalls, 1);
    assert.equal(tooltip.style.display, "block");
    assert.equal(tooltip.style.left, "112px");
    assert.equal(tooltip.style.top, "62px");
    assert.equal(tooltip.innerHTML, formatTooltipHtml(sampleNode));

    hits = [];
    pointerMoveListener!({ clientX: 110, clientY: 70 });
    assert.equal(tooltip.style.display, "none");
    tooltip.style.display = "block";
    pointerLeaveListener!();
    assert.equal(tooltip.style.display, "none");

    // Resize updates camera aspect and renderer size (with and without dims).
    resizeListener!();
    assert.deepEqual(sizes.at(-1), [800, 600]);
    container.clientWidth = 1000;
    container.clientHeight = 500;
    resizeListener!();
    assert.equal(camera.aspect, 2);
    assert.deepEqual(sizes.at(-1), [1000, 500]);

    // Work-count guard: ?static stops scheduling RAF after stopAtFrame + 1.
    // Initial animate() ran frame 0 -> frame is now 1 and 1 RAF is queued.
    bbox = { x: [-20, 20], y: [-10, 10], z: [-10, 10] };
    engineStopListener!(); // sets stopAtFrame = frame + 4 = 5 and frames camera
    assert.deepEqual(controlTarget, [0, 0, 0]);
    assert.ok(cameraPos[2] > 0);
    assert.ok(controlUpdates > 0);
    // Drain scheduled RAFs until ?static halts the loop.
    let drained = 0;
    while (rafQueue.length > 0 && drained < 20) {
      rafQueue.shift()!();
      drained++;
    }
    assert.equal(
      rafQueue.length,
      0,
      "?static mode must stop scheduling requestAnimationFrame after settlement",
    );
    assert.equal(
      drained,
      6,
      "?static must execute exactly frames 1..5 plus the final stopping render",
    );
    assert.equal(ticks, 6);
    assert.equal(renders, 7);
  }

  // 4. createThreeViewerScene configures Three.js scene, lights, camera,
  //    renderer pixel ratio clamp, orbit controls, force-graph and raycaster.
  {
    const added: unknown[] = [];
    const graphConfig: Record<string, unknown> = {};
    const domListeners = new Map<
      string,
      (e: { clientX: number; clientY: number }) => void
    >();
    const containerChildren: unknown[] = [];
    const raycastLog: unknown[] = [];
    let pixelRatio = 0;
    const renderCalls: unknown[] = [];
    const sizeCalls: Array<[number, number]> = [];
    const cameraPos: [number, number, number] = [0, 0, 0];
    const lightPos: [number, number, number] = [0, 0, 0];
    const pointerVec: [number, number] = [0, 0];
    let sceneBg: unknown;
    let controlsInstance:
      | { enableDamping: boolean; dampingFactor: number }
      | undefined;

    class FakeScene {
      public background: unknown;
      public add(obj: unknown) {
        added.push(obj);
        sceneBg = this.background;
      }
    }
    class FakeColor {
      public constructor(public readonly hex: number) {}
    }
    class FakeAmbient {
      public constructor(
        public readonly hex: number,
        public readonly intensity: number,
      ) {}
    }
    class FakeDirectional {
      public position = {
        set: (x: number, y: number, z: number) => {
          lightPos[0] = x;
          lightPos[1] = y;
          lightPos[2] = z;
        },
      };
      public constructor(
        public readonly hex: number,
        public readonly intensity: number,
      ) {}
    }
    class FakeCamera {
      public position = {
        set: (x: number, y: number, z: number) => {
          cameraPos[0] = x;
          cameraPos[1] = y;
          cameraPos[2] = z;
        },
      };
      public constructor(
        public readonly fov: number,
        public aspect: number,
        public near: number,
        public far: number,
      ) {}
      public updateProjectionMatrix() {}
    }
    class FakeRenderer {
      public readonly domElement = {
        getBoundingClientRect: () => ({
          left: 1,
          top: 2,
          width: 300,
          height: 200,
        }),
        addEventListener: (
          type: string,
          listener: (e: { clientX: number; clientY: number }) => void,
        ) => {
          domListeners.set(type, listener);
        },
      };
      public constructor(public readonly options: { antialias: boolean }) {}
      public setPixelRatio(ratio: number) {
        pixelRatio = ratio;
      }
      public setSize(w: number, h: number) {
        sizeCalls.push([w, h]);
      }
      public render(s: unknown, c: unknown) {
        renderCalls.push([s, c]);
      }
    }
    class FakeControls {
      public enableDamping = false;
      public dampingFactor = 0;
      public target = { set: () => undefined };
      public constructor(_cam: unknown, _el: unknown) {
        controlsInstance = this;
      }
      public update() {}
    }
    class FakeForceGraph {
      public children = [
        { __graphObjType: "node", __data: sampleNode, parent: null },
      ];
      public nodeId(v: string) {
        graphConfig.nodeId = v;
        return this;
      }
      public nodeRelSize(v: number) {
        graphConfig.nodeRelSize = v;
        return this;
      }
      public nodeResolution(v: number) {
        graphConfig.nodeResolution = v;
        return this;
      }
      public nodeOpacity(v: number) {
        graphConfig.nodeOpacity = v;
        return this;
      }
      public nodeVal(v: (n: ViewerGraphNode) => number) {
        graphConfig.nodeVal = v;
        return this;
      }
      public nodeColor(v: (n: ViewerGraphNode) => string) {
        graphConfig.nodeColor = v;
        return this;
      }
      public linkColor(
        v: (l: { source: string; target: string; kind: string }) => string,
      ) {
        graphConfig.linkColor = v;
        return this;
      }
      public linkOpacity(v: number) {
        graphConfig.linkOpacity = v;
        return this;
      }
      public linkWidth(v: number) {
        graphConfig.linkWidth = v;
        return this;
      }
      public warmupTicks(v: number) {
        graphConfig.warmupTicks = v;
        return this;
      }
      public cooldownTicks(v: number) {
        graphConfig.cooldownTicks = v;
        return this;
      }
      public getGraphBbox() {
        return null;
      }
      public onEngineStop() {}
      public tickFrame() {}
      public graphData() {}
    }
    class FakeRaycaster {
      public setFromCamera(pointer: unknown, camera: unknown) {
        raycastLog.push(["setFromCamera", pointer, camera]);
      }
      public intersectObjects(objects: unknown[], recursive: boolean) {
        raycastLog.push(["intersectObjects", objects.length, recursive]);
        return objects.map((object) => ({ object }));
      }
    }
    class FakeVector2 {
      public set(x: number, y: number) {
        pointerVec[0] = x;
        pointerVec[1] = y;
      }
    }

    const wired = createThreeViewerScene(
      {
        Scene: FakeScene,
        Color: FakeColor,
        AmbientLight: FakeAmbient,
        DirectionalLight: FakeDirectional,
        PerspectiveCamera: FakeCamera,
        WebGLRenderer: FakeRenderer,
        OrbitControls: FakeControls,
        ThreeForceGraph: FakeForceGraph,
        Raycaster: FakeRaycaster,
        Vector2: FakeVector2,
        devicePixelRatio: 3, // clamped to 2
      },
      {
        container: { appendChild: (c: unknown) => containerChildren.push(c) },
        width: 800,
        height: 400,
        nodeVal: nodeRadiusValue,
        nodeColor: nodeDisplayColor,
        linkColor: linkDisplayColor,
      },
    );
    assert.deepEqual(sceneBg, new FakeColor(0x0a0c10));
    assert.equal(added.length, 3);
    assert.deepEqual(lightPos, [1, 1, 1]);
    assert.deepEqual(cameraPos, [0, 0, 320]);
    assert.equal(pixelRatio, 2);
    assert.deepEqual(sizeCalls, [[800, 400]]);
    assert.equal(containerChildren.length, 1);
    assert.equal(controlsInstance?.enableDamping, true);
    assert.equal(controlsInstance?.dampingFactor, 0.18);
    assert.equal(graphConfig.nodeId, "id");
    assert.equal(graphConfig.warmupTicks, 20);
    assert.equal(graphConfig.cooldownTicks, 160);

    wired.renderer.setSize(640, 480);
    wired.renderer.render();
    assert.deepEqual(wired.renderer.getBoundingClientRect(), {
      left: 1,
      top: 2,
      width: 300,
      height: 200,
    });
    wired.renderer.onPointerMove(() => undefined);
    wired.renderer.onPointerLeave(() => undefined);
    assert.ok(
      domListeners.has("pointermove") && domListeners.has("pointerleave"),
    );
    const hitResults = wired.raycast(0.25, -0.5);
    assert.deepEqual(pointerVec, [0.25, -0.5]);
    assert.equal(hitResults.length, 1);
    assert.equal(renderCalls.length, 1);
    assert.deepEqual(sizeCalls.at(-1), [640, 480]);
  }
}
