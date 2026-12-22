import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { OwnedSynchronousProcess } from "../../../../../packages/ttsc/src/internal/OwnedSynchronousProcess";
import { SourceNativeRetirement } from "../../../../../packages/ttsc/src/internal/SourceNativeRetirement";
import { resolveNativeSource } from "../../../../../packages/ttsc/src/plugin/internal/load/resolveNativeSource";
import { GoToolResolution } from "../../../../../packages/ttsc/src/plugin/internal/source/GoToolResolution";
import { NativeSourcePackages } from "../../../../../packages/ttsc/src/plugin/internal/source/NativeSourcePackages";
import { SourcePluginWorkspace } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginWorkspace";
import { resolveGoCompiler } from "../../../../../packages/ttsc/src/plugin/internal/source/resolveGoCompiler";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies native ownership follows Go's effective build context, package tokens
 * and errors.
 *
 * Excluded main files previously claimed executable ownership, and a line regex
 * read package clauses out of comments. A linked source-only package must be
 * selected inside its host module, whose generated workspace also excludes
 * unrelated ancestor workspaces.
 *
 * Go parses every ttsc overlay manifest for an observation that takes the
 * overlays, which dominates this case. Only proposals need them, since they
 * replace the module's manifests with the generic host's (#2227).
 *
 * 1. Observe one module in its baseline, switched and GOENV contexts, with every
 *    package whose answer depends on a context or on Go's tokenizer.
 * 2. Observe other modules: a relative overlay, an unavailable Go version, a
 *    missing host overlay and a source-only package in its host.
 * 3. Propose nested sources with the overlays, through the batch and through
 *    `resolveNativeSource`.
 * 4. Observe opposing candidate and host Go wrappers with equal-context controls.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls actual source/module resolution, batched Go metadata and ownership admission; compares literal main/library outcomes, preserves Go mixed-package/build-constraint errors and rejects test-only packages. The command seam records each manifest Go parses and runs every command.
 * @evidence contracts/testing.md#independent-expectations Authored package clauses, Go build constraints, platform filename suffixes and production-file presence determine expected results; no second classifier calculates the oracle. The impossible outer module version and missing ancestor workspace are explicit negative controls.
 * @evidence contracts/testing.md#distinguishing-cases Each package of the switched context depends on one variable: a tag, the target OS, the target architecture or cgo. Token rows cover comments, a byte order mark, underscore and Unicode names in both directions. Test-only, ineligible, mixed and cgo-mixed packages, nested and root entries, GOENV tags, relative overlays and both wrapper directions stay separate rows. The wrappers forward to unchanged Go; they do not simulate release-toolchain differences.
 * @evidence contracts/testing.md#execution-ownership The named source-unit invokes actual Go list/mod edit/work use through the source owners over an owned copy of the fixture; it prepares no native compiler, plugin binary or host session. Hosted success and the missing-overlay error run inside active retirement scopes that must end empty.
 */
export function test_native_source_classification_uses_go_build_context(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("native-go-context-"),
  );
  TestProject.copyDirectory(
    path.join(
      TestProject.WORKSPACE_ROOT,
      "packages/ttsc/test/fixtures/unit/native_source_classification_uses_go_build_context/inputs-1",
    ),
    root,
  );
  const rename = (directory: string): void => {
    for (const input of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, input.name);
      if (input.isDirectory()) rename(file);
      else if (input.name.endsWith(".go.txt"))
        fs.renameSync(file, file.slice(0, -4));
    }
  };
  rename(root);
  fs.renameSync(path.join(root, "go.work.txt"), path.join(root, "go.work"));
  for (const [id, , clause] of TOKENS) {
    const directory = path.join(root, "tokens", id);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "main.go"), clause);
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GOOS: "windows",
    GOARCH: "amd64",
    CGO_ENABLED: "0",
    GOFLAGS: "",
    GOENV: "off",
    GOTOOLCHAIN: "local",
    GOPROXY: "off",
    GOSUMDB: "off",
  };
  const failures: unknown[] = [];
  const verify = (name: string, check: () => void): void => {
    try {
      check();
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }
  };

  // An observation of a package in its own module or host reads that module's
  // manifest and no overlay.
  const alone = { overlays: [] };
  const manifests: string[] = [];
  const scope: OwnedSynchronousProcess.Scope = {
    cancel: new SharedArrayBuffer(4),
    launch: (command, args, options) => {
      if (args[0] === "mod") manifests.push(args.at(-1)!);
      return spawnSync(command, [...args], options);
    },
  };
  const own = (
    changed: NodeJS.ProcessEnv,
    expected: Readonly<Record<string, "executable" | "linked" | RegExp>>,
    moduleRoot = root,
  ): void =>
    verify(JSON.stringify(changed), () => {
      const ids = Object.keys(expected);
      const observations = NativeSourcePackages.ownPackages(
        ids.map((id) => ({ source: path.join(root, id), label: id })),
        { ...env, ...changed },
        undefined,
        undefined,
        alone,
      );
      ids.forEach((id, index) =>
        verify(`${id} ${JSON.stringify(changed)}`, () => {
          const source = path.join(root, id);
          const classify = () =>
            resolveNativeSource(
              source,
              { source, name: id },
              { transform: id },
              index,
              { observation: observations[index]! },
            );
          const outcome = expected[id]!;
          if (typeof outcome === "string")
            assert.deepEqual(classify(), { kind: outcome, moduleRoot });
          else assert.throws(classify, outcome);
        }),
      );
    });
  OwnedSynchronousProcess.run(scope, () => {
    // 1. One module in three contexts.
    own(
      {},
      {
        "go.mod": "executable",
        "plain-library": "linked",
        "plain-main": "executable",
        "excluded-tag": "linked",
        switched: "linked",
        "foreign-os": "linked",
        "foreign-arch": "linked",
        "ignored-prefix": "linked",
        "cgo-constraint": "linked",
        "cgo-unguarded": /found packages/,
        "external-test": "linked",
        "invalid-test": /found packages/,
        "no-eligible": /build constraints exclude all Go files/,
        "test-only": /no Go-selected production files/,
        mixed: /found packages/,
        "nested/entry": "linked",
        ...Object.fromEntries(
          TOKENS.map(([id, kind]) => [`tokens/${id}`, kind]),
        ),
      },
    );
    own(
      {
        CGO_ENABLED: "1",
        GOARCH: "arm64",
        GOFLAGS: "-tags=ttsc_selected",
        GOOS: "linux",
      },
      {
        "excluded-tag": /found packages/,
        switched: "executable",
        "foreign-os": /found packages/,
        "foreign-arch": /found packages/,
        "cgo-constraint": /found packages/,
        "cgo-unguarded": /found packages/,
      },
    );
    own(
      { GOENV: path.join(root, "go.env.txt"), GOFLAGS: undefined },
      { switched: "executable" },
    );

    // 2. Other modules and hosts.
    own(
      { GOFLAGS: "-overlay=relative.json" },
      { "overlay/package": "executable" },
      path.join(root, "overlay"),
    );
    verify("an own module requires its declared Go version", () => {
      assert.throws(
        () =>
          NativeSourcePackages.ownPackages(
            [
              {
                source: path.join(root, "source-only/package"),
                label: "own-module-error",
              },
            ],
            { ...env, GOTOOLCHAIN: "path" },
            undefined,
            undefined,
            alone,
          ),
        /requires go|Go version|toolchain/,
      );
    });
    verify("a host without the relative overlay fails", () => {
      const retirement = SourceNativeRetirement.createScope(
        "missing-overlay-context",
      );
      assert.throws(
        () =>
          SourceNativeRetirement.run(retirement, () =>
            NativeSourcePackages.inspect({
              source: root,
              pluginName: "missing-overlay",
              env: { ...env, GOFLAGS: "-overlay=relative.json" },
              packages: [
                {
                  entry: "./contrib/overlay",
                  source: path.join(root, "overlay/package"),
                  name: "overlay",
                },
              ],
              readings: alone,
            }),
          ),
        /reading overlay|relative.json/,
      );
      assert.equal(retirement.resources.size, 0);
    });
    verify("a host admits a source-only package", () => {
      const retirement = SourceNativeRetirement.createScope(
        "successful-host-context",
      );
      const packages = SourceNativeRetirement.run(retirement, () =>
        NativeSourcePackages.inspect({
          source: root,
          pluginName: "source-only",
          env,
          packages: [
            {
              entry: "./contrib/linked",
              source: path.join(root, "source-only/package"),
              name: "linked",
            },
          ],
          readings: alone,
        }),
      );
      assert.equal(
        NativeSourcePackages.kind(packages[0]!, "source-only"),
        "linked",
      );
      assert.equal(retirement.resources.size, 0);
    });
  });
  verify("no observation above parsed an overlay manifest", () => {
    const overlays = SourcePluginWorkspace.findTtscOverlayDirs().map((dir) =>
      path.join(dir, "go.mod"),
    );
    assert.notEqual(overlays.length, 0);
    assert.notEqual(manifests.length, 0, "the seam sees Go's manifest parses");
    assert.deepEqual(
      manifests.filter((manifest) => overlays.includes(manifest)),
      [],
    );
  });

  // 3. Proposals take the overlays. One batch shares their parses.
  verify("nested proposals leave their outer module inactive", () => {
    const proposals = NativeSourcePackages.propose(
      ["source-only/package", "overlay/package"].map((id) => ({
        source: path.join(root, id),
        label: id,
      })),
      { ...env, GOTOOLCHAIN: "path" },
    );
    assert.deepEqual(
      proposals.map(({ observation, ownModule }) => [
        NativeSourcePackages.kind(observation, "proposal"),
        ownModule,
      ]),
      [
        ["linked", false],
        ["linked", false],
      ],
    );
  });
  verify("a resolution proposes under its effective environment", () => {
    const source = path.join(root, "overlay/package");
    assert.deepEqual(
      resolveNativeSource(
        source,
        { source, name: "overlay" },
        { transform: "overlay" },
        0,
        { env: { ...env, GOFLAGS: "-overlay=relative.json" } },
      ),
      { kind: "executable", moduleRoot: path.join(root, "overlay") },
    );
  });

  // 4. Each context runs the Go tool its own directory selects.
  verify("candidate and host wrappers select their own packages", () => {
    const actualGo = GoToolResolution.resolveGoToolForBuild(
      resolveGoCompiler(env).binary,
      env,
      root,
    );
    const wrapper =
      process.platform === "win32" ? "go-selected.cmd" : "go-selected.sh";
    if (process.platform !== "win32") {
      fs.chmodSync(path.join(root, "wrapper-source", wrapper), 0o755);
      fs.chmodSync(path.join(root, "wrapper-host", wrapper), 0o755);
    }
    const selected = {
      ...env,
      TTSC_GO_BINARY: `./${wrapper}`,
      TTSC_PROBE_REAL_GO: actualGo,
    };
    const names = ["own-main", "host-main", "plain-main", "plain-library"];
    const candidates = names.map((label) => ({
      source: path.join(root, "wrapper-source", label),
      label,
    }));
    const kinds = (packages: readonly NativeSourcePackages.Package[]) =>
      packages.map((observation, index) =>
        NativeSourcePackages.kind(observation, names[index]!),
      );
    const standalone = NativeSourcePackages.ownPackages(
      candidates,
      selected,
      undefined,
      undefined,
      alone,
    );
    const hosted = NativeSourcePackages.inspect({
      source: path.join(root, "wrapper-host"),
      pluginName: "selected-host",
      env: selected,
      packages: candidates.map((candidate) => ({
        ...candidate,
        name: candidate.label,
        entry: `./contrib/${candidate.label}`,
      })),
      readings: alone,
    });
    const expectedOwn = ["executable", "linked", "executable", "linked"];
    assert.deepEqual(kinds(standalone), expectedOwn);
    assert.deepEqual(kinds(hosted), [
      "linked",
      "executable",
      "executable",
      "linked",
    ]);
    assert.deepEqual(
      kinds(
        NativeSourcePackages.propose(candidates, selected).map(
          ({ observation }) => observation,
        ),
      ),
      expectedOwn,
    );
    assert.throws(
      () => NativeSourcePackages.kind(hosted[1]!, "host-main", "linked"),
      /ownership disagrees.*selected executable, expected linked/,
    );
    assert.equal(
      NativeSourcePackages.kind(standalone[0]!, "own-main", "executable"),
      "executable",
    );
  });
  if (failures.length !== 0)
    throw new AggregateError(failures, "Go-context classification population");
}

