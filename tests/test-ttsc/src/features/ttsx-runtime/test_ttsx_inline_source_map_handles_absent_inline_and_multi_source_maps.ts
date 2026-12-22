import assert from "node:assert/strict";
import fs from "node:fs";
import { Session } from "node:inspector/promises";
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
 * 1. Assert text without a trailer is returned unchanged.
 * 2. Assert a missing-sibling external trailer is stripped entirely.
 * 3. Assert an already-inline `data:` map is rewritten to one trailer with an
 *    absolute source, in either encoding and for whichever source it serves.
 * 4. Assert a two-source map uses the sibling fallback directory, then move the
 *    unchanged map to its referenced subdirectory and check both URLs.
 * 5. Replace that map under the same text with ones whose sources are URLs, then
 *    with an index map, and at last the text under the same map.
 * 6. Assert a template that ends like a trailer is returned unchanged.
 * 7. Put comments behind the trailer: it is rewritten all the same.
 * 8. Rewrite 129 files and count which of them are rewritten again.
 *
 * @evidence contracts/testing.md#behavioral-verification inlineServedSourceMap preserves plain code, removes a dangling external trailer, and absolutizes inline or multi-source maps without altering executable body or map payload.
 * @evidence contracts/testing.md#independent-expectations Base64-decoded JSON is compared to literal names/mappings and independently constructed file URLs; unchanged code and a single trailer constrain the rewrite.
 * @evidence contracts/testing.md#distinguishing-cases Absent, missing, already-inline and two-source external maps distinguish passthrough, dangling cleanup and both source-anchor branches. Moving the multi-source map without changing its bytes checks that reusing a rewrite still depends on its directory, and changing its bytes in place checks that it depends on them. A template with the trailer's text is told from a trailer. The file used last and the one used least recently tell the kept rewrites from the dropped one.
 * @evidence contracts/testing.md#execution-ownership The source unit invokes the authored inliner against private fixture map files; it does not emit a native program or start Node under the ttsx loader.
 */
export const test_ttsx_inline_source_map_handles_absent_inline_and_multi_source_maps =
  async (): Promise<void> => {
    const dir = TestProject.tmpdir("ttsx-inline-map-edges-");
    const sourceFile = path.join(dir, "src", "lib.ts");

    // 1. No trailer → unchanged.
    const plain = "exports.x = 1;\n";
    assert.equal(
      inlineServedSourceMap(plain, path.join(dir, "plain.js"), sourceFile),
      plain,
      "text without a sourceMappingURL trailer must be returned unchanged",
    );

    // 2. External trailer whose sibling map is missing → comment stripped.
    const dangling = "exports.x = 1;\n//# sourceMappingURL=missing.js.map";
    const stripped = inlineServedSourceMap(
      dangling,
      path.join(dir, "missing.js"),
      sourceFile,
    );
    assert.equal(
      stripped,
      "exports.x = 1;",
      "a dangling external trailer must be stripped so no data:null is cached",
    );

    // 3. Already-inline data URI → absolutized, single trailer.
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

    // 4. Multi-source map → each relative source absolutized against map dir.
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

    // 5. Same text, another map → a source that is a URL stays one.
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

    // 6. A template that ends like a comment is the program's own text.
    const literal =
      "exports.x = `\n//# sourceMappingURL=missing.js.map`; // end";
    assert.equal(
      inlineServedSourceMap(literal, path.join(dir, "literal.js"), sourceFile),
      literal,
      "a directive inside a template must not be stripped",
    );

    // 7. A bundler's footer behind the directive leaves it the directive.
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

    // 8. The last 128 rewrites are kept, by use.
    const session = new Session();
    session.connect();
    try {
      await session.post("Profiler.enable");
      await session.post("Profiler.startPreciseCoverage", {
        callCount: true,
        detailed: false,
      });
      const kept = Array.from({ length: 129 }, (_, index) =>
        path.join(dir, `kept${index}.js`),
      );
      for (const [name, files, expected] of [
        ["as many as are kept", kept.slice(0, 128), 128],
        ["the oldest, used again", [kept[0]!], 0],
        ["one more", [kept[128]!], 1],
        ["those still kept", [kept[0]!, kept[2]!], 0],
        ["the one that left", [kept[1]!], 1],
      ] as const) {
        await session.post("Profiler.takePreciseCoverage");
        for (const file of files)
          inlineServedSourceMap(alreadyInline, file, sourceFile);
        const { result } = await session.post("Profiler.takePreciseCoverage");
        assert.equal(
          result
            .filter(({ url }) => url.endsWith("/inlineServedSourceMap.ts"))
            .flatMap(({ functions }) => functions)
            .filter(({ functionName }) => functionName === "rewrite")
            .reduce((sum, { ranges }) => sum + ranges[0]!.count, 0),
          expected,
          name,
        );
      }
      await session.post("Profiler.stopPreciseCoverage");
    } finally {
      session.disconnect();
    }
  };

function decodeInlineMap(text: string): Record<string, unknown> {
  const match = text.match(
    /sourceMappingURL=data:application\/json;[^,]*,(.+)$/,
  );
  assert.ok(match, "output must carry a base64 data URI");
  return JSON.parse(Buffer.from(match[1]!, "base64").toString("utf8"));
}
