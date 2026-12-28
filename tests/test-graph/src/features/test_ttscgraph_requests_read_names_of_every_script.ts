import assert from "node:assert/strict";

import { identifierWords } from "../../../../packages/graph/src/server/identifierWords";
import { runEntrypoints } from "../../../../packages/graph/src/server/runEntrypoints";
import { runLookup } from "../../../../packages/graph/src/server/runLookup";
import { runTour } from "../../../../packages/graph/src/server/runTour";
import { createSceneGraph } from "../internal/resolverGraph";

/**
 * Verifies lookup, entrypoints and tour find a declaration whose name is not
 * written in ASCII, and any name that touches the next word of the sentence.
 *
 * The word splitter and the name patterns knew ASCII letters only. A lookup of
 * an exact Korean name answered that the query had no searchable term
 * (samchon/ttsc#3579). Korean, Japanese and Chinese write particles and other
 * words directly beside a name, so characters alone do not end one there.
 *
 * 1. Split names of several scripts into words, with a change of script, an
 *    accent, a mark of its own and a digit.
 * 2. Look up a plain, a dotted, a quoted and a described name. A plain and a
 *    dotted one score what an ASCII name does.
 * 3. Read a quoted and a dotted mention from a question.
 * 4. Guess a word of two characters: the tour opens on the name that holds it. Two
 *    Latin letters say too little, and open nothing.
 * 5. Ask with a word directly behind or before an ASCII name and one of another
 *    script: every request answers as for the name alone. A sentence without a
 *    space after its period mentions nothing.
 * 6. Mention a member of three parts, a name no declaration has and a declared
 *    member behind an undeclared owner, each with a particle.
 *
 * @evidence contracts/testing.md#behavioral-verification The real splitter and the three real requests answer over the real memory index; words, hits, scores, mentions and the leading flow are compared.
 * @evidence contracts/testing.md#independent-expectations Words and names are authored by hand, and both scores are those the ASCII names of the lookup unit have.
 * @evidence contracts/testing.md#distinguishing-cases Korean, Japanese, accented and mixed names stand beside ASCII ones that must not answer, and a guess of two characters without case opens a flow that two Latin letters do not. The same names stand alone, with a particle behind them and with a verb before them.
 * @evidence contracts/testing.md#execution-ownership An exported unit entry over in-process graph memory; it starts no compiler, producer, server or process.
 */