/**
 * Package clauses a line scanner misreads, with the ownership Go's tokenizer
 * gives them.
 */
const TOKENS: [id: string, kind: "executable" | "linked", clause: string][] = [
  ["block-fake-main", "linked", "/*\npackage main\n*/\npackage plugin\n"],
  [
    "block-fake-library",
    "executable",
    "/*\npackage plugin\n*/\npackage main\nfunc main() {}\n",
  ],
  ["line-comment", "linked", "// package main\npackage plugin\n"],
  ["inline-block", "linked", "/* package main */ package plugin\n"],
  [
    "multiline-block-spaces",
    "linked",
    "/*\n   package main\n*/\npackage plugin\n",
  ],
  [
    "inline-before-main",
    "executable",
    "/* package plugin */ package main\nfunc main() {}\n",
  ],
  [
    "line-before-main",
    "executable",
    "// package plugin\npackage main\nfunc main() {}\n",
  ],
  [
    "between-keyword-main",
    "executable",
    "package /* docs */ main\nfunc main() {}\n",
  ],
  ["between-keyword-library", "linked", "package /* docs */ plugin\n"],
  ["multiline-between-keyword", "linked", "package /*\n docs\n */ plugin\n"],
  [
    "adjacent-block-comments",
    "linked",
    "/* package main *//* package main */\npackage plugin\n",
  ],
  ["bom-library", "linked", "\ufeffpackage plugin\n"],
  ["unicode-library", "linked", "package 插件\n"],
  ["unicode-tail", "linked", "package main界\n"],
  ["unicode-digit", "linked", "package main١\n"],
  ["underscore", "linked", "package _library\n"],
];
