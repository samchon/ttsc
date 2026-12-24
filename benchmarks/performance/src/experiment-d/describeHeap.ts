// Temporary experiment. Sizes of a heap snapshot by kind, and what retains them.
import fs from "node:fs";

export function describeHeap(file: string): {
  sizes: Map<string, { bytes: number; count: number }>;
  tree: string[];
} {
  const snapshot = JSON.parse(fs.readFileSync(file, "utf8"));
  const { nodes, edges, strings } = snapshot;
  const meta = snapshot.snapshot.meta;
  const nodeWidth: number = meta.node_fields.length;
  const edgeWidth: number = meta.edge_fields.length;
  const at = (name: string): number => meta.node_fields.indexOf(name);
  const [typeAt, nameAt, sizeAt, edgesAt] = [
    at("type"),
    at("name"),
    at("self_size"),
    at("edge_count"),
  ] as [number, number, number, number];
  const nodeTypes: string[] = meta.node_types[typeAt];
  const edgeTypes: string[] = meta.edge_types[0];
  const count: number = nodes.length / nodeWidth;

  const type = (node: number): string =>
    nodeTypes[nodes[node * nodeWidth + typeAt]]!;
  const name = (node: number): string =>
    String(strings[nodes[node * nodeWidth + nameAt]])
      .slice(0, 90)
      .replace(/\s+/g, " ");
  const size = (node: number): number => nodes[node * nodeWidth + sizeAt];

  const sizes = new Map<string, { bytes: number; count: number }>();
  const first = new Uint32Array(count + 1);
  for (let node = 0, edge = 0; node < count; ++node) {
    first[node] = edge;
    edge += nodes[node * nodeWidth + edgesAt];
    first[node + 1] = edge;
    const kind = type(node);
    const key =
      /string/.test(kind) && size(node) < 65_536
        ? kind
        : `${kind} ${name(node)}`;
    const slot = sizes.get(key) ?? { bytes: 0, count: 0 };
    slot.bytes += size(node);
    ++slot.count;
    sizes.set(key, slot);
  }

  // Dominators after Cooper, Harvey and Kennedy.
  const target = (edge: number): number =>
    edges[edge * edgeWidth + 2] / nodeWidth;
  const weak = (edge: number): boolean =>
    edgeTypes[edges[edge * edgeWidth]] === "weak";
  const position = new Int32Array(count).fill(-1);
  const postorder: number[] = [];
  const seen = new Uint8Array(count);
  const stack: number[] = [0];
  const cursor = Uint32Array.from(first.subarray(0, count));
  seen[0] = 1;
  while (stack.length !== 0) {
    const node = stack[stack.length - 1]!;
    let next = -1;
    while (cursor[node]! < first[node + 1]! && next === -1) {
      const edge = cursor[node]!++;
      if (!weak(edge) && seen[target(edge)] === 0) next = target(edge);
    }
    if (next === -1) {
      position[node] = postorder.length;
      postorder.push(node);
      stack.pop();
    } else {
      seen[next] = 1;
      stack.push(next);
    }
  }
  const incoming = new Uint32Array(count + 1);
  for (const node of postorder)
    for (let edge = first[node]!; edge < first[node + 1]!; ++edge)
      if (!weak(edge)) ++incoming[target(edge) + 1]!;
  for (let node = 0; node < count; ++node) incoming[node + 1]! += incoming[node]!;
  const sources = new Uint32Array(incoming[count]!);
  const filled = Uint32Array.from(incoming.subarray(0, count));
  for (const node of postorder)
    for (let edge = first[node]!; edge < first[node + 1]!; ++edge)
      if (!weak(edge)) sources[filled[target(edge)]!++] = node;
  const dominator = new Int32Array(count).fill(-1);
  dominator[0] = 0;
  for (let changed = true; changed; ) {
    changed = false;
    for (let index = postorder.length - 2; index >= 0; --index) {
      const node = postorder[index]!;
      let found = -1;
      for (let slot = incoming[node]!; slot < incoming[node + 1]!; ++slot) {
        let source = sources[slot]!;
        if (dominator[source] === -1) continue;
        if (found === -1) {
          found = source;
          continue;
        }
        while (source !== found) {
          while (position[source]! < position[found]!)
            source = dominator[source]!;
          while (position[found]! < position[source]!)
            found = dominator[found]!;
        }
      }
      if (dominator[node] !== found) {
        dominator[node] = found;
        changed = true;
      }
    }
  }
  const retained = new Float64Array(count);
  const children = new Map<number, number[]>();
  for (const node of postorder) {
    retained[node]! += size(node);
    if (node === 0) continue;
    const parent = dominator[node]!;
    retained[parent]! += retained[node]!;
    if (retained[node]! < 150_000) continue;
    const list = children.get(parent);
    if (list === undefined) children.set(parent, [node]);
    else list.push(node);
  }
  const edgeName = (from: number, to: number): string => {
    for (let edge = first[from]!; edge < first[from + 1]!; ++edge)
      if (target(edge) === to) {
        const kind = edgeTypes[edges[edge * edgeWidth]];
        const value = edges[edge * edgeWidth + 1];
        return kind === "element" || kind === "hidden"
          ? `[${value}]`
          : String(strings[value]).slice(0, 80);
      }
    return "~";
  };
  const tree: string[] = [];
  const print = (node: number, depth: number): void => {
    if (depth > 14) return;
    for (const child of (children.get(node) ?? []).sort(
      (x, y) => retained[y]! - retained[x]!,
    )) {
      tree.push(
        `RETAINED ${"  ".repeat(depth)}${(retained[child]! / 1024).toFixed(0)} KiB ${edgeName(node, child)}: ${type(child)} ${name(child)}`,
      );
      print(child, depth + 1);
    }
  };
  print(0, 0);
  return { sizes, tree };
}
