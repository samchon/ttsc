import assert from "node:assert/strict";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { inlineServedSourceMap } from "../../../../../packages/ttsc/src/launcher/internal/inlineServedSourceMap";
import { CommonJsRuntimeSource } from "../../../../../packages/ttsc/src/launcher/internal/runtime/CommonJsRuntimeSource";
import { DescriptorEmitIndependence } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DescriptorEmitIndependence";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a source map comment ends at every JavaScript line terminator.
 *
 * 1. Put an assignment after a map comment and change its value.
 * 2. Keep that line in served code and distinguish both descriptor emits.
 * 3. Preserve the line break after an inline map and honor a later external map.
 *
 * @evidence contracts/testing.md#behavioral-verification Both serve modes, CommonJS preparation, descriptor comparison and bundle inspection read the authored scripts.
 * @evidence contracts/testing.md#independent-expectations The assignment follows the comment. Only the last directive needs a file outside the bundle.
 * @evidence contracts/testing.md#distinguishing-cases LF, CR and CRLF control the two Unicode separators. A terminal comment contrasts with one followed by code or another directive.
 * @evidence contracts/testing.md#execution-ownership This unit owns a temporary directory and supplies the map reader and isolated emits. No compiler or runtime starts.
 */
export function test_source_map_line_terminators(): void {
  const root = TestProject.tmpdir("ttsx-terminators-");
  const file = path.join(root, "main.js");
  const missing = "//# sourceMappingURL=missing.map";
  const inline = `//@ sourceMappingURL=data:application/json;base64,${Buffer.from(
    '{"version":3,"mappings":"AAAA"}',
  ).toString("base64")}`;
  const ledger = new TestFailureLedger();
  const endings = ["\n", "\r", "\r\n", "\u2028", "\u2029"];
  for (const [index, end] of endings.entries()) {
    const code = `${missing}${end}exports.value=1;`;
    for (const compiler of [false, true])
      ledger.row(`serve ${index} compiler=${compiler}`, () => {
        let reads = 0;
        const serve = (source: string) =>
          inlineServedSourceMap(
            source,
            file,
            undefined,
            () => {
              ++reads;
              return null;
            },
            compiler,
          );
        assert.equal(serve(code), code);
        assert.equal(reads, 0);
        assert.equal(serve(`${missing}${end}`), "");
        assert.equal(reads, 2);
      });
    ledger.row(`descriptor ${index}`, () => {
      assert.equal(
        DescriptorEmitIndependence.holds(
          new Map([[file, code]]),
          () => "tsconfig.json",
          () => new Map([[file, `${missing}${end}exports.value=2;`]]),
        ),
        false,
      );
    });
    ledger.row(`CommonJS ${index}`, () => {
      const result = CommonJsRuntimeSource.prepare(`${inline}${end}`, file);
      assert.ok(result.includes(`${end}\n//# sourceMappingURL=data:`));
      assert.ok(!result.includes(inline));
    });
    ledger.row(`bundle ${index}`, () => {
      const archive = path.join(root, String(index));
      const source = `${inline}${end}${missing}\n${end}`;
      const bytes = Buffer.from(source);
      RuntimeEmitBundle.archive(archive, [["main.js", bytes]], "");
      assert.equal(RuntimeEmitBundle.inspect(archive).bundleable, false);
    });
  }
  ledger.throwIfFailed("source map line terminators");
}
