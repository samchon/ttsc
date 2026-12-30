import assert from "node:assert/strict";

import { runTour } from "../../../../packages/graph/src/server/runTour";
import type { ITtscGraphTour } from "../../../../packages/graph/src/structures/ITtscGraphTour";
import { type IGraphScene, createSceneGraph } from "../internal/resolverGraph";

/**
 * Verifies what a tour opens on and the order of everything it lists around it.
 *
 * 1. Tour two published payment functions and compare every nearby path, test and
 *    answer anchor in order, with and without tests.
 * 2. Fill the nearby and the test list to their limit and one past it, rank one
 *    seed too many, and require only the cut answer to say it is truncated,
 *    whatever the question matches (#4018).
 * 3. Rank small graphs that differ in one fact each, and compare the entrypoints
 *    and the flows.
 * 4. Call a function from a test file outside every declaration, and ask about a
 *    function that nothing ranks.
 *
 * @evidence contracts/testing.md#behavioral-verification The real runTour over the real memory index answers every row, and the rows compare the public result: entrypoints, flows, nearby paths, tests, answer anchors and the truncation mark.
 * @evidence contracts/testing.md#independent-expectations Each graph is written as declarations and relations, and every expected list is written by hand from the documented order: callers first, a stage at a time, the nearest test first, half the seeds for the caller's names.
 * @evidence contracts/testing.md#distinguishing-cases Every ranking row holds a rival that wins when its one fact is ignored: a second named symbol, a restated name, an ignored or external caller, an abstract and a concrete base, a wide, a popular and a mixed function, a member of a published class, an underscore name, a flow inside a longer one, a flow that ends in a hub, a closure, a property that runs nothing, a fifth flow and calls out of the project. Both list limits are met exactly and exceeded by one. A function with two callers has more references than a search for entrypoints would show for it, and its tour is whole.
 * @evidence contracts/testing.md#execution-ownership An exported unit entry over in-process graph memory; it starts no compiler, producer, server or process. Extraction of these relations from TypeScript belongs to the native units.
 */
