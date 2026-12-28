/** The members of a `three` object that hold memory on the graphics card. */
interface IDrawn {
  geometry?: { dispose(): void };
  material?: { dispose(): void } | { dispose(): void }[];
}

/**
 * Releases the geometries and the materials of an object and all below it.
 *
 * Neither `Object3D.remove` nor `WebGLRenderer.dispose` releases them. Many nodes
 * of a graph share one of each, and a second release of the same one does
 * nothing.
 *
 * @param root The object that leaves the scene for good.
 */
export default function disposeTtscWebsiteGraphObjects(root: {
  traverse(visit: (object: object) => void): void;
}): void {
  root.traverse((object) => {
    const { geometry, material }: IDrawn = object;
    geometry?.dispose();
    for (const each of Array.isArray(material) ? material : [material])
      each?.dispose();
  });
}
