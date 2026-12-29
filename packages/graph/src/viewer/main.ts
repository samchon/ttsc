// Vanilla 3D code-graph viewer bundled into @ttsc/graph by esbuild and served by
// `ttsc-graph view`. All pure math, formatting, hit-testing, and lifecycle
// rules live in `./viewerController` and `./legend`; this module only constructs
// the browser Three.js / WebGL objects and passes them to `mountViewer`.
import * as THREE from "three";
import ThreeForceGraph from "three-forcegraph";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

import {
  type ViewerGraphLink,
  type ViewerGraphNode,
  type ViewerHost,
  mountViewer,
} from "./viewerController";

void mountViewer({
  document: document as unknown as ViewerHost["document"],
  search: window.location.search,
  fetch: (url) => fetch(url),
  requestAnimationFrame: (callback) => requestAnimationFrame(callback),
  setTimeout: (callback, ms) => window.setTimeout(callback, ms),
  onResize: (listener) => window.addEventListener("resize", listener),
  createScene: ({
    container,
    width,
    height,
    nodeVal,
    nodeColor,
    linkColor,
  }) => {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0a0c10);
    scene.add(new THREE.AmbientLight(0xffffff, 2));
    const keyLight = new THREE.DirectionalLight(0xffffff, 0.8);
    keyLight.position.set(1, 1, 1);
    scene.add(keyLight);

    const camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 1e6);
    camera.position.set(0, 0, 320);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    (container as HTMLElement).appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.18;

    const graph = new ThreeForceGraph<ViewerGraphNode, ViewerGraphLink>()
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
      .cooldownTicks(160);
    scene.add(graph);

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    return {
      camera,
      controls,
      graph,
      renderer: {
        setSize: (w, h) => renderer.setSize(w, h),
        render: () => renderer.render(scene, camera),
        getBoundingClientRect: () =>
          renderer.domElement.getBoundingClientRect(),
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
  },
});