export function test_ttscgraph_tour_orders_what_surrounds_its_seeds(): void {
  const payments: IScene = {
    nodes: [
      "src/pay/charge.ts#charge:function",
      "src/pay/refund.ts#refund:function",
      "src/net/send.ts#send:function",
      "src/pay/money.ts#Money:interface",
      "src/shop/checkout.ts#checkout:function",
      "src/shop/helpdesk.ts#helpdesk:function",
      "test/charge.ts#chargeRemote:function",
      "src/pay/test/charge.ts#chargeNear:function",
      "test/shop.ts#shopRemote:function",
    ],
    edges: [
      "src/pay/charge.ts exports charge",
      "src/index.ts exports charge",
      "src/pay/refund.ts exports refund",
      "charge type_ref Money",
      "charge calls send",
      "refund calls send",
      "checkout calls charge",
      "charge calls charge",
      "helpdesk calls refund",
      "chargeRemote calls charge",
      "chargeNear calls charge",
      "shopRemote calls checkout",
    ],
  };
  const nearby = [
    "calls checkout",
    "calls helpdesk",
    "calls send",
    "type_ref Money",
  ];
  const tests = [
    "test coverage chargeNear",
    "calls chargeNear",
    "test coverage chargeRemote",
    "calls chargeRemote",
    "test coverage shopRemote",
  ];
  for (const includeTests of [undefined, true, false]) {
    const result = tour(payments, { includeTests });
    const shown = includeTests === false ? [] : tests;
    assert.deepEqual(names(result), ["charge", "refund"]);
    // Refund lands only where charge already landed, so it is not told again.
    assert.deepEqual(flows(result), ["charge"]);
    assert.deepEqual(labels(result.nearby), nearby);
    assert.deepEqual(labels(result.tests), shown);
    assert.deepEqual(labels(result.answerAnchors), [
      "central entrypoint charge",
      "central entrypoint refund",
      ...nearby,
      ...shown,
    ]);
    assert.equal(result.truncated, undefined);
  }

  const seeds = range(5, "seed");
  const crowd: IScene = {
    nodes: [
      ...seeds.map((name) => `src/${name}.ts#${name}:function`),
      ...seeds.flatMap((name) => [
        `src/a.ts#${name}A:function`,
        `src/b.ts#${name}B:function`,
      ]),
      "src/leaf.ts#leaf:function",
    ],
    edges: seeds.flatMap((name) => [
      `src/${name}.ts exports ${name}`,
      `${name}A calls ${name}`,
      `${name}B calls ${name}`,
    ]),
  };
  const tested = (count: number): IScene => ({
    nodes: [
      "src/core.ts#core:function",
      "src/leaf.ts#leaf:function",
      ...range(count, "check").map(
        (name) => `test/${name}.ts#${name}:function`,
      ),
    ],
    edges: [
      "src/core.ts exports core",
      "core calls leaf",
      ...range(count, "check").map((name) => `${name} calls core`),
    ],
  });
  // Whole tables are compared, so one wrong row hides none of the others.
  const limits: { label: string; counts: number[]; truncated?: boolean }[] = [];
  const cuts: {
    label: string;
    scene: IScene;
    question?: string;
    counts: number[];
    truncated?: boolean;
  }[] = [
    { label: "ten nearby", scene: crowd, counts: [10, 0, 14] },
    {
      label: "eleven nearby",
      scene: { ...crowd, edges: [...crowd.edges, "seed0 calls leaf"] },
      counts: [10, 0, 14],
      truncated: true,
    },
    // The calls of two tests are nearby too, and an answer cites a call once.
    { label: "eight tests", scene: tested(4), counts: [3, 8, 10] },
    {
      label: "ten tests",
      scene: tested(5),
      counts: [3, 8, 12],
      truncated: true,
    },
    // The tour holds both callers, however the question finds their function.
    ...["Explain everything", "What does core do?"].map((question) => ({
      label: `two callers, ${question}`,
      scene: {
        nodes: [
          "src/core.ts#core:function",
          "src/use.ts#first:function",
          "src/use.ts#second:function",
        ],
        edges: [
          "src/core.ts exports core",
          "first calls core",
          "second calls core",
        ],
      },
      question,
      counts: [2, 0, 3],
    })),
    {
      label: "six seeds",
      scene: {
        nodes: range(6, "seed").flatMap((name) => [
          `src/${name}.ts#${name}:function`,
          `src/use.ts#${name}User:function`,
        ]),
        edges: range(6, "seed").flatMap((name) => [
          `src/${name}.ts exports ${name}`,
          `${name}User calls ${name}`,
        ]),
      },
      counts: [5, 0, 10],
      truncated: true,
    },
  ];
  for (const { label, scene, question } of cuts) {
    const { nearby, tests, answerAnchors, truncated } = tour(
      scene,
      {},
      question,
    );
    limits.push({
      label,
      counts: [nearby.length, tests.length, answerAnchors.length],
      truncated,
    });
  }
  assert.deepEqual(
    limits,
    cuts.map(({ label, counts, truncated }) => ({ label, counts, truncated })),
  );

  // A test file that calls at its top level has a line and no declaration.
  const top = tour({
    nodes: ["src/core.ts#core:function", "src/leaf.ts#leaf:function"],
    edges: [
      "src/core.ts exports core",
      "core calls leaf",
      "test/top.ts calls core",
    ],
  });
  assert.deepEqual(labels(top.tests), ["calls top.ts"]);

  // Nothing publishes or calls it, so only the question names it.
  const asked = { nodes: ["src/a.ts#alpha:function"], edges: [] };
  assert.deepEqual(names(tour(asked, {}, "What does alpha do?")), ["alpha"]);
  assert.deepEqual(names(tour(asked)), []);

  const hub = {
    nodes: ["src/hub.ts#hub:function", "src/main.ts#main:function"],
    edges: ["src/hub.ts exports hub", "main calls hub"],
  };
  const ranked = RANKINGS.map((row) => {
    const result = tour(
      row.hub === true
        ? {
            nodes: [...row.nodes, ...hub.nodes],
            edges: [...row.edges, ...hub.edges],
          }
        : row,
      { reinterpretations: row.ask ?? [], limit: row.limit },
    );
    return {
      label: row.label,
      entrypoints: names(result),
      flows: row.flows === undefined ? undefined : flows(result),
    };
  });
  assert.deepEqual(
    ranked,
    RANKINGS.map(({ label, entrypoints, flows }) => ({
      label,
      entrypoints,
      flows,
    })),
  );
}

interface IScene extends IGraphScene {
  edges: readonly string[];
}

interface IRanking extends IScene {
  label: string;
  ask?: string[];
  limit?: number;
  /** Adds a published function that one caller runs and no name matches. */
  hub?: true;
  entrypoints: string[];
  flows?: string[];
}

