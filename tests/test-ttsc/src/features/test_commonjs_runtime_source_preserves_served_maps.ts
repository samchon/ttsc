import assert from "node:assert/strict";
import { SourceMap, createRequire } from "node:module";
import type { SourceMapPayload } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";

import { inlineServedSourceMap } from "../../../../packages/ttsc/src/launcher/internal/inlineServedSourceMap";
import { CommonJsRuntimeSource } from "../../../../packages/ttsc/src/launcher/internal/runtime/CommonJsRuntimeSource";

/**
 * Verifies compiler locations survive the actual inline-producer and CommonJS
 * runtime preparation chain.
 *
 * The runtime wrapper prepends text to emitted CommonJS, so the attached source
 * map must shift by exactly that insertion for ordinary, hashbang and indexed
 * maps, while malformed optional metadata must never reject valid JavaScript.
 *
 * 1. Inline served maps given as base64, charset base64 and percent-encoded data
 *    URIs, prepare them, and require the original sources content, a file URL
 *    source and the shifted mapped positions. Comments behind the map, and a
 *    map in a block comment, change nothing.
 * 2. Repeat with a hashbang line and with an indexed section map.
 * 3. Feed malformed and unsupported map payloads and require the program to still
 *    execute and return its value.
 * 4. Prepare texts whose own map is no inline one, has no mappings or has a broken
 *    section, and expect a map of the text itself. A text that does not parse
 *    stays as it is.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual inlineServedSourceMap and CommonJsRuntimeSource.prepare chain, decodes its emitted maps and executes valid code carrying malformed optional metadata.
 * @evidence contracts/testing.md#independent-expectations Literal original line two and adjacent columns zero and one, authored sourcesContent and independent source-file URLs establish location expectations rather than reading expected positions from a second implementation call.
 * @evidence contracts/testing.md#distinguishing-cases Base64, charset and percent-encoded maps, hashbang lines, indexed section offsets on and before the insertion line nine malformed, foreign or unavailable map shapes behind the producer and seven before it, and a text without a parse distinguish accurate metadata adaptation from rejecting valid JavaScript.
 * @evidence contracts/testing.md#execution-ownership Executes source-map production and adaptation with Node SourceMap and VM in one source-unit process; compiler emission, Node CLI bootstrap and product hosts are not invoked.
 */
