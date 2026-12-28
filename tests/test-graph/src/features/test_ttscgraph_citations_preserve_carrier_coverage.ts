import assert from "node:assert/strict";

import { TtscGraphApplication } from "../../../../packages/graph/src/TtscGraphApplication";
import {
  type ResolverGraphNode,
  createSyntheticGraph,
} from "../internal/resolverGraph";

/**
 * Verifies that citation lookup returns all carriers of a shared address.
 *
 * 1. Index authored declarations with same-file citations, prose and bare tags.
 * 2. Look up exact addresses, Unicode, URL, operation, prose and symbol names.
 * 3. Compare complete and explicitly limited results and request tag details.
 * 4. Look up a section that cites another address: it leads without its tag.
 *
 * @evidence contracts/testing.md#behavioral-verification The real application and graph memory select, rank, limit and project citation hits from independently authored declarations.
 * @evidence contracts/testing.md#independent-expectations Exact address text, five carrier names and their tags come from the authored fixture. The three-result bound must report truncation. The 52 broad carriers exceed the documented maximum of 50 by two.
 * @evidence contracts/testing.md#distinguishing-cases Same-file address carriers bypass the lexical file cap. Unicode, URL, operation, prose and unaddressed tags distinguish index membership. Details retains both authored tags on the node. Limits below, at and above the maximum, a complete citation beside an omitted name and a pure name query separate the truncation and its advice.
 * @evidence contracts/testing.md#execution-ownership The test-graph runner invokes this unit directly. Authored tags enter the real graph memory without a host, installation or native build. Native extraction remains a producer assertion.
 */
