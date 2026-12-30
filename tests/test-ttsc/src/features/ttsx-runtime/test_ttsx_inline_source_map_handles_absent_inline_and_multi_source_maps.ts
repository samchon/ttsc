import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { inlineServedSourceMap } from "../../../../../packages/ttsc/src/launcher/internal/inlineServedSourceMap";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the source-map inliner's boundary behavior on the map shapes a
 * served emit can carry beyond the common single-source external case (issue
 * #353).
 *
 * Authored map fixtures directly distinguish four inliner branches without
 * depending on a compiler producer selecting those shapes: a served emit with
 * no comment must pass through untouched; an emit whose sibling map is missing
 * must have its dangling comment stripped (so Node caches no `data: null`
 * script); an already-inline map must be absolutized without being double-
 * wrapped; and a multi-source map must have each relative source absolutized
 * against the map's own directory.
 *
 * 1. Check plain text, missing maps, later arrivals and inline encodings. Serve
 *    text without an emit, and trailers that hold no map.
 * 2. Assert a two-source map uses the sibling fallback directory, then move the
 *    unchanged map to its referenced subdirectory and check both URLs. Replace
 *    that map under the same text with ones whose sources are URLs, then with
 *    an index map, and at last the text under the same map.
 * 3. Assert a template that ends like a trailer is returned unchanged. Put
 *    comments behind the trailer: it is rewritten all the same.
 *
 * @evidence contracts/testing.md#behavioral-verification inlineServedSourceMap preserves plain code, removes a dangling external trailer, and absolutizes inline or multi-source maps without altering executable body or map payload.
 * @evidence contracts/testing.md#independent-expectations Base64-decoded JSON is compared to literal names/mappings and independently constructed file URLs; unchanged code and a single trailer constrain the rewrite.
 * @evidence contracts/testing.md#distinguishing-cases Absent, missing, already-inline and two-source external maps distinguish passthrough, dangling cleanup and both source-anchor branches. Moving the multi-source map without changing its bytes checks that reusing a rewrite still depends on its directory, and changing its bytes in place checks that it depends on them. A template with the trailer's text is told from a trailer. How many rewrites are kept belongs to `test_ttsx_inline_source_map_keeps_its_latest_rewrites`.
 * @evidence contracts/testing.md#execution-ownership The source unit invokes the authored inliner against private fixture map files; it does not emit a native program or start Node under the ttsx loader.
 */
export const test_ttsx_inline_source_map_handles_absent_inline_and_multi_source_maps =
  (): void => {
    const dir = TestProject.tmpdir("ttsx-inline-map-edges-");
    const sourceFile = path.join(dir, "src", "lib.ts");

    // 1. No trailer → unchanged.
    const plain = "exports.x = 1;\n";
    assert.equal(
      inlineServedSourceMap(plain, path.join(dir, "plain.js"), sourceFile),
      plain,
      "text without a sourceMappingURL trailer must be returned unchanged",
    );

    // External trailer whose sibling map is missing → comment stripped.
    const dangling = "exports.x = 1;\n//# sourceMappingURL=missing.js.map";
    const emit = path.join(dir, "missing.js");
    const sibling = emit + ".map";
    for (const name of ["missing.js.map", "./missing.js.map", "other.map"]) {
      const source = dangling.replace("missing.js.map", name);
      const reads: string[] = [];
      let available = false;
      const serve = () =>
        inlineServedSourceMap(source, emit, sourceFile, (file) => {
          reads.push(file);
          return available && file === sibling ? '{"sources":["a.ts"]}' : null;
        });
      const expected =
        name === "other.map" ? [path.join(dir, name), sibling] : [sibling];
      assert.equal(serve(), "exports.x = 1;");
      assert.deepEqual(reads, expected, "one read per missing map path");
      reads.length = 0;
      available = true;
      assert.match(serve(), /sourceMappingURL=data:application\/json/);
      assert.deepEqual(reads, expected, "observe a newly available map");
    }

    // Already-inline data URI → absolutized, single trailer.
    const inlineMap = Buffer.from(
      JSON.stringify({
        version: 3,
        file: "a.js",
        sources: ["../src/lib.ts"],
        names: [],
        mappings: "AAAA",
      }),
      "utf8",
    ).toString("base64");
    const alreadyInline = `exports.x = 1;\n//# sourceMappingURL=data:application/json;base64,${inlineMap}`;
    const reinlined = inlineServedSourceMap(
      alreadyInline,
      path.join(dir, "inline.js"),
      sourceFile,
    );
    assert.equal(
      (reinlined.match(/sourceMappingURL=data:/g) ?? []).length,
      1,
      "an already-inline map must not be double-wrapped",
    );
    assert.deepEqual(
      decodeInlineMap(reinlined).sources,
      [pathToFileURL(sourceFile).href],
      "an already-inline single-source map must be absolutized",
    );

    const inlineDecoded = decodeInlineMap(reinlined);
    assert.equal(inlineDecoded.version, 3);
    assert.equal(inlineDecoded.file, "a.js");
    assert.deepEqual(inlineDecoded.names, []);
    assert.equal(inlineDecoded.mappings, "AAAA");
    assert.ok(
      reinlined.startsWith("exports.x = 1;\n//# sourceMappingURL=data:"),
    );

    // The same text served for another source names that source, and a map in
    // percent encoding reads as the same map.
    const otherFile = path.join(dir, "src", "other name.ts");
    assert.deepEqual(
      decodeInlineMap(
        inlineServedSourceMap(
          alreadyInline,
          path.join(dir, "inline.js"),
          otherFile,
        ),
      ).sources,
      [pathToFileURL(otherFile).href],
    );
    assert.equal(
      inlineServedSourceMap(
        `exports.x = 1;\n//# sourceMappingURL=data:application/json,${encodeURIComponent(
          Buffer.from(inlineMap, "base64").toString("utf8"),
        )}`,
        path.join(dir, "percent.js"),
        sourceFile,
      ),
      reinlined,
    );

    // Text of no emit, and a trailer that is no map, stay as they are.
    assert.equal(
      inlineServedSourceMap(alreadyInline, undefined, sourceFile),
      alreadyInline,
    );
    for (const url of [
      " ",
      "data:application/json",
      "data:text/plain,{}",
      "data:application/json,%",
      "data:application/json,[]",
      "data:application/json,{",
    ]) {
      const source = `exports.x = 1;\n//# sourceMappingURL=${url}`;
      assert.equal(
        inlineServedSourceMap(source, path.join(dir, "bad.js"), sourceFile),
        source,
        url,
      );
    }

    // 2. Multi-source map → each relative source absolutized against map dir.
    const multiEmitted = path.join(dir, "multi.js");
    const referencedMap = path.join(dir, "maps", "multi.js.map");
    const multiServed =
      "exports.x = 1;\n//# sourceMappingURL=maps/multi.js.map";
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      `${multiEmitted}.map`,
      JSON.stringify({
        version: 3,
        file: "multi.js",
        sourceRoot: "",
        sources: ["../src/a.ts", "../src/b.ts"],
        names: [],
        mappings: "AAAA",
      }),
    );
    const multiOut = inlineServedSourceMap(
      multiServed,
      multiEmitted,
      undefined,
    );
    const multiDecoded = decodeInlineMap(multiOut);
    assert.equal(multiDecoded.version, 3);
    assert.equal(multiDecoded.file, "multi.js");
    assert.deepEqual(multiDecoded.names, []);
    assert.equal(multiDecoded.mappings, "AAAA");
    assert.ok(
      multiOut.startsWith("exports.x = 1;\n//# sourceMappingURL=data:"),
    );
    assert.deepEqual(
      multiDecoded.sources,
      [
        pathToFileURL(path.resolve(dir, "../src/a.ts")).href,
        pathToFileURL(path.resolve(dir, "../src/b.ts")).href,
      ],
      "a map loaded through the sibling fallback uses the emit directory",
    );
    fs.mkdirSync(path.dirname(referencedMap));
    fs.renameSync(`${multiEmitted}.map`, referencedMap);
    const moved = inlineServedSourceMap(multiServed, multiEmitted, undefined);
    assert.deepEqual(
      decodeInlineMap(moved).sources,
      [
        pathToFileURL(path.join(dir, "src", "a.ts")).href,
        pathToFileURL(path.join(dir, "src", "b.ts")).href,
      ],
      "the referenced map's directory determines source URLs even with unchanged bytes",
    );

    // Same text, another map → a source that is a URL stays one.
    // A relative root lies beside the map.
    for (const [sourceRoot, sources, expected] of [
      [
        "../src",
        ["a.ts", "b.ts"],
        ["a.ts", "b.ts"].map(
          (name) => pathToFileURL(path.join(dir, "src", name)).href,
        ),
      ],
      [
        "https://host/lib",
        ["a.ts", "b.ts"],
        ["https://host/lib/a.ts", "https://host/lib/b.ts"],
      ],
      [
        undefined,
        ["webpack://app/a.ts", path.join(dir, "b.ts")],
        ["webpack://app/a.ts", pathToFileURL(path.join(dir, "b.ts")).href],
      ],
      // The format lets a producer leave a source unnamed.
      [undefined, [null, "https://host/b.ts"], ["null", "https://host/b.ts"]],
    ]) {
      fs.writeFileSync(
        referencedMap,
        JSON.stringify({ version: 3, sourceRoot, sources, mappings: "AAAA" }),
      );
      assert.deepEqual(
        decodeInlineMap(
          inlineServedSourceMap(multiServed, multiEmitted, undefined),
        ).sources,
        expected,
      );
    }

    // A bundler's index holds a map per part, whose source is not the file that
    // serves them all.
    const section = (source: string) => ({
      offset: { line: 0, column: 0 },
      map: { version: 3, sources: [source], names: [], mappings: "AAAA" },
    });
    fs.writeFileSync(
      referencedMap,
      JSON.stringify({ version: 3, sections: [section("../src/a.ts")] }),
    );
    const { sections } = decodeInlineMap(
      inlineServedSourceMap(multiServed, multiEmitted, sourceFile),
    ) as { sections: { map: { sources: string[] } }[] };
    assert.deepEqual(
      sections.map(({ map }) => map.sources),
      [[pathToFileURL(path.join(dir, "src", "a.ts")).href]],
    );
    // An emit whose code changed below the same map is served as it is now.
    assert.equal(
      inlineServedSourceMap(
        multiServed.replace("x = 1", "x = 2"),
        multiEmitted,
        sourceFile,
      ).startsWith("exports.x = 2;\n//# sourceMappingURL=data:"),
      true,
    );

    // 3. A template that ends like a comment is the program's own text.
    const literal =
      "exports.x = `\n//# sourceMappingURL=missing.js.map`; // end";
    assert.equal(
      inlineServedSourceMap(literal, path.join(dir, "literal.js"), sourceFile),
      literal,
      "a directive inside a template must not be stripped",
    );

    // A bundler's footer behind the directive leaves it the directive.
    for (const footer of ["\n/* footer */\n", "\n// one\n/* two\n */ // three"])
      assert.equal(
        inlineServedSourceMap(
          alreadyInline + footer,
          path.join(dir, "footer.js"),
          sourceFile,
        ),
        reinlined,
        footer,
      );
  };

function decodeInlineMap(text: string): Record<string, unknown> {
  const match = text.match(
    /sourceMappingURL=data:application\/json;[^,]*,(.+)$/,
  );
  assert.ok(match, "output must carry a base64 data URI");
  return JSON.parse(Buffer.from(match[1]!, "base64").toString("utf8"));
}