export function test_commonjs_runtime_source_preserves_served_maps(): void {
  const filename = path.resolve("served-original.ts");
  const emitted = path.resolve("served-original.js");
  const original = {
    version: 3,
    names: [],
    sources: ["original.ts"],
    sourcesContent: ["\n\nmodule.exports = 42;"],
    mappings: "AAEA,CAAC;AACA",
  };
  const marker = "//# sourceMappingURL=data:application/json;base64,";
  const payload = (source: string): SourceMapPayload & Record<string, any> =>
    JSON.parse(
      Buffer.from(
        source.slice(source.lastIndexOf(marker) + marker.length),
        "base64",
      ).toString("utf8"),
    );
  const encode = (map: unknown): string =>
    Buffer.from(JSON.stringify(map)).toString("base64");
  const check = (uri: string, hashbang = ""): void => {
    const source = hashbang + "module.exports=42;\n//# sourceMappingURL=" + uri;
    const prepared = CommonJsRuntimeSource.prepare(
      inlineServedSourceMap(source, emitted, filename),
      filename,
    );
    const decoded = payload(prepared);
    assert.deepEqual(decoded.sourcesContent, original.sourcesContent);
    assert.deepEqual(decoded.sources, [pathToFileURL(filename).href]);
    const insertionLine = hashbang === "" ? 0 : 1;
    const column = prepared
      .split("\n")
      [insertionLine]!.indexOf("module.exports=42;");
    const mapped = new SourceMap(decoded).findEntry(insertionLine, column);
    assert.ok("originalLine" in mapped);
    assert.equal(mapped.originalLine, 2);
    assert.equal(mapped.originalColumn, 0);
    const adjacent = new SourceMap(decoded).findEntry(
      insertionLine,
      column + 1,
    );
    assert.ok("originalColumn" in adjacent);
    assert.equal(adjacent.originalColumn, 1);
  };
  for (const uri of [
    "data:application/json;base64," + encode(original),
    "data:application/json;charset=utf-8;base64," + encode(original),
    "data:application/json;charset=utf-8," +
      encodeURIComponent(JSON.stringify(original)),
    "data:application/json;base64," + encode(original) + "\n/* footer */\n",
  ])
    check(uri);
  // Node's own lanes prepare a text that no rewrite touched.
  const authored = `data:application/json;base64,${encode(original)}`;
  for (const directive of [
    `//# sourceMappingURL=${authored}\n/* footer */\n// end`,
    `/*# sourceMappingURL=${authored} */`,
    `/*# sourceMappingURL=${authored} */\n/* footer */`,
    `//# sourceMappingURL=data:application/json,${encodeURIComponent(JSON.stringify(original))}`,
  ]) {
    const prepared = CommonJsRuntimeSource.prepare(
      `module.exports=42;\n${directive}`,
      filename,
    );
    assert.equal(prepared.split("sourceMappingURL=").length, 2, directive);
    assert.deepEqual(payload(prepared).sources, original.sources, directive);
  }

  for (const uri of [
    "served-original.js.map",
    ...[
      { version: 3 },
      ...[
        null,
        { map: original },
        { offset: null, map: original },
        { offset: { line: -1, column: 0 }, map: original },
        { offset: { line: 0, column: 0.5 }, map: original },
        { offset: { line: 0, column: 0 }, map: { version: 3 } },
      ].map((section) => ({ version: 3, sections: [section] })),
    ].map((map) => `data:application/json;base64,${encode(map)}`),
  ]) {
    const text = `module.exports=42;\n//# sourceMappingURL=${uri}`;
    const { sources, sourcesContent } = payload(
      CommonJsRuntimeSource.prepare(text, filename),
    );
    assert.deepEqual(sources, [pathToFileURL(filename).href], uri);
    assert.deepEqual(sourcesContent, [text], uri);
  }
  const broken = '"unterminated;\n';
  assert.equal(CommonJsRuntimeSource.prepare(broken, filename), broken);

  // The insertion behind a hashbang shifts the second line, also of a section
  // that starts before it.
  const hashbangMap = { ...original, mappings: ";AAEA,CAAC;AACA" };
  for (const map of [
    hashbangMap,
    {
      version: 3,
      sections: [{ offset: { line: 0, column: 0 }, map: hashbangMap }],
    },
  ]) {
    const hashbangPrepared = CommonJsRuntimeSource.prepare(
      inlineServedSourceMap(
        "#!/usr/bin/env node\nmodule.exports=42;\n//# sourceMappingURL=data:application/json;charset=utf-8;base64," +
          encode(map),
        emitted,
        filename,
      ),
      filename,
    );
    const hashbangEntry = new SourceMap(payload(hashbangPrepared)).findEntry(
      1,
      hashbangPrepared.split("\n")[1]!.indexOf("module.exports"),
    );
    assert.ok("originalLine" in hashbangEntry);
    assert.equal(hashbangEntry.originalLine, 2);
    assert.equal(hashbangEntry.originalColumn, 0);
  }

  const indexed = {
    version: 3,
    sections: [
      { offset: { line: 0, column: 0 }, map: original },
      {
        offset: { line: 1, column: 0 },
        map: { ...original, mappings: "AAGA" },
      },
    ],
  };
  const indexedPrepared = CommonJsRuntimeSource.prepare(
    inlineServedSourceMap(
      "module.exports=42;\n\n//# sourceMappingURL=data:application/json;base64," +
        encode(indexed),
      emitted,
      undefined,
    ),
    filename,
  );
  const indexedPayload = payload(indexedPrepared);
  assert.equal("sources" in indexedPayload, false);
  assert.equal(
    indexedPayload.sections[0].offset.column,
    indexedPrepared.indexOf("module.exports=42;"),
  );
  assert.equal(indexedPayload.sections[1].offset.column, 0);
  assert.equal(
    indexedPayload.sections[0].map.sources[0],
    pathToFileURL(path.resolve("original.ts")).href,
  );
  assert.deepEqual(
    indexedPayload.sections[0].map.sourcesContent,
    original.sourcesContent,
  );
  const indexedEntry = new SourceMap(indexedPayload).findEntry(
    0,
    indexedPrepared.indexOf("module.exports=42;"),
  );
  assert.ok("originalLine" in indexedEntry);
  assert.equal(indexedEntry.originalLine, 2);

  const native = createRequire(import.meta.url);
  // A map that cannot be shifted gives way to one of the served text itself.
  const own = [pathToFileURL(filename).href];
  for (const [map, sources] of [
    ["!!!", own],
    [encode(null), own],
    [encode([]), own],
    [encode({ version: 3, sections: [] }), undefined],
    [encode({ version: 3, mappings: "!" }), own],
    [encode({ version: 3, mappings: "g!" }), own],
    [encode({ version: 3, mappings: "DAAA" }), own],
    [encode({ version: 2, mappings: "AAAA" }), own],
    [
      encode({
        version: 3,
        sections: [{ offset: { line: 0, column: 0 }, url: "missing.map" }],
      }),
      own,
    ],
  ] as const) {
    const source =
      "module.exports=42;\n//# sourceMappingURL=data:application/json;base64," +
      map;
    const prepared = CommonJsRuntimeSource.prepare(
      inlineServedSourceMap(source, emitted, filename),
      filename,
    );
    assert.deepEqual(payload(prepared).sources, sources);
    const body = vm.runInThisContext(
      `(function(exports,require,module,__filename,__dirname){${prepared}\n})`,
      { filename },
    );
    const module = { exports: {} };
    body(module.exports, native, module, filename, path.dirname(filename));
    assert.equal(
      module.exports,
      42,
      "optional malformed or indexed metadata must not reject valid JavaScript",
    );
  }
}
