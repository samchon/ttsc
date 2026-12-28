import assert from "node:assert/strict";

import disposeTtscWebsiteGraphObjects from "../../../../../website/src/components/graph/disposeTtscWebsiteGraphObjects.ts";

/**
 * Verifies the graph viewer releases all that a graph holds on the graphics
 * card (#3961).
 *
 * 1. Author a graph with two nodes that share one geometry, a link with two
 *    materials, and a group that draws nothing.
 * 2. Dispose it, and list what was released.
 *
 * @evidence contracts/testing.md#behavioral-verification The scene of the viewer calls this function with its graph when the page is left.
 * @evidence contracts/testing.md#independent-expectations The documentation of three asks its user to dispose each geometry and each material, and allows it more than once.
 * @evidence contracts/testing.md#distinguishing-cases A material alone, a list of materials and an object with neither stand below one another, so a release of the top alone misses some.
 * @evidence contracts/testing.md#execution-ownership The case authors the objects and opens no graphics context.
 */
export function test_graph_viewer_releases_every_drawn_object(): void {
  const released = new Set<string>();
  const held = (name: string): { dispose(): void } => ({
    dispose: () => void released.add(name),
  });
  const sphere = held("sphere");
  const graph = tree({}, [
    tree({ geometry: sphere, material: held("class") }),
    tree({ geometry: sphere, material: held("function") }, [
      tree({
        geometry: held("line"),
        material: [held("solid"), held("dashed")],
      }),
    ]),
  ]);
  disposeTtscWebsiteGraphObjects(graph);
  assert.deepEqual([...released].sort(), [
    "class",
    "dashed",
    "function",
    "line",
    "solid",
    "sphere",
  ]);
}

interface ITree {
  traverse(visit: (object: object) => void): void;
}

/** An object that visits itself and all below it, as one of three does. */
function tree(members: object, children: ITree[] = []): ITree {
  const self = {
    ...members,
    traverse(visit: (object: object) => void): void {
      visit(self);
      for (const child of children) child.traverse(visit);
    },
  };
  return self;
}
