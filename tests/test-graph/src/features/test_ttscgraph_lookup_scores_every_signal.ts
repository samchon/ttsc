import assert from "node:assert/strict";

import { runLookup } from "../../../../packages/graph/src/server/runLookup";
import { type IGraphScene, createSceneGraph } from "../internal/resolverGraph";

/**
 * Verifies the score a lookup gives for every signal, and what it leaves out.
 *
 * 1. Look up small graphs in which one name, word, path, relation, publication or
 *    damping signal differs, and compare every hit with its score.
 * 2. Name each kind in the singular and the plural, with and without a name that
 *    matches.
 * 3. Fill the list and one file past their limits, and ask queries that match
 *    nothing or hold no word.
 *
 * @evidence contracts/testing.md#behavioral-verification The real runLookup over the real memory index answers every row, and the public hits, scores, truncation mark and next action are compared.
 * @evidence contracts/testing.md#independent-expectations Every score is a literal added up by hand from the documented weights, never read from the product.
 * @evidence contracts/testing.md#distinguishing-cases Each weight decides at least one expected score alone, the centrality and publication bounds are exceeded, every word that lifts a damping is asked, and a kind without a matching name must answer nothing.
 * @evidence contracts/testing.md#execution-ownership An exported unit entry over in-process graph memory; it starts no compiler, producer, server or process.
 */
export function test_ttscgraph_lookup_scores_every_signal(): void {
  for (const row of SCORES) {
    const { hits, truncated } = lookup(row, row.query).result;
    assert.deepEqual(
      hits.map(({ name, score }) => `${name} ${score}`),
      row.hits,
      row.label,
    );
    assert.equal(truncated, undefined, row.label);
  }

  for (const [id, facts, query, score] of DAMPED)
    assert.deepEqual(
      lookup({ nodes: [[id, facts]] }, query).result.hits.map(
        (hit) => hit.score,
      ),
      [score],
      `${query} against ${id}`,
    );
  for (const word of SUPPORT_WORDS)
    assert.equal(
      lookup({ nodes: ["examples/a.ts#zipCode:function"] }, `zip ${word}`)
        .result.hits[0]?.score,
      word === "examples" ? 19 : 16,
      word,
    );
  for (const word of ["internal", "private", "implementation", "impl"])
    assert.equal(
      lookup({ nodes: ["src/a.ts#_zip:function"] }, `zip ${word}`).result
        .hits[0]?.score,
      12,
      word,
    );

  const kinds = [
    "function",
    "method",
    "class",
    "interface",
    "type",
    "variable",
  ] as const;
  const items = {
    nodes: kinds.map((kind) => `src/${kind[0]}.ts#item:${kind}`),
  };
  for (const [words, requested] of [
    [
      ["function", "functions"],
      ["function", "method", "variable"],
    ],
    [["method", "methods"], ["method"]],
    [["class", "classes"], ["class"]],
    [["interface", "interfaces"], ["interface"]],
    [["type", "types"], ["type"]],
    [["variable", "variables", "const", "let"], ["variable"]],
  ] as const)
    for (const word of words) {
      const { hits } = lookup(items, `${word} my item`, { limit: 6 }).result;
      assert.deepEqual(
        Object.fromEntries(hits.map((hit) => [hit.kind, hit.score])),
        Object.fromEntries(
          kinds.map((kind) => [
            kind,
            (requested as readonly string[]).includes(kind) ? 28 : 12,
          ]),
        ),
        word,
      );
      const missed = lookup(items, `${word} zebra`);
      assert.deepEqual(missed.result.hits, [], word);
      assert.equal(missed.next.action, "outside", word);
    }

  const crowd = (count: number, file?: string): IGraphScene => ({
    nodes: Array.from(
      { length: count },
      (_, index) => `src/${file ?? index}.ts#zip${index}:function`,
    ),
  });
  for (const [scene, limit, shown, truncated] of [
    [crowd(7), undefined, 5, true],
    [crowd(7), Number.NaN, 5, true],
    [crowd(7), 0, 1, true],
    [crowd(7), 2.9, 2, true],
    [crowd(7), 50, 6, true],
    [crowd(6), 50, 6, undefined],
    [crowd(4, "one"), 6, 3, true],
    [crowd(3, "one"), 6, 3, undefined],
  ] as const) {
    const { next, result } = lookup(scene, "zip", { limit });
    assert.deepEqual(
      result.hits.map(({ name }) => name),
      Array.from({ length: shown }, (_, index) => `zip${index}`),
    );
    assert.equal(result.truncated, truncated);
    assert.equal(next.action, "answer");
  }

  const dependency = { nodes: ["node_modules/z/index.d.ts#zipCode:function"] };
  assert.deepEqual(lookup(dependency, "zip").result.hits, []);
  assert.deepEqual(
    lookup(dependency, "zip", { includeExternal: true }).result.hits.map(
      ({ score }) => score,
    ),
    [9],
  );

  const wordless = lookup(items, "???");
  assert.deepEqual(wordless.result.hits, []);
  assert.equal(wordless.next.action, "clarify");

  const decorators = [{ name: "Injectable", arguments: [] }];
  assert.deepEqual(
    lookup(
      {
        nodes: [
          [
            "src/a.ts#Shop.save:method",
            { signature: "save(): void", decorators },
          ],
        ],
      },
      "Shop.save",
    ).result.hits,
    [
      {
        id: "src/a.ts#Shop.save:method",
        name: "Shop.save",
        kind: "method",
        file: "src/a.ts",
        line: 1,
        score: 240,
        decorators,
        signature: "save(): void",
      },
    ],
  );
}

