// Vanilla 3D code-graph viewer bundled into @ttsc/graph by esbuild and served by
// `ttsc-graph view`. All pure math, formatting, hit-testing, scene setup, and
// lifecycle rules live in `./viewerController` and `./legend`; this module only
// binds the browser Three.js / WebGL constructors and DOM globals.
import * as THREE from "three";
import ThreeForceGraph from "three-forcegraph";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

import {
  type ViewerHost,
  createThreeViewerScene,
  mountViewer,
} from "./viewerController";

void mountViewer({
  document: document as unknown as ViewerHost["document"],
  search: window.location.search,
  fetch: (url) => fetch(url),
  requestAnimationFrame: (callback) => requestAnimationFrame(callback),
  setTimeout: (callback, ms) => window.setTimeout(callback, ms),
  onResize: (listener) => window.addEventListener("resize", listener),
  createScene: (props) =>
    createThreeViewerScene(
      {
        Scene: THREE.Scene,
        Color: THREE.Color,
        AmbientLight: THREE.AmbientLight,
        DirectionalLight: THREE.DirectionalLight,
        PerspectiveCamera: THREE.PerspectiveCamera,
        WebGLRenderer: THREE.WebGLRenderer,
        Raycaster: THREE.Raycaster,
        Vector2: THREE.Vector2,
        OrbitControls,
        ThreeForceGraph: ThreeForceGraph as unknown as Parameters<
          typeof createThreeViewerScene
        >[0]["ThreeForceGraph"],
        devicePixelRatio: window.devicePixelRatio,
      },
      props,
    ),
});
