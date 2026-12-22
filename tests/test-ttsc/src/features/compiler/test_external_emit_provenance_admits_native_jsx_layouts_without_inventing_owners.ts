import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runExternalEmitProvenance } from "../../../../../packages/ttsc/src/compiler/internal/build/runExternalEmitProvenance";
import { TestProject } from "../../../../utils/src/TestProject";
import { externalEmitProvenanceProfiles } from "../../../../utils/src/externalEmitProvenanceProfiles";

/**
 * Verifies external provenance admission against literal native JSX layouts.
 *
 * The authored adapter and its private declarations execute with explicit
 * supplied showConfig operations and a fixture-owned writer. Those operations
 * are protocol inputs, not a native compiler or canonicalization oracle. The
 * fixture deliberately returns status 7, so association cannot be mistaken for
 * build success. A whole build with an observed host belongs to
 * test_native_emit_proof_counts_only_as_the_host_wrote_it.
 *
 * 1. Exercise five canonical shown JSX strings for TSX and JSX sources.
 * 2. Keep malformed shown numeric/string values, missing inputs and ambiguous
 *    writers unknown.
 * 3. Preserve source observations, response frames, original arguments and
 *    supplied failure status, and send showConfig with the original arguments
 *    to the selected binary, again after emission for a probed layout.
 *
 * @evidence contracts/testing.md#behavioral-verification Executes the exact authored provenance adapter and all private declarations, with real source/config/response/executable-identity files and real fixture writes; supplied read-only probe responses isolate admission and attribution without running a compiler.
 * @evidence contracts/testing.md#independent-expectations Literal canonical native JSX names use preserve=.jsx and all four other modes=.js. Literal invalid shown values have no supported producer contract; two distinct selected physical contributors remain ambiguous, and a missing selected source cannot establish ownership. Status 7 and literal diagnostics are preserved independently of association.
 * @evidence contracts/testing.md#distinguishing-cases All five canonical strings cover both TSX and JSX; react-native also covers TS/MTS/CTS/JS/MJS/CJS, with its own ambiguous and missing controls; numeric 1 through 5, 0, 6, empty, uppercase, unknown, null, one-element enum-name arrays, objects and boolean shown values remain unsupported. Undefined JSX with TS, supplied last overrides/case-normalized values, a real response frame, conflicting physical owners and missing source distinguish native layout admission from fabricated ownership. The recorded probe calls require the original-argument showConfig query before emission and, for a probed layout that no profile pins, again after it; they exclude a substituted binary, rewritten arguments or a source-list run.
 * @evidence contracts/testing.md#execution-ownership The source unit calls the production adapter and supplies only its process operations, using the same 41 authored rows as the legacy recorder. TestProject owns the real fixture files and cleanup. Each case is collected before AggregateError reports failures.
 */
export function test_external_emit_provenance_admits_native_jsx_layouts_without_inventing_owners(): void {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-provenance-jsx-layout-"),
  );
  fs.mkdirSync(path.join(root, "src"));
  fs.mkdirSync(path.join(root, "dist"));
  const binary = path.join(root, "supplied-probe.mjs"),
    config = path.join(root, "tsconfig.json");
  fs.writeFileSync(binary, "// fixture operation identity; never executed\n");
  fs.writeFileSync(config, "{}");
  const cases = externalEmitProvenanceProfiles;
  assert.equal(cases.length, 41);
  const failures: Error[] = [];
  for (const [index, item] of cases.entries()) {
    try {
      const base = "case" + index,
        source = path.join(root, "src", base + item.extension),
        other = path.join(root, "src", base + ".jsx"),
        output = path.join(root, "dist", base + item.suffix);
      if (!item.missing) fs.writeFileSync(source, "export const value = 1;\n");
      if (item.ambiguous) fs.writeFileSync(other, "export const other = 2;\n");
      const files = item.ambiguous ? [source, other] : [source];
      const shown = {
        compilerOptions: {
          rootDir: "src",
          outDir: "dist",
          ...(item.jsx === undefined ? {} : { jsx: item.jsx }),
        },
      };
      const args = ["-p", config, ...(item.flags ?? [])];
      if (item.response) {
        const response = path.join(root, "flags.rsp");
        fs.writeFileSync(response, "--jsx react-native\n");
        args.push("@" + response);
      }
      const original = [...args];
      const probes: string[][] = [];
      const suppliedProbe = (
        probeBinary: string,
        probeArgs: readonly string[],
      ) => {
        probes.push([probeBinary, ...probeArgs]);
        return {
          status: 0,
          signal: null,
          stdout: JSON.stringify(shown),
          stderr: "",
        };
      };
      let writerArgs: readonly string[] | undefined;
      let writes = 0;
      const result = runExternalEmitProvenance({
        runProbe: suppliedProbe,
        args,
        binary,
        cwd: root,
        env: {},
        run: (actual) => {
          writerArgs = [...actual];
          writes++;
          fs.writeFileSync(output, "// actual fixture writer bytes\n");
          return {
            completedNormally: true,
            result: {
              status: 7,
              diagnostics: [],
              stdout: files.join("\n") + "\nTSFILE: " + output + "\n",
              stderr: "fixture diagnostic preserved",
            },
          };
        },
      });
      assert.equal(writes, 1);
      assert.deepEqual(args, original);
      // An unsupported shown layout refuses before emission, while a missing
      // source fails ownership after a successful layout probe. No profile
      // pins both outDir and rootDir, so a probed layout is read again after.
      const probed = item.admitted !== false || item.missing === true;
      const showConfig = [binary, ...original, "--showConfig"];
      assert.deepEqual(
        probes,
        probed ? [showConfig, showConfig] : [showConfig],
      );
      assert.deepEqual(writerArgs!.slice(0, original.length), original);
      assert.equal(writerArgs!.includes("--listEmittedFiles"), probed);
      assert.equal(result.status, 7);
      assert.equal(result.stderr, "fixture diagnostic preserved");
      assert.deepEqual(
        result.emittedSources?.[output],
        item.admitted !== false && !item.ambiguous
          ? [fs.realpathSync.native(source)]
          : [],
      );
      if (item.admitted === false || item.ambiguous)
        assert.ok(result.emittedSourceProofFailures?.[output]);
      else assert.equal(result.emittedSourceProofFailures, undefined);
    } catch (error) {
      failures.push(new Error(item.name, { cause: error }));
    }
  }
  if (failures.length)
    throw new AggregateError(
      failures,
      "external JSX provenance admission and ownership",
    );
}