const SCORES: (IGraphScene & {
  label: string;
  query: string;
  hits: string[];
})[] = [
  {
    // 100 whole query, 12 word, 10 all words, 4 first word leads.
    label: "the query is the name",
    query: "save",
    nodes: ["src/a.ts#save:function"],
    hits: ["save 126"],
  },
  {
    // 100 whole query, 110 code term, 12 own word, 8 owner's word, 10 all.
    label: "the query is the dotted name",
    query: "Shop.save",
    nodes: ["src/a.ts#Shop.save:method", "src/b.ts#Cart.save:method"],
    hits: ["Shop.save 240", "Cart.save 12"],
  },
  {
    // 85 dotted name inside the query, 110 code term, 12 + 8 words.
    label: "the query holds the dotted name",
    query: "how Shop.save runs",
    nodes: ["src/a.ts#Shop.save:method"],
    hits: ["Shop.save 215"],
  },
  {
    // 60 dotted query inside the name, then 95 at a segment or 85 within one.
    label: "the dotted name holds the query",
    query: "shop.save",
    nodes: [
      "src/a.ts#Mall.Workshop.save:method",
      "src/b.ts#Mall.Shop.save:method",
    ],
    hits: ["Mall.Shop.save 185", "Mall.Workshop.save 157"],
  },
  {
    // 110 code term and 12 word, against 8 for the owner's word.
    label: "a quoted name",
    query: "where is `save`",
    nodes: [
      "src/a.ts#Save.all:method",
      "src/b.ts#save:function",
      "src/c.ts#Shop.save:method",
    ],
    hits: ["save 122", "Shop.save 122", "Save.all 8"],
  },
  {
    label: "where each word lands",
    query: "cat log",
    nodes: [
      "src/cat/log.ts#other:function",
      "src/cat.ts#log:function",
      "src/c.ts#catalog:function",
      "src/b.ts#Cat.log:method",
      "src/a.ts#catLog:function",
    ],
    hits: ["catLog 38", "Cat.log 30", "catalog 24", "log 15", "other 6"],
  },
  {
    // 26 for the words, then 2 per doubling of the relations, at most 8.
    label: "how much leans on it",
    query: "zip",
    nodes: [
      "src/a.ts#zipNone:function",
      "src/b.ts#zipOne:function",
      "src/c.ts#zipThree:function",
      "src/d.ts#zipMany:function",
      ...range(31, (index) => `src/user.ts#user${index}:function`),
    ],
    edges: [
      "user0 calls zipOne",
      "user0 calls zipThree",
      "user1 type_ref zipThree",
      "zipThree calls user2",
      ...range(31, (index) => `user${index} calls zipMany`),
    ],
    hits: ["zipMany 34", "zipThree 30", "zipOne 28", "zipNone 26"],
  },
  {
    // 26 times 1.14, 1.28 and at most 1.4; a publication is no relation.
    label: "how many modules publish it",
    query: "zip",
    nodes: [
      "src/a.ts#zipOne:function",
      "src/b.ts#zipThree:function",
      "src/c.ts#zipMany:function",
    ],
    edges: [
      "src/m0.ts exports zipOne",
      ...range(3, (index) => `src/m${index}.ts exports zipThree`),
      ...range(31, (index) => `src/m${index}.ts exports zipMany`),
    ],
    hits: ["zipMany 36", "zipThree 33", "zipOne 30"],
  },
];

/** One declaration whose words are worth 26, 22 or 18 before it is damped. */
const DAMPED: [string, { ignored?: true }, string, number][] = [
  ["src/a.ts#zipCode:function", {}, "zip", 26],
  ["src/a.ts#zipCode:function", { ignored: true }, "zip", 8],
  ["test/a.ts#zipCode:function", {}, "zip", 6],
  ["test/a.ts#zipCode:function", {}, "zip test", 13],
  ["examples/a.ts#zipCode:function", {}, "zip", 9],
  ["src/a.ts#_zip:function", {}, "zip", 18],
  ["src/a.ts#Zip._go:method", {}, "zip", 15],
  ["src/a.ts#zipInternal:function", {}, "zip", 21],
  ["src/a.ts#zipInternals:function", {}, "zip", 21],
  ["src/a.ts#zipInternalize:function", {}, "zip", 26],
  ["src/a.ts#_zip:function", {}, "`_zip`", 132],
  ["src/a.ts#zipInternal:function", {}, "`zipInternal`", 148],
];

const SUPPORT_WORDS = [
  "test",
  "tests",
  "spec",
  "fixture",
  "fixtures",
  "sample",
  "samples",
  "example",
  "examples",
  "generated",
  "build",
  "dist",
];

function lookup(
  scene: IGraphScene,
  query: string,
  props: { limit?: number; includeExternal?: boolean } = {},
): ReturnType<typeof runLookup> {
  return runLookup(createSceneGraph(scene), {
    type: "lookup",
    query,
    ...props,
  });
}

function range(length: number, text: (index: number) => string): string[] {
  return Array.from({ length }, (_, index) => text(index));
}