const RANKINGS: IRanking[] = [
  {
    label: "four flows are told, the widest first",
    nodes: [5, 4, 3, 2, 1].flatMap((count) => [
      `src/run${count}.ts#run${count}:function`,
      ...range(count, `step${count}`).map(
        (name) => `src/${name}.ts#${name}:function`,
      ),
    ]),
    edges: [5, 4, 3, 2, 1].flatMap((count) => [
      `src/run${count}.ts exports run${count}`,
      ...range(count, `step${count}`).map(
        (name) => `run${count} calls ${name}`,
      ),
    ]),
    entrypoints: ["run5", "run4", "run3", "run2", "run1"],
    flows: ["run5", "run4", "run3", "run2"],
  },
  {
    label: "a call out of the project is no reach",
    nodes: [
      "src/x.ts#outside:function",
      "src/y.ts#inside:function",
      "src/z.ts#work:function",
      ["node_modules/a/index.d.ts#first:function", { external: true }],
      ["node_modules/b/index.d.ts#second:function", { external: true }],
    ],
    edges: [
      "src/x.ts exports outside",
      "src/y.ts exports inside",
      "outside calls first",
      "outside calls second",
      "inside calls work",
    ],
    entrypoints: ["inside"],
  },
  {
    label: "the caller's names take half the seeds",
    ask: ["alphaPart", "partAlpha"],
    limit: 2,
    hub: true,
    nodes: ["src/x.ts#alphaPart:function", "src/y.ts#partAlpha:function"],
    edges: [],
    entrypoints: ["alphaPart", "hub"],
  },
  {
    label: "a seed that restates a chosen one is skipped",
    ask: ["open door"],
    limit: 2,
    hub: true,
    nodes: ["src/x.ts#openDoor:function", "src/x.ts#openDoorSlowly:function"],
    edges: [
      "src/x.ts exports openDoor",
      "src/x.ts exports openDoorSlowly",
      "main calls openDoor",
      "main calls openDoorSlowly",
    ],
    entrypoints: ["openDoor", "hub"],
  },
  {
    label: "a seed that covers another word comes before a stronger one",
    ask: ["alpha beta"],
    limit: 2,
    nodes: [
      "src/x.ts#alphaOne:function",
      "src/y.ts#alphaTwo:function",
      "src/z.ts#betaOne:function",
      "src/main.ts#main:function",
    ],
    edges: [
      "src/x.ts exports alphaOne",
      "src/y.ts exports alphaTwo",
      "main calls alphaOne",
      "main calls alphaTwo",
    ],
    entrypoints: ["alphaOne", "betaOne"],
  },
  {
    label: "words of the project's own name and short words select nothing",
    ask: ["graph id"],
    hub: true,
    nodes: ["src/x.ts#graphLabel:function", "src/y.ts#idLabel:function"],
    edges: [],
    entrypoints: ["hub"],
  },
  {
    label: "an external or ignored caller is no use of the project",
    hub: true,
    nodes: [
      "src/x.ts#vended:function",
      "src/y.ts#generated:function",
      ["src/vendor.ts#vendor:function", { external: true }],
      ["src/output.ts#output:function", { ignored: true }],
    ],
    edges: [
      "src/x.ts exports vended",
      "src/y.ts exports generated",
      "vendor calls vended",
      "output calls generated",
    ],
    entrypoints: ["hub"],
  },
  {
    label: "reach crosses an abstract member and stops at a concrete one",
    nodes: [
      "src/solid.ts#solid:function",
      "src/rival.ts#rival:function",
      "src/run.ts#run:function",
      "src/port.ts#Port:interface",
      "src/port.ts#Port.open:method",
      "src/tcp.ts#Tcp:class",
      "src/tcp.ts#Tcp.open:method",
      "src/socket.ts#socket:function",
      "src/base.ts#Base:class",
      "src/base.ts#Base.close:method",
      "src/derived.ts#Derived:class",
      "src/derived.ts#Derived.close:method",
      "src/d1.ts#first:function",
      "src/d2.ts#second:function",
    ],
    edges: [
      "src/solid.ts exports solid",
      "src/rival.ts exports rival",
      "src/run.ts exports run",
      "run calls Port.open",
      "Tcp.open implements Port.open",
      "Tcp.open calls socket",
      "rival calls first",
      "rival calls second",
      "solid calls Base.close",
      "Derived.close overrides Base.close",
      "Derived.close calls first",
      "Derived.close calls second",
    ],
    entrypoints: ["run", "rival", "solid"],
  },
  {
    label: "the stronger of reach and use counts, not both",
    nodes: [
      "src/mixed.ts#mixed:function",
      "src/wide.ts#wide:function",
      "src/popular.ts#popular:function",
      ...range(3, "part").map((name) => `src/${name}.ts#${name}:function`),
      ...range(3, "user").map((name) => `src/user.ts#${name}:function`),
    ],
    edges: [
      "src/mixed.ts exports mixed",
      "src/wide.ts exports wide",
      "src/popular.ts exports popular",
      ...range(3, "part").map((name) => `wide calls ${name}`),
      ...range(3, "user").map((name) => `${name} calls popular`),
      ...range(2, "part").map((name) => `mixed calls ${name}`),
      ...range(2, "user").map((name) => `${name} calls mixed`),
    ],
    entrypoints: ["wide", "popular", "mixed"],
  },
  {
    label: "a member is as public as its class, an unpublished function is not",
    nodes: [
      "src/shop.ts#Shop:class",
      "src/shop.ts#Shop.sell:method",
      "src/shop.ts#inner:function",
      "src/main.ts#main:function",
    ],
    edges: [
      "src/shop.ts exports Shop",
      "main calls Shop.sell",
      "main calls inner",
    ],
    entrypoints: ["Shop.sell"],
  },
  {
    label: "an underscore name yields to a plain one",
    hub: true,
    nodes: ["src/x.ts#_hidden:function"],
    edges: [
      "src/x.ts exports _hidden",
      "src/y.ts exports _hidden",
      "src/z.ts exports _hidden",
      "main calls _hidden",
    ],
    entrypoints: ["hub", "_hidden"],
  },
  {
    label: "a flow is told again only when most of it lands elsewhere",
    nodes: [
      "src/x.ts#told:function",
      "src/y.ts#repeat:function",
      "src/z.ts#other:function",
      ...range(5, "work").map((name) => `src/work.ts#${name}:function`),
    ],
    edges: [
      "src/x.ts exports told",
      "src/y.ts exports repeat",
      "src/z.ts exports other",
      "told calls work0",
      "told calls work1",
      "told calls work2",
      "repeat calls work1",
      "repeat calls work2",
      "repeat calls work3",
      "other calls work2",
      "other calls work4",
    ],
    entrypoints: ["told", "repeat", "other"],
    flows: ["told", "other"],
  },
  {
    label: "a short flow inside a longer one is told already",
    nodes: [
      "src/x.ts#long:function",
      "src/y.ts#short:function",
      ...range(5, "work").map((name) => `src/work.ts#${name}:function`),
    ],
    edges: [
      "src/x.ts exports long",
      "src/y.ts exports short",
      ...range(5, "work").map((name) => `long calls ${name}`),
      "short calls work0",
    ],
    entrypoints: ["long", "short"],
    flows: ["long"],
  },
  {
    label: "a flow into a leaf with twelve callers yields to a moving one",
    nodes: [
      "src/x.ts#run:function",
      "src/y.ts#wrap:function",
      "src/z.ts#step:function",
      "src/z.ts#audit:function",
      ...range(11, "user").map((name) => `src/user.ts#${name}:function`),
    ],
    edges: [
      "src/x.ts exports run",
      "src/y.ts exports wrap",
      "run calls step",
      "wrap calls audit",
      ...range(11, "user").map((name) => `${name} calls audit`),
    ],
    entrypoints: ["run", "wrap"],
    flows: ["run"],
  },
  {
    label: "a closure is no seed",
    hub: true,
    nodes: [["src/x.ts#inner:function", { closure: true }]],
    edges: [
      "src/x.ts exports inner",
      "src/y.ts exports inner",
      "main calls inner",
    ],
    entrypoints: ["hub"],
  },
  {
    label: "a property that runs nothing is no seed",
    hub: true,
    nodes: ["src/x.ts#Box:class", "src/x.ts#Box.size:property"],
    edges: [
      "src/x.ts exports Box",
      "src/y.ts exports Box",
      "main calls Box.size",
    ],
    entrypoints: ["hub"],
  },
];

/** Tour one scene, with a question no declaration matches unless one is given. */
function tour(
  scene: IScene,
  props: Partial<ITtscGraphTour.IRequest> = {},
  question = "Explain everything",
): ITtscGraphTour {
  return runTour(
    createSceneGraph(scene),
    { type: "tour", reinterpretations: [], ...props },
    question,
  ).result;
}

function names(result: ITtscGraphTour): string[] {
  return result.entrypoints.map((node) => node.name);
}

function flows(result: ITtscGraphTour): string[] {
  return result.primaryFlow.map((flow) => flow.start.name);
}

/** An anchor's reason, with the declaration when the reason does not name it. */
function labels(anchors: readonly ITtscGraphTour.IAnchor[]): string[] {
  return anchors.map(({ reason, name }) =>
    reason.endsWith(` ${name}`) ? reason : `${reason} ${name}`,
  );
}

function range(length: number, prefix: string): string[] {
  return Array.from({ length }, (_, index) => `${prefix}${index}`);
}
