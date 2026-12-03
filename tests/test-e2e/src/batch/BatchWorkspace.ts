import {
  FileSystemIterator,
  TestProject,
  TestUnpluginRuntime,
} from "@ttsc/testing";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";

import factory, { TsPrinter } from "../../../../packages/factory/src/index";
import { CompilerArchives } from "../../../utils/src/CompilerArchives";
import { E2eProcessTrace } from "../../../utils/src/E2eProcessTrace";
import { prepareEvidenceDependencies } from "../../../utils/src/evidence/prepareEvidenceDependencies";
import { pnpmInvocation } from "../internal/pnpmInvocation";
import { SourcePublication } from "../internal/ttsc/SourcePublication";
import { prepareNativeWatchProject } from "./prepareNativeWatchProject";

/**
 * Owns the one corpus all nine real boundary sessions consume. The authored
 * host-platform override binds nested optional edges to the same packed
 * candidate as the root dependency. Default compiler/server/Go locators must
 * select that physical file and the independent pack producer bytes; locator
 * assertions do not certify subsequent CLI execution or override lanes. The
 * graph producer ships in `@ttsc/graph`'s own platform package, which this
 * consumer does not install; test_e2e_installation owns its packed identity.
 */
export namespace BatchWorkspace {
  export interface Workspace {
    /** Exact tmpdir allocation key; native root is a separate input authority. */
    allocatedRoot: string;
    root: string;
    graphNegativeRoot: string;
    /** Wrapper discovery is outside the shared root's eligible lint config. */
    lintWrapperRoot: string;
    /** Independent default-cache maintenance owner, without a prior consumer. */
    descriptorCollectionRoot: string;
    /** Editor source/config island; command copies exclude other actor assets. */
    lspEditorRoot: string;
    /** Checker/MCP source owner without another actor's emission producers. */
    graphRoot: string;
    cache: string;
    /** Relative CLI contrast stays local even with an external absolute cache. */
    runtimeCliCache: string;
    installedTtsx: string;
    programRunLog: string;
    contextReceipt: string;
    factoryContextProbe: string;
    factoryEsmContextProbe: string;
    configPathReceipt: string;
    pathsReceipt: string;
    casePolicyReceipt: string;
    projectAlias: string;
    installationOnly: boolean;
    /** Run-owned archives isolated from file entries mirrored by runtime hosts. */
    compilerArchives: CompilerArchives.Owner;
    sourcePublication?: { binary: string; root: string };
    expected: readonly { title: string; units: number[] }[];
  }
  let preparation: Promise<Workspace> | undefined;
  let reuseFailure: Error | undefined;

  /** Borrow the immutable prepared input graph; preparation happens once. */
  export function open(): Promise<Workspace> {
    if (reuseFailure !== undefined) return Promise.reject(reuseFailure);
    return (preparation ??= prepare());
  }

  /** Compare every delivered value with its pre-print UTF-16 input oracle. */
  export function assertResult(
    value: unknown,
    expected: Workspace["expected"],
    emitted = false,
  ): void {
    assert.ok(value !== null && typeof value === "object");
    const result = value as {
      authoredMarker: unknown;
      linkedValue: unknown;
      mapPositionProbe: unknown;
      answer: unknown;
      data: unknown;
      neighbor: unknown;
      values: unknown;
      nativePipeline: unknown;
      nativeNeighbor: unknown;
      nativeOrdered: unknown;
      nativeOrderedNeighbor: unknown;
      defaultOnlyCallRetained: unknown;
      nativeNumeric: unknown;
      numericNeighbor: unknown;
    };
    const failures: Error[] = [];
    const check = (name: string, run: () => void): void => {
      try {
        run();
      } catch (cause) {
        failures.push(new Error(name, { cause }));
      }
    };
    check("authored source marker", () =>
      assert.equal(result.authoredMarker, "authored-marker"),
    );
    check("resolved linked package binding", () =>
      assert.equal(result.linkedValue, "linked"),
    );
    check("retained source map coordinate control", () =>
      assert.equal(result.mapPositionProbe, "map-coordinate-control"),
    );
    check("retained contract value", () => assert.equal(result.answer, 42));
    check("resolved JSON alias", () => assert.equal(result.data, 42));
    check("unchanged JSON neighbor", () =>
      assert.equal(result.neighbor, "retained"),
    );
    check(
      emitted ? "native emitted string" : "API preserves parsed source text",
      () =>
        assert.equal(
          result.nativePipeline,
          emitted ? "A:PLUGIN:z" : "__TTSC_NATIVE_PIPELINE__",
        ),
    );
    check("unchanged native neighbor", () =>
      assert.equal(result.nativeNeighbor, "native-neighbor-retained"),
    );
    check(
      emitted
        ? "native emitted ordered entries"
        : "API does not impersonate EmitTransform",
      () =>
        assert.equal(
          result.nativeOrdered,
          emitted ? "A:PLUGIN:z" : "__TTSC_ORDERED__:plugin",
        ),
    );
    check("unchanged ordered neighbor", () =>
      assert.equal(result.nativeOrderedNeighbor, "ordered-neighbor-retained"),
    );
    check("native numeric emit versus original API initializer", () =>
      assert.equal(result.nativeNumeric, emitted ? 100 : 0),
    );
    check("unchanged numeric neighbor", () =>
      assert.equal(result.numericNeighbor, 0),
    );
    check("project strip configuration retains default-only call", () =>
      assert.equal(result.defaultOnlyCallRetained, true),
    );
    assertValues(result.values, expected);
    if (failures.length)
      throw new AggregateError(failures, "Shared boundary assertions failed");
  }

  /** Compare observed native values without inventing unrelated utility results. */
  export function assertValues(
    input: unknown,
    expected: Workspace["expected"],
  ): void {
    const failures: Error[] = [];
    const check = (name: string, run: () => void): void => {
      try {
        run();
      } catch (cause) {
        failures.push(new Error(name, { cause }));
      }
    };
    assert.ok(Array.isArray(input));
    const values = input;
    check("complete JSX population", () =>
      assert.equal(values.length, expected.length),
    );
    expected.forEach((row, index) =>
      check(row.title, () => {
        const actual = values[index];
        assert.equal(typeof actual, "string");
        assert.deepEqual(
          (actual as string).split("").map((unit) => unit.charCodeAt(0)),
          row.units,
        );
      }),
    );
    if (failures.length)
      throw new AggregateError(failures, "Shared boundary assertions failed");
  }