export function test_ttscgraph_requests_read_names_of_every_script(): void {
  // 1.
  for (const [name, words] of [
    ["가격계산", ["가격계산"]],
    ["가격2차", ["가격", "2", "차"]],
    ["save2를", ["save2", "를"]],
    ["get가격Map", ["get", "가격", "map"]],
    ["エラー_ID", ["エラー", "id"]],
    ["caféCrème", ["café", "crème"]],
    ["cafe\u0301Bar", ["cafe\u0301", "bar"]],
    ["ÜberHTTPServer", ["über", "http", "server"]],
    ["문서/가격#할인", ["문서", "가격", "할인"]],
  ] as const)
    assert.deepEqual(identifierWords(name), words, `the words of ${name}`);

  // 2.
  const graph = createSceneGraph({
    nodes: [
      "src/price.ts#가격계산:function",
      "src/order.ts#주문:class",
      "src/order.ts#주문.취소:method",
      "src/error.ts#エラー:class",
      "src/menu.ts#café:function",
      "src/other.ts#calculate:function",
    ],
  });
  const lookup = (query: string) =>
    runLookup(graph, { type: "lookup", query }).result.hits;
  assert.deepEqual(
    lookup("가격계산").map(({ name, score }) => [name, score]),
    [["가격계산", 126]],
  );
  assert.deepEqual(
    lookup("주문.취소").map(({ name, score }) => [name, score]),
    [
      ["주문.취소", 240],
      ["주문", 16],
    ],
  );
  for (const [query, name] of [
    ["エラー", "エラー"],
    ["café", "café"],
    ["where is `취소`", "주문.취소"],
    ["the 취소 method", "주문.취소"],
  ] as const)
    assert.equal(lookup(query)[0]?.name, name, query);

  // 3.
  assert.deepEqual(
    runEntrypoints(graph, {
      type: "entrypoints",
      query: "Does `가격계산` run before 주문.취소?",
    }).result.mentions.map(({ handle, node }) => [handle, node?.id]),
    [
      ["가격계산", "src/price.ts#가격계산:function"],
      ["주문.취소", "src/order.ts#주문.취소:method"],
    ],
  );

  // 4.
  const flows = createSceneGraph({
    nodes: [
      "src/shop.ts#abHandler:function",
      "src/shop.ts#주문Handler:function",
      "src/shop.ts#charge:function",
      "src/shop.ts#결제:function",
    ],
    edges: ["abHandler calls charge 11", "주문Handler calls 결제 12"],
  });
  const opened = (guess: string) =>
    runTour(flows, { type: "tour", reinterpretations: [guess] }, "Follow it")
      .result.primaryFlow[0]?.steps;
  assert.deepEqual(opened("주문"), [
    "주문Handler -[calls at src/shop.ts:12]-> 결제",
  ]);
  assert.equal(opened("ab"), undefined);

  // 5.
  const sale = createSceneGraph({
    nodes: [
      "src/sale.ts#Order:class",
      "src/sale.ts#Order.cancel:method",
      "src/sale.ts#refund:function",
      "src/shop.ts#订单:class",
      "src/shop.ts#订单.取消:method",
      "src/shop.ts#退款:function",
    ],
    edges: ["Order.cancel calls refund 21", "订单.取消 calls 退款 34"],
  });
  const ascii = [
    "Order",
    "Order.cancel",
    "Order.cancel -[calls at src/sale.ts:21]-> refund",
  ] as const;
  const other = [
    "订单",
    "订单.取消",
    "订单.取消 -[calls at src/shop.ts:34]-> 退款",
  ] as const;
  for (const [query, [owner, member, step]] of [
    ["Order.cancel을 찾아줘", ascii],
    ["Order.cancelの呼び出し元", ascii],
    ["调用Order.cancel的地方", ascii],
    ["订单.取消를 찾아줘", other],
    ["请看订单.取消的实现", other],
  ] as const) {
    const { hits } = runLookup(sale, { type: "lookup", query }).result;
    // 85 and 110 for the name, 30 for its two words, 2 for the one call.
    assert.deepEqual(
      hits.map(({ name, score }) => [name, score]),
      [
        [member, 227],
        [owner, 16],
      ],
      query,
    );
    const { mentions } = runEntrypoints(sale, {
      type: "entrypoints",
      query,
    }).result;
    assert.deepEqual(
      mentions.map(({ handle, node }) => [handle, node?.name]),
      [[member, member]],
      query,
    );
    assert.deepEqual(
      runTour(sale, { type: "tour", reinterpretations: [] }, query).result
        .primaryFlow[0]?.steps,
      [step],
      query,
    );
  }
  for (const [query, name] of [
    ["refund는 어디서 불려?", "refund"],
    ["退款를 보여줘", "退款"],
    ["调用取消 method", "订单.取消"],
  ] as const)
    assert.deepEqual(
      runLookup(sale, { type: "lookup", query }).result.hits.map(
        (hit) => hit.name,
      ),
      [name],
      query,
    );
  assert.deepEqual(
    runEntrypoints(sale, {
      type: "entrypoints",
      query: "주문이 끝났다.그리고 환불한다",
    }).result.mentions,
    [],
  );

  // 6.
  const nested = createSceneGraph({
    nodes: [
      "src/shop.ts#Shop.Order.cancel:method",
      "src/order.ts#주문.취소:method",
    ],
  });
  for (const [query, handle, name] of [
    ["Shop.Order.cancel을 찾아줘", "Shop.Order.cancel", "Shop.Order.cancel"],
    ["gone.away를 찾아줘", "gone.away", undefined],
    ["주문서.취소를 찾아줘", "주문서.취소", "주문.취소"],
  ] as const)
    assert.deepEqual(
      runEntrypoints(nested, {
        type: "entrypoints",
        query,
      }).result.mentions.map((mention) => [mention.handle, mention.node?.name]),
      [[handle, name]],
      query,
    );
}
