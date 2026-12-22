import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { assertSharedHostCompatibility } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/assertSharedHostCompatibility";
import { SourceNativeRetirement } from "../../../../../packages/ttsc/src/internal/SourceNativeRetirement";
import { pluginLabel } from "../../../../../packages/ttsc/src/plugin/internal/load/pluginLabel";
import { resolveNativeSource } from "../../../../../packages/ttsc/src/plugin/internal/load/resolveNativeSource";
import { NativeSourcePackages } from "../../../../../packages/ttsc/src/plugin/internal/source/NativeSourcePackages";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";
import type { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies a plugin source owns a host exactly when Go selects a `main` package
 * for it, in the module, context and tool that belong to it.
 *
 * Excluded main files once claimed executable ownership, a line expression read
 * package clauses out of comments, and labels chose a host. An unrelated
 * ancestor workspace or another module's manifest gives a further wrong
 * answer.
 *
 * 1. Give each answer of Go to a source whose text says the opposite.
 * 2. Observe two modules in one batch: one question each, in the module's own
 *    copy, with its own Go tool, the caller's build context and no ttsc
 *    overlay.
 * 3. Propose nested, root and check sources, and admit packages inside a host.
 * 4. Derive the shared-host rule from the kinds alone, and labels from the plugin.
 *
 * @evidence contracts/testing.md#behavioral-verification resolveNativeSource and the whole selection run over real modules; the launch owner answers Go, and each `go list` records the workspace it would have read.
 * @evidence contracts/testing.md#independent-expectations Each answer has the shape `go list -e -json` prints, and the kind, order, directory, tool and manifest of every row are literals.
 * @evidence contracts/testing.md#distinguishing-cases Text against answer, an erroneous `main`, cgo-only, test-only and Unicode names; two modules whose relative tool names differ; nested, root and check sources; free, taken and escaping host entries.
 * @evidence contracts/testing.md#execution-ownership A unit in one temporary directory that starts no process. What Go itself selects is Go's.
 */
export function test_native_source_classification_takes_the_package_go_selected(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "go.work": "go 1.26\nuse ./missing-decoy\n",
      "first/go.mod": "module example.com/first\n",
      "first/main.go": "package main\n",
      "first/library/decoy.go": "/* package plugin */ package main\n",
      "first/executable/decoy.go": "// package main\npackage plugin\n",
      "second/go.mod": "module example.com/second\n",
      "second/entry/entry.go": "package entry\n",
      settings: "",
    }),
  );
  const first = path.join(root, "first");
  const second = path.join(root, "second");
  const executable = path.join(first, "executable");
  const library = path.join(first, "library");
  const nested = path.join(second, "entry");
  const tool = (module: string): string =>
    AuthoredGoTool.install(path.join(module, "sdk"));
  const tools = { first: tool(first), second: tool(second) };
  AuthoredGoTool.settle();
  const env: NodeJS.ProcessEnv = {
    GOENV: path.join(root, "settings"),
    GOFLAGS: "-tags=selected",
    GOOS: "plan9",
    PATH: path.join(root, "bin"),
    TTSC_GO_BINARY: `./${path.relative(first, tools.first).split(path.sep).join("/")}`,
  };

  const generic = fs.readFileSync(
    path.join(TestProject.WORKSPACE_ROOT, "packages/ttsc/go.mod"),
    "utf8",
  );

  /** Observe `task` while Go gives `answers` by the last name of an entry. */
  const observe = <T>(
    answers: Record<string, NativeSourcePackages.Package>,
    task: () => T,
  ) => {
    const go = new AuthoredGoTool(path.join(root, "answering"));
    const lists: {
      command: answerCommands.ICommand;
      entries: string[];
      manifest: string;
      parsed: string[];
    }[] = [];
    let parsed: string[] = [];
    go.reply = (command) => {
      if (command.args[0] === "mod") {
        parsed.push(command.args.at(-1)!);
        if (fs.readFileSync(parsed.at(-1)!, "utf8") === generic)
          return {
            stdout: `{"Module":{"Path":"github.com/samchon/ttsc/packages/ttsc"}}`,
          };
      }
      if (command.args[0] !== "list") return undefined;
      const entries = command.args.filter((_, index) => index > 5);
      lists.push({
        command,
        entries,
        manifest: fs.readFileSync(path.join(command.cwd, "go.mod"), "utf8"),
        parsed,
      });
      parsed = [];
      assert.ok(fs.existsSync(path.join(command.cwd, "go.work")));
      return {
        stdout: entries
          .map((entry) => {
            const directory = path.resolve(command.cwd, entry);
            assert.ok(fs.readdirSync(directory).length !== 0, entry);
            return JSON.stringify({
              Dir: fs.realpathSync.native(directory),
              ...answers[path.basename(entry)],
            });
          })
          .join("\n"),
      };
    };
    const retirement = SourceNativeRetirement.createScope("classification");
    try {
      return {
        lists,
        value: go.run(() => SourceNativeRetirement.run(retirement, task)),
      };
    } finally {
      assert.equal(retirement.resources.size, 0, "each copy is retired");
      for (const { command } of lists)
        assert.equal(fs.existsSync(command.cwd), false, "and removed");
    }
  };
  const main = { GoFiles: ["decoy.go"], Name: "main" };
  const plugin = { GoFiles: ["decoy.go"], Name: "plugin" };

  // 1. The answer decides, not the text.
  const ledger = new TestFailureLedger();
  const classify = (source: string, answer: NativeSourcePackages.Package) =>
    observe({ [path.basename(source)]: answer }, () => {
      const [observation] = NativeSourcePackages.ownPackages(
        [{ source, label: "row" }],
        env,
        undefined,
        undefined,
        { overlays: [] },
      );
      return resolveNativeSource(source, { name: "row", source }, {}, 0, {
        observation,
      });
    }).value;
  for (const [answer, kind] of [
    [main, "executable"],
    [{ CgoFiles: ["c.go"], Name: "main" }, "executable"],
    [plugin, "linked"],
    [{ GoFiles: ["a.go"], Name: "插件" }, "linked"],
    [{ GoFiles: ["a.go"], Name: "main界" }, "linked"],
  ] as const)
    for (const source of [executable, library])
      ledger.row(`${path.basename(source)}: ${JSON.stringify(answer)}`, () =>
        assert.deepEqual(classify(source, { ...answer } as never), {
          kind,
          moduleRoot: first,
        }),
      );
  for (const [answer, message] of [
    [
      { ...main, Error: { Err: "found packages main (a.go) and b (b.go)" } },
      /plugin "row" Go package selection failed: found packages main/,
    ],
    [
      { Error: { Err: "build constraints exclude all Go files" } },
      /build constraints exclude all Go files/,
    ],
    [{ Name: "main" }, /has no Go-selected production files: .*executable/],
    [
      { CgoFiles: [], GoFiles: [], Name: "plugin" },
      /has no Go-selected production files/,
    ],
    [{ GoFiles: ["a.go"] }, /has no Go-selected production files/],
  ] as const)
    ledger.row(`refused: ${JSON.stringify(answer)}`, () =>
      assert.throws(() => classify(executable, answer as never), message),
    );

  // 2. One batch over two modules.
  const batch = observe(
    { entry: plugin, executable: main, library: plugin },
    () =>
      NativeSourcePackages.ownPackages(
        [library, nested, executable].map((source) => ({
          source,
          label: path.basename(source),
        })),
        env,
        undefined,
        undefined,
        { overlays: [] },
      ),
  );
  assert.deepEqual(
    batch.value.map((observation) => observation.Name),
    ["plugin", "plugin", "main"],
  );
  assert.deepEqual(
    batch.lists.map(({ command, entries, manifest }) => [
      fs.realpathSync.native(command.binary),
      entries,
      manifest,
    ]),
    [
      [
        fs.realpathSync.native(tools.first),
        ["./library", "./executable"],
        "module example.com/first\n",
      ],
      [
        fs.realpathSync.native(tools.second),
        ["./entry"],
        "module example.com/second\n",
      ],
    ],
  );
  for (const { command, parsed } of batch.lists) {
    assert.deepEqual(command.args.slice(0, 6), [
      "list",
      "-trimpath",
      "-buildvcs=false",
      "-find",
      "-e",
      "-json=Dir,Name,GoFiles,CgoFiles,Error",
    ]);
    assert.ok(path.relative(root, command.cwd).startsWith(".."));
    assert.equal(command.env.GOFLAGS, "-tags=selected");
    assert.equal(command.env.GOOS, "plan9");
    assert.equal(command.env.GOWORK, "auto", "no ancestor workspace applies");
    // Go parses an overlay manifest per overlay, which dominated a launch.
    assert.deepEqual(
      parsed.map((file) => path.dirname(file)),
      [command.cwd],
      "only the module's own manifest is parsed",
    );
  }

  // 3. A nested transform source is proposed under the generic host's
  // manifests; a root or a check keeps its own.
  const propose = (source: string, stage?: "check") =>
    observe({ entry: plugin, first: main, ".": main }, () =>
      NativeSourcePackages.propose(
        [{ source, label: "proposal", ownModule: stage === "check" }],
        env,
        undefined,
        undefined,
        { overlays: [] },
      ),
    );
  for (const [source, stage, ownModule, manifest] of [
    [nested, undefined, false, generic],
    [nested, "check", true, "module example.com/second\n"],
    [first, undefined, true, "module example.com/first\n"],
  ] as const)
    ledger.row(`proposed: ${path.basename(source)} ${stage ?? ""}`, () => {
      const { lists, value } = propose(source, stage);
      assert.equal(value[0]!.ownModule, ownModule);
      assert.equal(lists.length, 1);
      assert.equal(lists[0]!.manifest, manifest);
    });
  const admit = (entry: string) =>
    observe({ linked: plugin }, () =>
      NativeSourcePackages.inspect({
        source: first,
        pluginName: "host",
        env,
        packages: [{ entry, name: "linked", source: nested }],
        readings: { overlays: [] },
      }),
    );
  const admitted = admit("./contrib/linked");
  assert.equal(admitted.lists[0]!.manifest, "module example.com/first\n");
  assert.equal(
    NativeSourcePackages.kind(admitted.value[0]!, "linked", "linked"),
    "linked",
  );
  assert.throws(
    () => NativeSourcePackages.kind(admitted.value[0]!, "own", "executable"),
    /ownership disagrees with its proposal: selected linked, expected executable/,
  );
  assert.throws(() => admit("./library"), /selection target already exists/);
  assert.throws(() => admit("../outside"), /invalid package selection target/);
  assert.throws(() => admit("."), /invalid package selection target/);

  // 4. Kinds and binaries decide who may share a pass; labels never do.
  const host = (
    kind: "executable" | "linked",
    binary: string,
    stage: "check" | "transform" = "transform",
  ): ITtscLoadedNativePlugin => ({
    binary,
    config: { transform: "@ttsc/banner" },
    kind,
    name: "@ttsc/banner",
    source: binary,
    stage,
  });
  const named = (plugins: readonly ITtscLoadedNativePlugin[]): string =>
    plugins.map(({ kind, binary }) => `${kind} ${binary}`).join(", ");
  const [one, two] = [host("executable", "/one"), host("executable", "/two")];
  for (const [plugins, pass, refusal] of [
    [[], "emit", undefined],
    [[one], "source-to-source", undefined],
    [[one, host("executable", "/one")], "emit", undefined],
    [[host("linked", "/two"), one], "emit", undefined],
    [
      [one, two],
      "emit",
      "multiple compiler native backends cannot share one emit pass",
    ],
    [
      [one, two],
      "source-to-source",
      "multiple transform native backends cannot share one source-to-source pass",
    ],
    [
      [host("linked", "/two", "check"), one],
      "emit",
      "multiple compiler native backends cannot share one emit pass",
    ],
  ] as const)
    ledger.row(`${pass}: ${named(plugins)}`, () => {
      if (refusal === undefined) assertSharedHostCompatibility(plugins, pass);
      else
        assert.throws(() => assertSharedHostCompatibility(plugins, pass), {
          message: `ttsc: ${refusal}; compose transform libraries through one aggregate native host`,
        });
    });
  for (const [name, transform, label] of [
    ["chosen", "specifier", "chosen"],
    ["", "specifier", "specifier"],
    ["", "", "#7"],
  ] as const)
    ledger.row(`labelled ${label}`, () =>
      assert.equal(
        pluginLabel({ name, source: "/one" }, { transform }, 7),
        label,
      ),
    );
  ledger.throwIfFailed("native source classification");
}