  /** Read native ApplyProgram admission receipts, never emitted-value evidence. */
  export function readContextReceipts(
    workspace: Pick<Workspace, "contextReceipt">,
  ): Record<string, unknown>[] {
    if (!fs.existsSync(workspace.contextReceipt)) return [];
    return fs
      .readFileSync(workspace.contextReceipt, "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }

  /** Read actual native option delivery without treating it as a content proof. */
  export function readConfigPathReceipts(
    workspace: Workspace,
  ): Record<string, unknown>[] {
    if (!fs.existsSync(workspace.configPathReceipt)) return [];
    return fs
      .readFileSync(workspace.configPathReceipt, "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }

  /**
   * Read actual parsed Program paths without deriving them from a config file.
   *
   * @evidence contracts/common.md#principled-implementation JSONL rows are read from the actual native fixture receipt; callers compare independent configured targets rather than deriving a native certificate from authored tsconfig bytes.
   * @evidence contracts/common.md#clear-and-simple-design One reader supplies the existing host's offset-based receipt window; it creates no producer, session or input profile.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No process interception, compiler DTO or inferred paths replace the supported Go Program Options observation. An absent receipt stays empty and cannot satisfy the caller's required native row.
   * @evidence contracts/common.md#meaningful-documentation The headline distinguishes actual parsed Program options from config-file interpretation; the return type preserves null versus keyed targets for the caller's literal assertions.
   */
  export function readPathsReceipts(
    workspace: Pick<Workspace, "pathsReceipt">,
  ): { name: string; paths: Record<string, string[]> | null }[] {
    if (!fs.existsSync(workspace.pathsReceipt)) return [];
    return fs
      .readFileSync(workspace.pathsReceipt, "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }

  /** Match one native sequence and the caller's authored discovery mode. */
  export function assertContextReceipts(
    records: Record<string, unknown>[],
    prefix = "a:",
    orderedPrefix = "a:",
    automaticDiscovery = true,
  ): void {
    assert.ok(
      records.length > 0,
      "the actual native producer must admit configured entries",
    );
    assert.equal(
      records.some((record) => record.name === "native-order-disabled"),
      false,
    );
    const automatic = records.filter(
      (record) => record.name === "native-auto-discovery",
    );
    if (automaticDiscovery)
      assert.ok(
        automatic.length > 0,
        "the package marker must select its real automatic native entry despite hidden package.json exports",
      );
    else
      assert.deepEqual(
        automatic,
        [],
        "explicit plugin entries must suppress automatic dependency discovery",
      );
    for (const record of automatic)
      assert.deepEqual(record, {
        name: "native-auto-discovery",
        operation: "identity",
        prefix: null,
        suffix: null,
      });
    const names = [
      "shared-real-program-probe",
      "native-order-prefix",
      "native-order-identity",
      "native-order-upper",
      "native-order-suffix",
    ];
    const start = records.findIndex(
      (record) => record.name === names[0] && record.prefix === prefix,
    );
    assert.notEqual(
      start,
      -1,
      "the observed producer must receive the selected base configuration",
    );
    assert.deepEqual(records.slice(start, start + names.length), [
      { name: names[0], operation: null, prefix, suffix: ":z" },
      {
        name: names[1],
        operation: "prefix",
        prefix: orderedPrefix,
        suffix: null,
      },
      { name: names[2], operation: "identity", prefix: null, suffix: null },
      { name: names[3], operation: "upper", prefix: null, suffix: null },
      { name: names[4], operation: "suffix", prefix: null, suffix: ":z" },
    ]);
  }

  /** Interpret actual bundle bytes as an independent JavaScript value oracle. */
  export function readBundle(code: string): unknown {
    const context = vm.createContext({
      console: { info() {}, debug() {}, warn() {} },
    });
    vm.runInContext(code, context);
    return JSON.parse(JSON.stringify(context.TTSC_BATCH_RESULT));
  }

  /** Decode the single labeled payload without borrowing test-runner output. */
  export function readPayload(stdout: string): unknown {
    const lines = stdout
      .split(/\r?\n/)
      .filter((line) => line.startsWith("TTSC_BATCH:"));
    assert.equal(
      lines.length,
      1,
      "exactly one source program result is required",
    );
    return JSON.parse(lines[0]!.slice("TTSC_BATCH:".length));
  }

  /** Keep uncertain process inputs and refuse later borrowers of that graph. */
  export function retain(reason: string): void {
    reuseFailure ??= new Error("Shared input reuse is blocked: " + reason);
    if (preparation !== undefined)
      void preparation.then(({ allocatedRoot }) =>
        TestProject.retainTemporaryDirectory(allocatedRoot, reason),
      );
  }

  /** Release shared inputs only after all consumers have returned. */
  export async function close(): Promise<void> {
    if (reuseFailure !== undefined) return;
    if (preparation === undefined) return;
    const {
      root,
      projectAlias,
      graphNegativeRoot,
      cache,
      runtimeCliCache,
      compilerArchives,
    } = await preparation;
    if (!fs.existsSync(root)) return;
    compilerArchives.close(() => {
      if (runtimeCliCache !== cache)
        fs.rmSync(runtimeCliCache, {
          recursive: true,
          force: true,
          maxRetries: 3,
          retryDelay: 100,
        });
      if (root !== projectAlias)
        fs.rmSync(path.dirname(projectAlias), {
          recursive: true,
          force: true,
          maxRetries: 3,
          retryDelay: 100,
        });
      fs.rmSync(root, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 100,
      });
      fs.rmSync(graphNegativeRoot, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 100,
      });
    });
  }

  /**
   * Author the shared installation, native-source inputs and observation-output
   * population before consumers acquire compiler input snapshots. Empty Program
   * receipts describe the initial output state; only native appends establish
   * executions and context. They remain at the existing consumer coordinates.
   * The source-publication preparation also retains real Go failure statuses
   * before and after its self-rewriting toolchain witness experiment. Windows
   * exits from the wrapper immediately after Node, so appended comments cannot
   * change the compiler's verdict. The wrapper clears an inherited ERRORLEVEL
   * environment shadow before Node runs, retaining the dynamic child status.
   * Actual toolchain epochs distinguish a one-time transition, persistent
   * motion and stable recovery from terminal source, native and cleanup
   * failures. The copied main module's assembly input guarantees a real SDK
   * assembler execution while preserving reuse of unrelated Go objects. The
   * fresh Go image is an owned writable copy even when the selected SDK is
   * read-only; changing the copy leaves the selected toolchain unchanged.
   *
   * @evidence contracts/common.md#principled-implementation Packed installed artifacts and authored source/config inputs establish the shared consumer graph. A private archive directory stays opaque to runtime ancestor mirroring, which hard-links regular file entries and changes their native version metadata; the archive identity and content guards remain intact. Exclusively creating the five observation files empty before snapshot acquisition preserves stable root membership without pretending a native Program ran; actual O_APPEND calls still produce all ticks and receipts. The Go adapter returns Node's actual exit immediately on Windows and uses exec on POSIX. Unsupported-help status 2 and version status 0 under absent/0/999 inherited status shadows before and after byte rewrites independently distinguishes failed tool execution from successful publication. Runtime package-star inputs are linked from their authored package root. The installed-boundary island uses native realpath equality to prove that its lowercase package spelling reaches its physical uppercase store, and links a workspace to its actual outside-store source; no runtime resolution method is replaced.
   * @evidence contracts/common.md#clear-and-simple-design One preparation owns the installation and fixture population, while consumers own operations and assertions. The existing five output coordinates remain Workspace fields so their native writers and runtime readers keep one identity.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Output initialization neither warms a compiler nor substitutes a cached result. Exclusive creation refuses prior content rather than truncating evidence. Actual wrapper writes and a nonempty native completion-marker directory exercise strict witness rejection and lease cleanup failure without replacing foreign filesystem methods. Initial cold attempts require independent before/after tool metadata evidence for every discarded build and a stable final epoch; they are not accepted merely because a retry passed.
   * @evidence contracts/common.md#meaningful-documentation The setup comment distinguishes an empty owned output from an execution receipt and explains why its directory member exists before a reader snapshots it. It also identifies the Windows exit boundary needed by the self-rewriting adapter.
   * @evidence contracts/portability.md#os-neutral-implementation The canonical native root and Node path/file APIs author the same five output spellings on each supported OS. Exclusive wx creation uses filesystem ownership semantics. Windows wrappers return the Node child status with exit /b before appended batch lines after clearing its case-insensitive ERRORLEVEL environment shadow, while POSIX exec replaces the shell; both retain the underlying Go command verdict through the existing native quoting owner. Existing native lowercase aliasing is preserved; otherwise a supported directory link establishes that identity explicitly. No OS-wide case folding establishes project ownership, and explicit cts/mts inputs keep module-format inference out of the boundary experiment.
   * @evidence contracts/performance.md#efficient-algorithms Preparation copies complete selected fixture and installed payloads, hashes candidate executable bytes, installs packages, prints the authored value matrix, and runs its real source-publication builds and toolchain observations. Compiler archives additionally stream their exact bytes at publication and actual reader boundaries; their immutable generation avoids another SDK/platform pack without scanning source trees or querying package configuration. Population and byte sizes drive IO, buffers and native subprocess cost. The status regression runs twelve real Go processes across absent/0/999 status shadows. The epoch matrix adds nine actual builds using the existing source and Go object storage, plus nine version observations for the persistently moving reader; the initial cold producer permits at most three independently witnessed build epochs. Each build receipt traverses selected SDK bin/tool metadata. These checks add no installation or native host profile.
   * @evidence contracts/performance.md#reuse-equivalent-work The process-owned preparation Promise shares this fixture population. Epoch cases isolate plugin namespaces while sharing the existing Go object root; only the first unique dependency action compiles cold, and a stable recovered publication is reused with zero additional Go builds. Native metadata and binary execution establish validity rather than expected retry counts alone.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Observation files and isolated epoch roots belong to the allocated project's cleanup/retention lifecycle. Each matrix case restores its owned launcher/source bytes in finally; ordinary paths assert removed scratch inputs, released current leases and absent pending candidates. The deliberately poisoned release retains its failed native coordination state for project cleanup and proves no second epoch begins. Reader tokens remain product process-owned until exit; partial failures retain actual receipts.
   */
  async function prepare(): Promise<Workspace> {
    // Choose one native spelling before authoring absolute config/cwd inputs.
    // Intentional project aliases below remain separately authored inputs.
    // The entry's initial TEMP/TMP/TMPDIR owns every sibling allocation.
    const temporaryParent = os.tmpdir();
    const cache = TestProject.sharedPluginCache(temporaryParent);
    const allocatedRoot = TestProject.tmpdir(
      "ttsc-shared-boundaries-",
      temporaryParent,
    );
    const root = fs.realpathSync.native(allocatedRoot);
    // Always isolate the relative CLI contrast beside its project allocation.
    // A distant shared /tmp cache can resolve identically from both authored
    // callers after enough '..' segments reach the filesystem root. Sibling
    // authority preserves the independently wrong-caller contrast on POSIX as
    // well as the existing same-volume Windows requirement.
    const runtimeCliCache = TestProject.tmpdir(
      "ttsc-runtime-relative-cache-",
      temporaryParent,
    );
    if (runtimeCliCache !== cache)
      TestProject.retainTemporaryDirectory(
        runtimeCliCache,
        "Relative runtime cache consumers have not completed",
      );
    // Retain throughout the run. The runner explicitly releases only its own
    // completed consumers; a rejected or unknown lifetime keeps all inputs.
    TestProject.retainTemporaryDirectory(
      allocatedRoot,
      "Shared boundary consumers have not completed",
    );
    const inputs = await FileSystemIterator.read(
      path.resolve(import.meta.dirname, "../../fixtures/shared"),
    );
    await FileSystemIterator.write(root, inputs);
    const mutableLint = prepareNativeWatchProject(root);
    const selectionModules = path.join(
      root,
      "tools/lsp-selection/node_modules/@ttsc",
    );
    fs.mkdirSync(selectionModules, { recursive: true });
    fs.symlinkSync(
      mutableLint,
      path.join(selectionModules, "lint"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await FileSystemIterator.write(
      path.join(root, "tools/native-topology"),
      await FileSystemIterator.read(
        path.resolve(import.meta.dirname, "../../fixtures/ttsc/api/baseline"),
      ),
    );
    await FileSystemIterator.write(
      path.join(root, "tools/native-topology/plugin"),
      await FileSystemIterator.read(
        path.join(
          TestProject.WORKSPACE_ROOT,
          "packages/ttsc/test/fixtures/e2e/plugin_source_state_holds_takes_a_digest_the_caller_vouches_for/inputs-1",
        ),
      ),
    );
    const graphNegativeRoot = TestProject.tmpdir(
      "ttsc-shared-graph-uninstalled-",
      temporaryParent,
    );
    TestProject.retainTemporaryDirectory(
      graphNegativeRoot,
      "Graph negative resolution readers have not completed",
    );
    await FileSystemIterator.write(
      path.join(root, "tools/graph-native"),
      await FileSystemIterator.read(
        path.resolve(
          import.meta.dirname,
          "../../fixtures/graph/installedTargetBoundary/inputs-1",
        ),
      ),
    );
    await FileSystemIterator.write(
      graphNegativeRoot,
      await FileSystemIterator.read(
        path.resolve(
          import.meta.dirname,
          "../../fixtures/graph/installedTargetBoundary/inputs-2",
        ),
      ),
    );
    // A wrapper with no nearby config must reach cwd fallback. Placing it
    // below root would instead discover root/lint.config.cjs first. Reuse the
    // upfront uninstalled namespace without adding root package dependencies
    // or sources selected by its own include:["src"] graph input.
    const lintWrapperRoot = path.join(
      fs.realpathSync.native(graphNegativeRoot),
      "lint-wrappers",
    );
    for (const mode of ["fallback", "selected"]) {
      const original = path.join(root, "tools/native-lint-wrappers", mode);
      const target = path.join(lintWrapperRoot, mode);
      await FileSystemIterator.write(
        target,
        await FileSystemIterator.read(original),
      );
      const wrapper = JSON.parse(
        fs.readFileSync(path.join(original, "tsconfig.json"), "utf8"),
      ) as {
        extends: string;
        include: string[];
        files: string[];
      };
      fs.writeFileSync(
        path.join(target, "tsconfig.json"),
        JSON.stringify({
          ...wrapper,
          extends: path.resolve(original, wrapper.extends),
          files: wrapper.files.map((file) => path.resolve(original, file)),
        }),
      );
    }
    const descriptorCollectionRoot = path.join(
      fs.realpathSync.native(graphNegativeRoot),
      "descriptor-collection",
    );
    await FileSystemIterator.write(
      descriptorCollectionRoot,
      await FileSystemIterator.read(
        path.join(root, "tools/descriptor-collection"),
      ),
    );
    // This copied package declares its own workspace, independently of the
    // checkout's ancestors. No package is installed in the graph-negative root.
    fs.mkdirSync(path.join(descriptorCollectionRoot, "node_modules"));
    await FileSystemIterator.write(
      path.join(root, "tools/public-lint"),
      await FileSystemIterator.read(
        path.resolve(import.meta.dirname, "../../fixtures/lint/write-boundary"),
      ),
    );
    await FileSystemIterator.write(
      path.join(root, "tools/graph-http"),
      await FileSystemIterator.read(
        path.resolve(
          import.meta.dirname,
          "../../fixtures/graph/ttscgraph_view_owns_http_server_lifecycle/inputs-1",
        ),
      ),
    );
    for (const name of ["native-vite-watch", "native-vite-external"])
      fs.mkdirSync(path.join(root, "tools", name), { recursive: true });
    fs.symlinkSync(
      path.dirname(fs.realpathSync.native(process.execPath)),
      path.join(root, "tools/service/runtime-node"),
      "junction",
    );
    const runtimeFailureStorage = path.join(
      root,
      "tools/runtime-cache-failure/storage",
    );
    await FileSystemIterator.write(
      path.join(root, "tools/native-dead-claim/native-producer"),
      await FileSystemIterator.read(
        path.join(
          TestProject.WORKSPACE_ROOT,
          "packages/unplugin/test/fixtures/native-transform-producer",
        ),
      ),
    );
    for (const mode of ["root", "index"] as const) {
      const cache = path.join(runtimeFailureStorage, mode + "-cache");
      const original = path.join(
        mode === "index" ? cache : runtimeFailureStorage,
        mode + "-original",
      );
      const victim = path.join(runtimeFailureStorage, mode + "-victim");
      fs.mkdirSync(original, { recursive: true });
      fs.mkdirSync(victim, { recursive: true });
      fs.symlinkSync(
        original,
        mode === "root" ? cache : path.join(cache, "project"),
        process.platform === "win32" ? "junction" : "dir",
      );
    }
    const serveDeclarations = path.join(
      root,
      "tools/vite-serve/node_modules/types-only",
    );
    fs.mkdirSync(serveDeclarations, { recursive: true });
    fs.copyFileSync(
      path.join(root, "tools/vite-serve/external.d.ts"),
      path.join(serveDeclarations, "index.d.ts"),
    );
    fs.mkdirSync(path.join(root, "tools/vite-serve/node_modules/@types"));
    fs.symlinkSync(
      path.join(root, "tools/vite-serve/packages/linked-pkg"),
      path.join(root, "tools/vite-serve/node_modules/linked-pkg"),
      "junction",
    );
    const lintConfigRoot = path.join(root, "tools/native-lint-config");
    // Resolve-only root candidates stay absent. Their fallback bytes and owned
    // target share this already necessary config island; preparation writes only
    // its package manifests, never a filesystem-root entry.
    const filesystemRoot = path.parse(lintConfigRoot).root;
    const absentAncestor = path.join(
      filesystemRoot,
      "ttsc-lint-absent-ancestor",
    );
    const rootLevelMain = path.join(
      filesystemRoot,
      "ttsc-lint-absent-root-main.js",
    );
    for (const missing of [absentAncestor, rootLevelMain])
      assert.throws(() => fs.lstatSync(missing), { code: "ENOENT" });
    for (const [name, main] of [
      ["root-boundary-absent-main", path.join(absentAncestor, "main.cjs")],
      ["root-boundary-root-main", rootLevelMain],
      [
        "root-boundary-owned-main",
        path.join(lintConfigRoot, "owned-root-boundary/target.cjs"),
      ],
    ] as const)
      await FileSystemIterator.write(
        path.join(lintConfigRoot, "node_modules", name),
        {
          "package.json": JSON.stringify({ main }),
          ...(name !== "root-boundary-owned-main"
            ? {
                "index.js": fs.readFileSync(
                  path.join(
                    lintConfigRoot,
                    "root-boundary-templates",
                    name,
                    "index.js",
                  ),
                  "utf8",
                ),
              }
            : {}),
        },
      );
    fs.mkdirSync(path.join(lintConfigRoot, ".next/types"), { recursive: true });
    fs.copyFileSync(
      path.join(lintConfigRoot, "templates/next-types.ts"),
      path.join(lintConfigRoot, ".next/types/generated.ts"),
    );
    for (const [name, target] of [
      ["@ttsc/lint", path.join(TestProject.WORKSPACE_ROOT, "packages/lint")],
      [
        "lint-contributor-demo",
        path.join(
          TestProject.WORKSPACE_ROOT,
          "packages/lint/test/lint-contributor-demo",
        ),
      ],
    ] as const) {
      const link = path.join(lintConfigRoot, "node_modules", name);
      fs.mkdirSync(path.dirname(link), { recursive: true });
      fs.symlinkSync(target, link, "junction");
    }
    const orphanPackage = path.join(
      root,
      "tools/runtime-frontdoors/node_modules/runtime-cache-control",
    );
    for (const [template, destination] of [
      ["scoped", "@scope/preload"],
      ["plain", "plain-preload"],
    ] as const)
      await FileSystemIterator.write(
        path.join(root, "tools/runtime-frontdoors/node_modules", destination),
        await FileSystemIterator.read(
          path.join(
            root,
            "tools/runtime-frontdoors/preload-templates",
            template,
          ),
        ),
      );
    await FileSystemIterator.write(
      orphanPackage,
      await FileSystemIterator.read(
        path.join(root, "tools/runtime-frontdoors/orphan-template"),
      ),
    );
    const decoratorFixture = JSON.parse(
      fs.readFileSync(
        path.resolve(
          import.meta.dirname,
          "../internal/ttsc/internal/runtime-decorator-fixture.json",
        ),
        "utf8",
      ),
    );
    await FileSystemIterator.write(orphanPackage, {
      "src/index.ts":
        'import { Value } from "./enum";\n' +
        decoratorFixture.source +
        "\nexport const answer = Value.Entry;\n",
    });
    const installationOnly = process.argv.includes("--installation");
    const target = `${process.platform}-${process.arch}`;
    const pnpm = (args: string[], cwd: string): void => {
      const invocation = pnpmInvocation(args);
      E2eProcessTrace.execFileSync(invocation.binary, invocation.args, {
        cwd,
        stdio: "inherit",
        windowsHide: true,
      });
    };
    const compilerDirectories = ["packages/ttsc", `packages/ttsc-${target}`];
    // Runtime layouts mirror root files through hardlinks. Keep immutable
    // archives inside an opaque directory so those links cannot change their
    // native version metadata before another installation borrows them.
    const compilerArchiveRoot = path.join(root, ".compiler-archives");
    fs.mkdirSync(compilerArchiveRoot);
    const compilerArchives = CompilerArchives.create({
      repository: TestProject.WORKSPACE_ROOT,
      output: compilerArchiveRoot,
      allocation: root,
      directories: compilerDirectories,
      produce: (directory, archive) =>
        pnpm(
          ["pack", "--out", archive],
          path.join(TestProject.WORKSPACE_ROOT, directory),
        ),
      retain,
      observe: (event) =>
        console.info("TTSC_COMPILER_ARCHIVE_COST " + JSON.stringify(event)),
    });
    const { pnpm: authoredSettings, ...authoredManifest } = JSON.parse(
      fs.readFileSync(path.join(root, "package.json"), "utf8"),
    );
    const platformArchive = `file:./.compiler-archives/ttsc-${target}.tgz`;
    fs.writeFileSync(
      path.join(root, "pnpm-workspace.yaml"),
      JSON.stringify(
        {
          ...authoredSettings,
          overrides: {
            ...authoredSettings?.overrides,
            [`@ttsc/${target}`]: platformArchive,
          },
        },
        null,
        2,
      ),
    );
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({
        ...authoredManifest,
        private: true,
        type: "commonjs",
        dependencies: {
          ttsc: "file:./.compiler-archives/ttsc.tgz",
          [`@ttsc/${target}`]: platformArchive,
          // The workspace's own TypeScript, so a lane that installs another
          // line, such as the 7.1 E2E lane, tests that line's compiler target.
          typescript: (
            createRequire(
              path.join(TestProject.WORKSPACE_ROOT, "package.json"),
            )("typescript/package.json") as { version: string }
          ).version,
        },
      }),
    );
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"))
        .imports,
      {
        "#local-descriptor": "./descriptors/input.cjs",
        "#installed-descriptor": "batch-descriptor-input",
        "#missing-local-descriptor": "./descriptors/optional.cjs",
        "#missing-package-descriptor": "batch-absent-descriptor-input",
      },
      "installation dependencies must preserve the authored descriptor import map",
    );
    pnpm(["install", "--ignore-scripts", "--no-frozen-lockfile"], root);
    const installed = createRequire(path.join(root, "package.json"));
    const sdk = path.dirname(installed.resolve("ttsc/package.json"));
    // Root and nested optional edges must select the same packed candidate.
    // Version equality alone cannot establish the consumed executable bytes.
    const candidatePlatform = path.dirname(
      installed.resolve(`@ttsc/${target}/package.json`),
    );
    const fromInstalledSdk = createRequire(path.join(sdk, "package.json"));
    const executableSuffix = process.platform === "win32" ? ".exe" : "";
    const defaultNativePaths = [
      [
        "ttsc",
        fromInstalledSdk("ttsc/binary").resolveBinary({ env: {} }),
        `bin/ttsc${executableSuffix}`,
      ],
      [
        "ttscserver",
        fromInstalledSdk(
          path.join(sdk, "lib/launcher/internal/resolveTtscserverBinary.js"),
        ).resolveTtscserverBinary({ env: {} }),
        `bin/ttscserver${executableSuffix}`,
      ],
      [
        "go",
        fromInstalledSdk(
          path.join(sdk, "lib/plugin/internal/source/resolveGoCompiler.js"),
        ).resolveGoCompiler({}).binary,
        `bin/go/bin/go${executableSuffix}`,
      ],
    ] as const;
    for (const [name, selected, relativeBinary] of defaultNativePaths) {
      assert.ok(
        typeof selected === "string",
        name + " must select the installed candidate",
      );
      const expected = path.join(candidatePlatform, relativeBinary);
      const candidateIdentity = fs.statSync(expected, { bigint: true });
      const selectedIdentity = fs.statSync(selected, { bigint: true });
      assert.equal(
        fs.realpathSync.native(selected),
        fs.realpathSync.native(expected),
        name + " must resolve the candidate physical file",
      );
      assert.equal(selectedIdentity.dev, candidateIdentity.dev);
      assert.equal(selectedIdentity.ino, candidateIdentity.ino);
      const producerBytes = fs.readFileSync(
        path.join(
          TestProject.WORKSPACE_ROOT,
          "packages",
          `ttsc-${target}`,
          relativeBinary,
        ),
      );
      assert.equal(
        crypto
          .createHash("sha256")
          .update(fs.readFileSync(selected))
          .digest("hex"),
        crypto.createHash("sha256").update(producerBytes).digest("hex"),
        name + " must consume the packed producer bytes",
      );
    }

    assert.equal(
      fs.realpathSync
        .native(sdk)
        .startsWith(fs.realpathSync.native(root) + path.sep),
      true,
      "SDK must resolve inside the owned installed consumer",
    );
    const installedTtsx = path.join(sdk, "lib/launcher/ttsx.js");
    assert.ok(
      fs.existsSync(installedTtsx),
      "packed SDK must publish its actual runtime launcher",
    );
    const modules = path.join(root, "node_modules");
    if (!installationOnly)
      prepareEvidenceDependencies(modules, "snapshot", "installed");
    fs.symlinkSync(
      path.join(root, "src/linked-value"),
      path.join(modules, "batch-linked-value"),
      "junction",
    );
    for (const name of installationOnly
      ? []
      : ["banner", "paths", "strip", "wasm", "playground", "unplugin"])
      fs.symlinkSync(
        path.join(TestProject.WORKSPACE_ROOT, "packages", name),
        path.join(modules, "@ttsc", name),
        "junction",
      );
    for (const name of [
      "path-dependency",
      "trace-dependency",
      "batch-record-dependency",
    ]) {
      const target = path.join(modules, name);
      fs.mkdirSync(target, { recursive: true });
      for (const filename of ["package.json", "index.d.ts"])
        fs.copyFileSync(
          path.join(root, "vendor", name, filename),
          path.join(target, filename),
        );
    }
    const programRunLog = path.join(root, "program-runs.bin");
    const contextReceipt = path.join(root, "native-context.jsonl");
    const configPathReceipt = path.join(root, "native-config-paths.jsonl");
    const pathsReceipt = path.join(root, "native-program-paths.jsonl");
    const casePolicyReceipt = path.join(root, "native-case-policy.jsonl");
    // These owned observation outputs start empty before any native consumer
    // can record root membership. Actual Program calls still append every tick
    // and receipt; setup does not fabricate an execution or observed context.
    for (const output of [
      programRunLog,
      contextReceipt,
      configPathReceipt,
      pathsReceipt,
      casePolicyReceipt,
    ])
      fs.writeFileSync(output, "", { flag: "wx" });
    let projectAlias = root;
    if (!installationOnly) {
      const aliasParent = TestProject.tmpdir(
        "ttsc-shared-project-alias-",
        path.dirname(allocatedRoot),
      );
      TestProject.retainTemporaryDirectory(
        aliasParent,
        "Shared linked project consumers have not completed",
      );
      projectAlias = path.join(aliasParent, "project");
      fs.symlinkSync(fs.realpathSync.native(root), projectAlias, "junction");
    }
    // Factory identity receipts are observation outputs, not compiler inputs.
    const factoryReceiptRoot = installationOnly
      ? root
      : path.dirname(projectAlias);
    const factoryContextProbe = path.join(
      factoryReceiptRoot,
      "factory-context.json",
    );
    const factoryEsmContextProbe = path.join(
      factoryReceiptRoot,
      "factory-esm-context.json",
    );
    if (!installationOnly)
      for (const name of ["cjs-dep", "esm-dep"])
        fs.symlinkSync(
          path.join(root, "src/runtime-corpus/dual", name),
          path.join(modules, name),
          "junction",
        );
    if (!installationOnly) {
      await FileSystemIterator.write(
        path.join(modules, "root-pkg"),
        await FileSystemIterator.read(
          path.join(root, "tools/runtime-installed-package"),
        ),
      );
      fs.symlinkSync(
        path.join(root, "tools/ownership"),
        path.join(modules, "raw-ownership"),
        "junction",
      );
      const workspaceRequire = createRequire(import.meta.url);
      fs.symlinkSync(
        path.dirname(workspaceRequire.resolve("mocha/package.json")),
        path.join(modules, "mocha"),
        "junction",
      );
      fs.symlinkSync(
        path.dirname(workspaceRequire.resolve("tslib/package.json")),
        path.join(modules, "tslib"),
        "junction",
      );
      for (const [name, directory] of [
        ["batch-inert-exports", "inert"],
        ["batch-dynamic-exports", "dynamic"],
        ["batch-collision-exports", "collision"],
        ["batch-commonjs-lowering", "lowering"],
      ])
        fs.symlinkSync(
          path.join(root, "src/runtime-corpus/export-population", directory!),
          path.join(modules, name!),
          "junction",
        );
      for (const [name, mode] of [
        ["batch-configured-esnext", "esnext"],
        ["batch-configured-legacy", "legacy"],
        ["batch-configured-diagnostic", "diagnostic"],
      ])
        fs.symlinkSync(
          path.join(root, "tools/configured-owners", mode!),
          path.join(modules, name!),
          "junction",
        );
      fs.symlinkSync(
        path.join(root, "tools/runtime-package-stars"),
        path.join(modules, "batch-package-stars"),
        "junction",
      );
      // A physical differently-spelled store is a boundary only when Node can
      // reach that same directory through its installed-package spelling.
      const boundaryApp = path.join(root, "tools/runtime-package-boundary/app");
      const boundaryStore = path.join(boundaryApp, "NODE_MODULES");
      const boundaryAlias = path.join(boundaryApp, "node_modules");
      if (!fs.existsSync(boundaryAlias))
        fs.symlinkSync(boundaryStore, boundaryAlias, "junction");
      assert.equal(
        fs.realpathSync.native(boundaryAlias),
        fs.realpathSync.native(boundaryStore),
      );
      fs.symlinkSync(
        path.join(boundaryApp, "workspace"),
        path.join(boundaryStore, "boundary-workspace"),
        "junction",
      );
      const configPath = path.join(root, "tsconfig.json");
      const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
      const producerModule = path.join(root, "native-source");
      await FileSystemIterator.write(
        producerModule,
        await FileSystemIterator.read(
          path.join(
            TestProject.WORKSPACE_ROOT,
            "packages/unplugin/test/fixtures/compile-probe-module",
          ),
        ),
      );
      const fixtureSource = path.join(producerModule, "compile-probe");
      const bunSingleConfig = path.join(
        root,
        "tools/bun-native-sessions/tsconfig.json",
      );
      const bunSingle = JSON.parse(fs.readFileSync(bunSingleConfig, "utf8"));
      bunSingle.compilerOptions.plugins[0].fixtureSource = fixtureSource;
      bunSingle.compilerOptions.plugins[0].runLog = path.join(
        root,
        "tools/bun-native-sessions/program-runs.bin",
      );
      fs.writeFileSync(bunSingleConfig, JSON.stringify(bunSingle));
      config.compilerOptions.plugins.push({
        name: "shared-real-program-probe",
        transform: "./descriptors/default.cjs",
        fixtureSource,
        runLog: programRunLog,
        prefix: "a:",
        suffix: ":z",
        config: "./config/banner.config.json",
        configFile: "./config/banner.config.json",
        configPathReceipt,
        pathsReceipt,
        casePolicyReceipt,
      });
      fs.symlinkSync(
        fixtureSource,
        path.join(root, "native-producer"),
        "junction",
      );
      const automaticPackage = path.join(root, "packages/batch-auto-discovery");
      const automaticManifestFile = path.join(automaticPackage, "package.json");
      const automaticManifest = JSON.parse(
        fs.readFileSync(automaticManifestFile, "utf8"),
      );
      const reportedFiles = [
        "src/bundle.ts",
        "src/map.ts",
        "src/pool-routing/map.ts",
      ];
      // The explicitly complete files declare their real imported input tree
      // as well as the relative/absolute/duplicate/self reporting controls.
      const reportedDependencies = [
        "src/contract.ts",
        path.join(root, "src/console.d.ts"),
        "src/contract.ts",
        "src/bundle.ts",
        "src/map.ts",
        "src/factory-values.tsx",
        "src/native-pipeline.ts",
        "src/data.json",
        "src/type-population/foo.ts",
        "src/metadata-population.ts",
        path.join(root, "node_modules/batch-record-dependency/index.d.ts"),
      ];
      // Both spellings are actual independent directory links. The native
      // reporter owns their input proofs; watch policy keeps lexical aliases.
      for (const alias of ["native-source-first", "native-source-second"])
        fs.symlinkSync(
          path.join(root, "src"),
          path.join(root, alias),
          process.platform === "win32" ? "junction" : "dir",
        );
      reportedDependencies.push(
        "native-source-first/map.ts",
        path.join(root, "native-source-second/map.ts"),
        "native-source-first/map.ts",
      );
      automaticManifest.ttsc.plugin.contextReceipt = contextReceipt;
      automaticManifest.ttsc.plugin.reportedFiles = reportedFiles;
      automaticManifest.ttsc.plugin.reportedDependencies = reportedDependencies;
      fs.writeFileSync(
        automaticManifestFile,
        JSON.stringify(automaticManifest),
      );
      fs.symlinkSync(
        automaticPackage,
        path.join(modules, "batch-auto-discovery"),
        "junction",
      );
      fs.symlinkSync(
        path.join(root, "packages/batch-descriptor-input"),
        path.join(modules, "batch-descriptor-input"),
        "junction",
      );
      const consumerManifestFile = path.join(root, "package.json");
      const consumerManifest = JSON.parse(
        fs.readFileSync(consumerManifestFile, "utf8"),
      );
      consumerManifest.devDependencies = {
        ...consumerManifest.devDependencies,
        "batch-auto-discovery": "file:./packages/batch-auto-discovery",
      };
      fs.writeFileSync(consumerManifestFile, JSON.stringify(consumerManifest));
      config.compilerOptions.plugins.push(
        {
          name: "native-order-prefix",
          transform: "batch-auto-discovery/plugins/ordered.js",
          fixtureSource,
          operation: "prefix",
          prefix: "a:",
        },
        {
          name: "native-order-disabled",
          transform: "./compile-probe.cjs",
          fixtureSource,
          enabled: false,
          operation: "prefix",
          prefix: ":NO",
        },
        {
          name: "native-order-identity",
          transform: "./descriptors/context.cjs",
          fixtureSource,
          operation: "identity",
          contextProbe: factoryContextProbe,
        },
        {
          name: "native-order-upper",
          transform: "./descriptors/esm/src/index.ts",
          fixtureSource,
          operation: "upper",
          esmContextProbe: factoryEsmContextProbe,
        },
        {
          name: "native-order-suffix",
          transform: "./compile-probe.cjs",
          fixtureSource,
          operation: "suffix",
          suffix: ":z",
        },
      );
      for (const entry of config.compilerOptions.plugins)
        if (entry.fixtureSource === fixtureSource) {
          entry.contextReceipt = contextReceipt;
          entry.reportedFiles = reportedFiles;
          entry.reportedDependencies = reportedDependencies;
        }
      fs.writeFileSync(configPath, JSON.stringify(config));
      const loaderPath = path.join(root, "typed-loader.cjs");
      fs.writeFileSync(
        loaderPath,
        fs.readFileSync(loaderPath, "utf8").replace(
          "__ESBUILD_ENTRY__",
          createRequire(import.meta.url)
            .resolve("esbuild")
            .replace(/\\/g, "/"),
        ),
      );
    }
    if (!installationOnly)
      await FileSystemIterator.write(root, {
        "adapter-entries.json": JSON.stringify(
          ["farm", "rolldown", "rspack", "webpack"].map(
            (name) =>
              pathToFileURL(TestUnpluginRuntime.libPath(name, "mjs")).href,
          ),
        ),
      });
    const { source, expected } = printedValues();
    await FileSystemIterator.write(root, { "src/factory-values.tsx": source });
    const bunEntry = fs.readFileSync(path.join(root, "bun-entry.mjs"), "utf8");
    fs.writeFileSync(
      path.join(root, "bun-entry.mjs"),
      bunEntry
        .replace(
          "__BUN_ADAPTER__",
          pathToFileURL(TestUnpluginRuntime.libPath("bun", "mjs")).href,
        )
        .replace(
          "__TURBOPACK_ADAPTER__",
          pathToFileURL(TestUnpluginRuntime.libPath("turbopack", "mjs")).href,
        ),
    );
    if (installationOnly) {
      fs.writeFileSync(
        path.join(root, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            target: "ES2022",
            module: "commonjs",
            strict: true,
            jsx: "react",
            jsxFactory: "jsx",
            types: [],
            paths: { "@typed/*": ["./src/type-population/*"] },
            plugins: [],
          },
          include: [
            "src/contract.ts",
            "src/factory-values.tsx",
            "src/installation-runtime.ts",
          ],
        }),
      );
    }
    let sourcePublication: Workspace["sourcePublication"];
    if (!installationOnly) {
      sourcePublication = SourcePublication.verify(root, { sdkDelegation: {} });
      const runtimeRace = path.join(
        root,
        "node_modules/batch-native-source-race",
      );
      assert.equal(fs.existsSync(runtimeRace), false);
      fs.mkdirSync(runtimeRace);
      fs.copyFileSync(
        path.join(root, "tools/native-source-race/index.ts"),
        path.join(runtimeRace, "index.ts"),
      );
      fs.copyFileSync(
        path.join(root, "tools/native-source-race/identity.ts"),
        path.join(runtimeRace, "identity.ts"),
      );
      fs.copyFileSync(
        path.join(root, "tools/native-source-race/package.json"),
        path.join(runtimeRace, "package.json"),
      );
    }
    // Editor commands copy their actual project root to protect saved bytes.
    // Keep its complete source and Evidence inputs without copying native
    // producers, bundler outputs or other actors' mutable tools on each command.
    const lspEditorRoot = path.join(root, "tools/lsp-editor");
    if (!installationOnly) {
      fs.mkdirSync(lspEditorRoot, { recursive: true });
      for (const directory of ["src", "native-errors", "docs"])
        fs.cpSync(
          path.join(root, directory),
          path.join(lspEditorRoot, directory),
          {
            recursive: true,
          },
        );
      fs.copyFileSync(
        path.join(root, "lint.config.cjs"),
        path.join(lspEditorRoot, "lint.config.cjs"),
      );
      const editorConfig = JSON.parse(
        fs.readFileSync(path.join(root, "tsconfig.json"), "utf8"),
      );
      const editorLint = editorConfig.compilerOptions.plugins.find(
        (entry: { transform?: string }) => entry.transform === "@ttsc/lint",
      );
      assert.ok(
        editorLint,
        "editor preparation requires the actual lint plugin",
      );
      editorConfig.compilerOptions.plugins = [editorLint];
      fs.writeFileSync(
        path.join(lspEditorRoot, "tsconfig.json"),
        JSON.stringify(editorConfig),
      );
      fs.writeFileSync(
        path.join(lspEditorRoot, "package.json"),
        JSON.stringify({
          name: "ttsc-editor-boundary-corpus",
          private: true,
          type: "commonjs",
        }),
      );
      fs.symlinkSync(
        modules,
        path.join(lspEditorRoot, "node_modules"),
        "junction",
      );
    }
    const graphRoot = path.join(root, "tools/graph-resident");
    if (!installationOnly) {
      fs.mkdirSync(graphRoot, { recursive: true });
      // Resident graph refresh consumes the Evidence document population and
      // its contributor as well as TypeScript sources. Preserve these actual
      // inputs while excluding other actors' native transform producers.
      for (const directory of ["src", "docs", "native-errors"])
        fs.cpSync(path.join(root, directory), path.join(graphRoot, directory), {
          recursive: true,
        });
      fs.copyFileSync(
        path.join(root, "lint.config.cjs"),
        path.join(graphRoot, "lint.config.cjs"),
      );
      const graphConfig = JSON.parse(
        fs.readFileSync(path.join(root, "tsconfig.json"), "utf8"),
      );
      const graphLint = graphConfig.compilerOptions.plugins.find(
        (entry: { transform?: string }) => entry.transform === "@ttsc/lint",
      );
      assert.ok(
        graphLint,
        "resident graph preparation requires the actual lint contributor",
      );
      graphConfig.compilerOptions.plugins = [graphLint];
      fs.writeFileSync(
        path.join(graphRoot, "tsconfig.json"),
        JSON.stringify(graphConfig),
      );
      fs.writeFileSync(
        path.join(graphRoot, "package.json"),
        JSON.stringify({
          name: "ttsc-graph-boundary-corpus",
          private: true,
          type: "commonjs",
        }),
      );
      fs.symlinkSync(modules, path.join(graphRoot, "node_modules"), "junction");
    }
    return {
      allocatedRoot,
      root,
      expected,
      graphNegativeRoot,
      lintWrapperRoot,
      descriptorCollectionRoot,
      lspEditorRoot,
      graphRoot,
      installedTtsx,
      installationOnly,
      compilerArchives,
      sourcePublication,
      programRunLog,
      contextReceipt,
      factoryContextProbe,
      factoryEsmContextProbe,
      configPathReceipt,
      pathsReceipt,
      casePolicyReceipt,
      projectAlias,
      cache,
      runtimeCliCache,
    };
  }

  /** The original factory matrix supplies inputs before any printer runs. */
  function printedValues(): {
    source: string;
    expected: Workspace["expected"];
  } {
    const cases: [string, string][] = [
      ["empty", ""],
      ["plain", "plain text"],
      ["double quote", 'say "hello"'],
      ["single quote", "it's text"],
      ["both quotes", `"'`],
      ["ampersand", "a&b"],
      ["named entity text", "&quot;&amp;&apos;"],
      ["numeric entity text", "&#13;&#x2028;"],
      ["unknown entity text", "&unknown;"],
      ["backslash", 'a\\b\\n\\"'],
      ["markup", "<tag>{text}>"],
      ["CRLF", "a\r\nb"],
      ["CR", "a\rb"],
      ["LF", "a\nb"],
      ["LS", "a\u2028b"],
      ["PS", "a\u2029b"],
      ["DEL", "a\x7fb"],
      ["high surrogate start", "a\ud800b"],
      ["high surrogate end", "a\udbffb"],
      ["low surrogate start", "a\udc00b"],
      ["low surrogate end", "a\udfffb"],
      ["astral pair", "a\u{1f600}b"],
      ...Array.from({ length: 32 }, (_, code): [string, string] => [
        `C0 ${code}`,
        `a${String.fromCharCode(code)}b`,
      ]),
      ["combined payload", '\0\r\n\u2028\ud800\udfff&quot;\\n"'],
    ];
    const expected: { title: string; units: number[] }[] = [];
    const printed: string[] = [];
    for (const [name, value] of cases)
      for (const singleQuote of [false, true])
        for (const printWidth of [1, 200]) {
          const printer = new TsPrinter({ printWidth });
          const literal = factory.createStringLiteral(value, singleQuote);
          for (const kind of ["attribute", "expression", "ordinary"]) {
            const title = `${name}, singleQuote=${singleQuote}, width=${printWidth}, context=${kind}`;
            expected.push({
              title,
              units: value.split("").map((unit) => unit.charCodeAt(0)),
            });
            const node =
              kind === "ordinary"
                ? literal
                : factory.createJsxSelfClosingElement(
                    factory.createIdentifier("div"),
                    undefined,
                    factory.createJsxAttributes([
                      factory.createJsxAttribute(
                        factory.createIdentifier("value"),
                        kind === "expression"
                          ? factory.createJsxExpression(undefined, literal)
                          : literal,
                      ),
                    ]),
                  );
            printed.push(printer.print(node));
          }
        }
    expected.push({
      title: "independent numeric-entity specimen",
      units: [
        0, 13, 10, 8232, 55296, 57343, 38, 113, 117, 111, 116, 59, 92, 110, 34,
      ],
    });
    printed.push(
      '<div value="&#0;&#13;&#10;&#8232;&#55296;&#57343;&amp;quot;\\n&quot;" />',
    );
    return {
      expected,
      source: [
        "declare global { namespace JSX { interface IntrinsicElements { div: { value: string } } } }",
        "function jsx(_tag: string, props: { value: string }): string { return props.value; }",
        `export const values = [${printed.join(",\n")}];`,
      ].join("\n"),
    };
  }
}
