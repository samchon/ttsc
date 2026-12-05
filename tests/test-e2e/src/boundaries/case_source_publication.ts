import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { E2eProcessTrace } from "../../../utils/src/E2eProcessTrace";
import { isOrdinarilyClosedReadonlyLauncher } from "../../../utils/src/isOrdinarilyClosedReadonlyLauncher";
import { SourcePublication } from "../internal/ttsc/SourcePublication";

/**
 * Verifies a native source publication survives cache transitions and supplies
 * the actual compiler handoff for unowned TypeScript sources.
 *
 * 1. Build and re-adopt one Go source graph under the observed toolchain.
 * 2. Change module and toolchain inputs and check the actual executions.
 * 3. Borrow the retained executable from an installed runtime process.
 *
 * @evidence contracts/testing.md#behavioral-verification The source builder executes Go for actual copies, authored replacements, workspace overlays and toolchain epochs. The installed ttsx preload borrows its retained executable, observes the raced TypeScript bytes, keeps the marked old artifact after a same-file rewrite that moves only ctime, and lowers anew once the executable's mtime moves.
 * @evidence contracts/testing.md#independent-expectations Fixture source labels, authored file and assembly paths, Go argv and exit status, toolchain metadata and literal runtime receipt values establish separate expectations. The preload requires the original source value after the raced value, and marks the old artifact before rewriting its compiler.
 * @evidence contracts/testing.md#distinguishing-cases The Go owner covers cold, warm, repair, authored path changes, copied module roles, toolchain movement, terminal source and Go errors and failed lease release. The borrower distinguishes changed bytes during lowering, restored source, a ctime-only same-byte compiler rewrite and a moved compiler mtime.
 * @evidence contracts/testing.md#execution-ownership The compatibility runner awaits source.publication using its prepared SDK and selected TypeScript compiler. The legacy runtime batch calls the same producer and loads the same preload. Direct source and cache units own portable selection and digest behavior.
 * @evidence contracts/e2e.md#necessary-boundary Real Go assembly, workspace metadata reads, native lease completion and a disjoint Node process consuming the produced executable each require the actual filesystem and process connection.
 * @evidence contracts/e2e.md#shared-execution One materialized Go graph supplies the artifact, and the case borrows the installed SDK. Its unique dependency keeps the cold Go action distinct while the lane shares unrelated Go objects. One Node lifetime verifies both runtime transitions.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The case owns a fresh subtree under the installed SDK. The producer uses private source and plugin cache roots, restoring intentional edits before lending the binary. The borrower uses a private runtime cache and compiler copy. Uncertain process retirement retains the SDK root for its owner; ordinary completion leaves no dependent process.
 * @evidence contracts/e2e.md#preserved-coverage Both runners keep the actual source publication, probe paths, native build counts, error and repair cases and the two borrower receipts. Windows invokes the two-SDK generated-workspace case using its hosted alternate version.
 */
export function case_source_publication(input: {
  project: string;
  installedTtsx: string;
  compiler: string;
  retain: (reason: string) => void;
}): void {
  const windows = process.platform === "win32";
  const secondGo = process.env.TTSC_CI_SECOND_GO_VERSION;
  if (windows && process.env.GITHUB_ACTIONS === "true")
    assert.match(
      secondGo ?? "",
      /^go\d+\.\d+(?:\.\d+)?$/,
      "Windows must supply its prepared alternate Go SDK",
    );
  const root = fs.realpathSync.native(
    TestProject.tmpdir("source-publication-", input.project),
  );
  const { binary } = SourcePublication.verify(root, {
    goCache: process.env.TTSC_GO_CACHE_DIR,
    sdkDelegation: windows ? { expectedAlternate: secondGo } : undefined,
  });
  const fixture = fileURLToPath(
    new URL("../../fixtures/shared/tools/", import.meta.url),
  );
  const preload = "tools/native-source-publication.cjs";
  const entry = "src/main.cts";
  TestProject.writeFiles(root, {
    "package.json": JSON.stringify({
      name: "source-publication-runtime",
      private: true,
    }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        types: [],
      },
      include: ["src"],
    }),
    [entry]: 'console.log("SOURCE_PUBLICATION_OK");\n',
    [preload]: fs.readFileSync(
      path.join(fixture, "native-source-publication.cjs"),
      "utf8",
    ),
  });
  TestProject.copyDirectory(
    path.join(fixture, "native-source-race"),
    path.join(root, "node_modules", "batch-native-source-race"),
  );
  const result = E2eProcessTrace.spawnSync(
    process.execPath,
    [input.installedTtsx, "--no-plugins", "-r", "./" + preload, entry],
    {
      cwd: root,
      env: {
        ...process.env,
        TTSC_BINARY: undefined,
        TTSC_TSGO_BINARY: undefined,
        TTSC_CACHE_DIR: path.join(root, "runtime-cache"),
        TTSC_E2E_INSTALLED_TTSX: input.installedTtsx,
        TTSC_E2E_ORPHAN_COMPILER: input.compiler,
        TTSC_E2E_SOURCE_PUBLICATION: binary,
        TTSC_E2E_PROCESS_TRACE_RUNTIME: E2eProcessTrace.runtimePath,
      },
      encoding: "utf8",
      windowsHide: true,
    },
  );
  if (!isOrdinarilyClosedReadonlyLauncher(result)) {
    const reason =
      "The source-publication runtime borrower did not close normally";
    TestProject.retainTemporaryDirectory(root, reason);
    input.retain(reason);
    throw new Error(reason, { cause: result.error ?? result.signal });
  }
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^SOURCE_PUBLICATION_OK$/m);
  const receipt = (name: string): unknown =>
    JSON.parse(
      fs.readFileSync(
        path.join(root, "tools", "source-publication", name),
        "utf8",
      ),
    );
  assert.deepEqual(receipt("runtime-borrower.json"), {
    first: "two",
    second: "one",
    nativeMutation: true,
  });
  assert.deepEqual(receipt("runtime-identity.json"), {
    first: "lowered",
    warm: "lowered",
    warmMarker: true,
    rewritten: "lowered",
    rewrittenMarker: true,
    retimed: "lowered",
    retimedMarker: false,
  });
}