export async function test_ttscgraph_citations_preserve_carrier_coverage(): Promise<void> {
  const file = "src/citations.ts";
  const declaration = (
    name: string,
    docTags?: ResolverGraphNode["docTags"],
  ): ResolverGraphNode => ({
    id: `${file}#${name}:function`,
    kind: "function",
    name,
    file,
    external: false,
    ...(docTags !== undefined ? { docTags } : {}),
  });
  const evidence = (text: string) => ({ name: "evidence", text });
  const roster = "인용명세/수행명단#이행";
  const rosterMarkdown = "docs/roster.md#fulfillment";
  const unicode = "문서/가격#할인";
  const unicodeMarkdown = "문서/가격.md#할인";
  const operation = "POST:/orders/{orderId}/coupons";
  const url = "https://example.com/spec#part";
  const broad = "docs/broad.md#every-part";
  const carriers = Array.from({ length: 5 }, (_, index) => {
    const part = index + 1;
    return declaration(`rosterCarrier${part}`, [
      evidence(`${roster} Implements part ${part}.`),
      evidence(`${rosterMarkdown} Implements part ${part}.`),
    ]);
  });
  const application = new TtscGraphApplication(
    createSyntheticGraph([
      ...carriers,
      declaration("priced", [
        evidence("docs/pricing.md#sale Names the price contract."),
      ]),
      declaration("Add"),
      declaration("cached", [
        { name: "todo", text: "Add caching." },
        { name: "default", text: "4" },
      ]),
      declaration("bareTag", [{ name: "review" }]),
      declaration("nonAscii", [
        evidence(`${unicodeMarkdown} Markdown address.`),
        evidence(`${unicode} Address without ASCII terms.`),
      ]),
      declaration("referenced", [
        evidence(`${url} Names the external specification.`),
      ]),
      declaration("renderNotice", [
        evidence(`${operation} Owns the coupon handler.`),
      ]),
      declaration("salePolicy"),
      {
        id: "docs/index.md#sales",
        kind: "markdown_section",
        name: "Sales",
        file: "docs/index.md",
        external: false,
        docTags: [evidence("docs/pricing.md#other Read this first.")],
      },
      ...Array.from({ length: 52 }, (_, index) =>
        declaration(`broad${index}`, [evidence(`${broad} Implements a part.`)]),
      ),
    ]),
  );
  const ask = async (query: string, limit?: number) => {
    const { result, next } = await application.inspect_typescript_graph({
      question: `Which declaration describes ${query}?`,
      draft: { type: "lookup", reason: "Look up the authored address." },
      review: "Keep the lookup.",
      request: { type: "lookup", query, limit },
    });
    assert.equal(result.type, "lookup");
    if (result.type !== "lookup") assert.fail("expected a lookup");
    return { result, advice: next.reason };
  };
  const lookup = async (query: string, limit?: number) =>
    (await ask(query, limit)).result;
  for (const [address, name] of [
    ["docs/pricing.md#sale", "priced"],
    [unicode, "nonAscii"],
    [url, "referenced"],
    [operation, "renderNotice"],
  ] as const) {
    const result = await lookup(address);
    assert.equal(result.hits[0]?.name, name);
    assert.deepEqual(
      result.hits
        .filter(({ docTags }) => docTags !== undefined)
        .map(({ name }) => name),
      [name],
    );
  }
  const nameSearch = await lookup("Add");
  assert.equal(nameSearch.hits[0]?.name, "Add");
  for (const result of [nameSearch, await lookup("4"), await lookup("bareTag")])
    assert.deepEqual(
      result.hits.filter(({ docTags }) => docTags !== undefined),
      [],
    );
  const nonAscii = await lookup(unicode);
  assert.deepEqual(
    nonAscii.hits.map(({ name }) => name),
    ["nonAscii"],
  );
  assert.deepEqual(nonAscii.hits[0]?.docTags, [
    evidence(`${unicode} Address without ASCII terms.`),
  ]);
  const { result: details } = await application.inspect_typescript_graph({
    question: "Which tags does each declaration carry?",
    draft: { type: "details", reason: "Read both authored tags on the node." },
    review: "Keep the requested details.",
    request: { type: "details", handles: ["nonAscii", "bareTag"] },
  });
  assert.equal(details.type, "details");
  if (details.type !== "details") assert.fail("expected details");
  assert.deepEqual(
    details.nodes.find(({ name }) => name === "nonAscii")?.docTags,
    [
      evidence(`${unicodeMarkdown} Markdown address.`),
      evidence(`${unicode} Address without ASCII terms.`),
    ],
  );
  assert.deepEqual(
    details.nodes.find(({ name }) => name === "bareTag")?.docTags,
    [{ name: "review" }],
  );

  // The tag of a hit says why it is there, and this one cites something else.
  const [section] = (await lookup("docs/index.md#sales")).hits;
  assert.deepEqual([section?.name, section?.docTags], ["Sales", undefined]);

  const all = await lookup(roster);
  assert.deepEqual(
    all.hits.map(({ name }) => name).sort(),
    carriers.map(({ name }) => name),
  );
  assert.equal(all.truncated, undefined);
  for (const hit of all.hits)
    assert.deepEqual(hit.docTags, [
      evidence(`${roster} Implements part ${hit.name.slice(-1)}.`),
    ]);
  assert.equal((await lookup("rosterCarrier")).hits.length, 3);
  const capped = await lookup(rosterMarkdown, 3);
  assert.equal(capped.truncated, true);
  assert.equal(capped.hits.length, 3);
  assert.equal(new Set(capped.hits.map(({ name }) => name)).size, 3);
  for (const hit of capped.hits) {
    assert.ok(carriers.some(({ name }) => name === hit.name));
    assert.deepEqual(hit.docTags, [
      evidence(`${rosterMarkdown} Implements part ${hit.name.slice(-1)}.`),
    ]);
  }

  // The limit asks for carriers up to the documented 50, and the advice never
  // names a larger limit than the one that works.
  for (const [limit, count, advice] of [
    [undefined, 5, /5 of the 52 matches.*raise `limit`, up to 50/],
    [12, 12, /12 of the 52 matches.*raise `limit`, up to 50/],
    [50, 50, /50 of the 52 matches.*the most one lookup returns/],
    [60, 50, /50 of the 52 matches.*the most one lookup returns/],
  ] as const) {
    const answer = await ask(broad, limit);
    assert.deepEqual(
      answer.result.hits.map(({ name }) => name),
      Array.from({ length: count }, (_, index) => `broad${index}`),
    );
    assert.equal(answer.result.truncated, true);
    assert.match(answer.advice, advice);
  }

  // A name left out behind every carrier does not make the citation partial.
  const complete = await ask("docs/pricing.md#sale", 1);
  assert.deepEqual(
    complete.result.hits.map(({ name }) => name),
    ["priced"],
  );
  assert.equal(complete.result.truncated, undefined);
  assert.match(complete.advice, /Everything the graph holds/);

  // More names never return, whatever the limit, so the advice is a better name.
  const names = await ask("rosterCarrier", 50);
  assert.equal(names.result.hits.length, 3);
  assert.equal(names.result.truncated, true);
  assert.match(names.advice, /a more exact name/);
  assert.doesNotMatch(names.advice, /limit/);
}
