import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { inlineServedSourceMap } from "../../../../../packages/ttsc/src/launcher/internal/inlineServedSourceMap";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the serve-time source-map inliner rewrites an external map into an
 * absolutized `data:` URI and is idempotent (issue #353).
 *
 * The inliner is the choke point every served emit passes through, so its own
 * contract is pinned directly here rather than only through spawned runs: it
 * reads the sibling `.map`, replaces `sources` with the real absolute `file://`
 * URL, drops `sourceRoot`, and re-encodes — and re-running it on
 * already-inlined text (as the shared cross-process dependency cache can) must
 * reproduce the same bytes. An emit with a CRLF body line ending must rewrite
 * the same way.
 *
 * 1. Write a `lib.js` + sibling `lib.js.map` (relative `sources`, a `sourceRoot`)
 *    and inline it; assert the trailer is a single `data:` URI whose decoded
 *    map lists the real absolute source and carries no `sourceRoot`.
 * 2. Feed the output back through a fresh emit key; assert the bytes are equal.
 * 3. Inline an emit with a CRLF body line ending; assert it too becomes a data:
 *    trailer.
 * 4. Anchor maps in the compiler's own form and in others, parsed and not, and
 *    compare them in both orders at the same emitted path.
 *
 * @evidence contracts/testing.md#behavioral-verification inlineServedSourceMap inlines external metadata, removes sourceRoot, retains the map fields and emitted code, produces identical bytes when its own output is fed back in, and rewrites an emit with a CRLF body line ending once.
 * @evidence contracts/testing.md#independent-expectations The decoded version/file/names/mappings literals and independently constructed source URL constrain correctness before byte-equal idempotence is tested.
 * @evidence contracts/testing.md#distinguishing-cases Initial external rewrite, a fresh emitted-path repeated pass and a CRLF emit distinguish first transformation, reuse equivalence and line-ending preservation.
 * @evidence contracts/testing.md#execution-ownership Unit test discovered once under src/features/ttsx-runtime; it calls inlineServedSourceMap with map files written to a TestProject.tmpdir, and does not run Node with source maps or inspect stack frames.
 */
export const test_ttsx_inline_source_map_rewrites_external_maps_and_is_idempotent =
  () => {
    const dir = TestProject.tmpdir("ttsx-inline-map-");
    const sourceFile = path.join(dir, "src", "lib.ts");
    fs.mkdirSync(path.dirname(sourceFile), { recursive: true });
    fs.writeFileSync(sourceFile, "export const x = 1;\n");

    const map = JSON.stringify({
      version: 3,
      file: "lib.js",
      sourceRoot: "",
      sources: ["../src/lib.ts"],
      names: [],
      mappings: "AAAA",
    });
    const emittedFile = path.join(dir, "lib.js");
    fs.writeFileSync(`${emittedFile}.map`, map);

    const served = "exports.x = 1;\n//# sourceMappingURL=lib.js.map";
    const out = inlineServedSourceMap(served, emittedFile, sourceFile);

    assert.equal(
      trailerCount(out),
      1,
      "the rewrite must leave exactly one sourceMappingURL trailer",
    );
    const decoded = decodeInlineMap(out);
    assert.equal(decoded.version, 3);
    assert.equal(decoded.file, "lib.js");
    assert.deepEqual(decoded.names, []);
    assert.equal(decoded.mappings, "AAAA");
    assert.deepEqual(
      decoded.sources,
      [pathToFileURL(sourceFile).href],
      "sources must become the real absolute file URL",
    );
    assert.ok(
      !("sourceRoot" in decoded),
      "sourceRoot must be dropped once sources are absolute",
    );
    assert.ok(
      out.startsWith("exports.x = 1;\n//# sourceMappingURL=data:"),
      "the emitted body must be preserved before the inlined trailer",
    );

    // Idempotent: a second pass over already-inlined text (fresh cache key)
    // reproduces the same bytes.
    const again = inlineServedSourceMap(
      out,
      path.join(dir, "lib-again.js"),
      sourceFile,
    );
    assert.equal(
      again,
      out,
      "re-inlining already-inlined text must be a no-op",
    );

    // CRLF emit: the trailer still matches and rewrites.
    const crlfEmitted = path.join(dir, "crlf.js");
    fs.writeFileSync(`${crlfEmitted}.map`, map);
    const crlfServed = "exports.x = 1;\r\n//# sourceMappingURL=crlf.js.map";
    const crlfOut = inlineServedSourceMap(crlfServed, crlfEmitted, sourceFile);
    assert.equal(
      trailerCount(crlfOut),
      1,
      "an emit with a CRLF body line ending must rewrite to one data: trailer",
    );
    assert.ok(
      crlfOut.startsWith("exports.x = 1;\r\n//# sourceMappingURL=data:"),
      "the CRLF body and line ending must be preserved",
    );

    // A runtime emit's map changes at its head alone (samchon/ttsc#2520). A
    // parsed map would lose the spaces this one has after its head.
    let file = 0;
    const anchored = (
      json: string,
      compilerEmitted: boolean,
      emitted = path.join(dir, `emit-${file++}.js`),
    ): string => {
      fs.writeFileSync(`${emitted}.map`, json);
      const text = inlineServedSourceMap(
        `exports.x = 1;\n//# sourceMappingURL=${path.basename(emitted)}.map`,
        emitted,
        sourceFile,
        undefined,
        compilerEmitted,
      );
      return Buffer.from(
        text.slice(text.lastIndexOf(",") + 1),
        "base64",
      ).toString("utf8");
    };
    const url = JSON.stringify(pathToFileURL(sourceFile).href);
    const tail = '"names":[ "a" ],"mappings":"AAAA"}';
    for (const [head, expected] of [
      [
        '"version":3,"file":"lib.js","sourceRoot":"","sources":["../src/lib.ts"],',
        tail,
      ],
      ['"version":3,"file":"l\\"b.js","sources":["../src/l\\"b.ts"],', tail],
      // Any other form is parsed as a whole.
      ['"version":3,"sourceRoot":"","sources":["../src/lib.ts"],', undefined],
      ['"version":3,"file":"lib.js","sources":[ "../src/lib.ts"],', undefined],
      ['"file":"lib.js","version":3,"sources":["../src/lib.ts"],', undefined],
    ] as const) {
      const json = `{${head}${tail}`;
      const parsed = anchored(json, false);
      const served = anchored(json, true);
      assert.deepEqual(JSON.parse(served), JSON.parse(parsed), head);
      assert.equal(served.includes(`"sources":[${url}],`), true, head);
      assert.equal(served.includes("sourceRoot"), false, head);
      assert.equal(served.endsWith(tail), expected !== undefined, head);
    }
    // Two sources keep their own places.
    const spaced = `{"version":3,"file":"lib.js","sources":["lib.ts"],${tail}`;
    for (const first of [false, true]) {
      const target = path.join(dir, `mode-${first}.js`);
      assert.deepEqual(
        [first, !first, first].map((mode) =>
          anchored(spaced, mode, target).endsWith(tail),
        ),
        [first, !first, first],
        "source map rewrite reused another emission mode",
      );
    }

    const pair = JSON.stringify({
      version: 3,
      file: "lib.js",
      sourceRoot: "",
      sources: ["src/lib.ts", "src/other.ts"],
      names: [],
      mappings: "AAAA",
    });
    assert.deepEqual(
      (JSON.parse(anchored(pair, true)) as { sources: string[] }).sources,
      ["src/lib.ts", "src/other.ts"].map(
        (name) => pathToFileURL(path.join(dir, name)).href,
      ),
    );
    // What the compiler writes ends in the same bytes either way.
    assert.equal(anchored(map, true), anchored(map, false));
  };

function trailerCount(text: string): number {
  return (text.match(/sourceMappingURL=data:/g) ?? []).length;
}

function decodeInlineMap(text: string): Record<string, unknown> {
  const match = text.match(
    /sourceMappingURL=data:application\/json;[^,]*,(.+)$/,
  );
  assert.ok(match, "output must carry a base64 data URI");
  return JSON.parse(Buffer.from(match[1]!, "base64").toString("utf8"));
}
