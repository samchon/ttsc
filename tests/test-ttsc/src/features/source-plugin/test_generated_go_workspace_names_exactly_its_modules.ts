import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SourcePluginWorkspace } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginWorkspace";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies the generated Go workspace holds the plugin, ttsc and the compiler
 * modules once each, from manifests that stood still while Go read them.
 *
 * Go takes a module from the first place that names it. A shim listed under
 * `use`, a compiler source left out of `replace`, or a manifest edited during
 * its reading builds the plugin against other code, and Go reports nothing.
 *
 * 1. Check workspace contents and manifest reads across an overlay edit.
 * 2. Refuse a plugin that replaces one of these modules, and a compiler source of
 *    another module.
 * 3. Edit the manifest, the settings and the tool while Go reads: refuse, then
 *    read again. Refuse a manifest that cannot be read.
 * 4. Refuse to copy a source into itself.
 *
 * @evidence contracts/testing.md#behavioral-verification The writer and materializer run over real directories. A supplied reader counts calls while forwarding them to the production reader. The next write must reject a new conflict.
 * @evidence contracts/testing.md#independent-expectations Each workspace is written out by hand from the go.work grammar: `use` for modules the build edits together, `replace` for those required at a version that does not exist.
 * @evidence contracts/testing.md#distinguishing-cases A foreign overlay against ttsc, bridge, facade and compiler modules; a plugin against ttsc's own module; an allowed against a refused replacement; a still manifest against three kinds of movement; a directory inside a source, whose name starts with two dots, against its neighbor.
 * @evidence contracts/testing.md#execution-ownership A unit in one temporary directory that starts no process. Sent arguments and failures of Go belong to `test_go_commands_are_sent_exactly_and_their_failures_named`.
 */
export function test_generated_go_workspace_names_exactly_its_modules(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-go-work-"));
  const TTSC = "github.com/samchon/ttsc/packages/ttsc";
  const COMPILER = "github.com/microsoft/TypeScript/tsc";
  const FACADE = "github.com/microsoft/typescript-go/shim/ast";
  const settings = path.join(root, "settings");
  TestProject.writeFiles(root, {
    "bare/bare.go": "package bare\n",
    "bridge/go.mod": `module ${COMPILER}/shim/core\n`,
    "compiler/go.mod": `module ${COMPILER}\n`,
    "facade/go.mod": `module ${FACADE}\n`,
    "foreign/go.mod": "module example.com/foreign\n",
    "own/go.mod": `module ${TTSC}\n\nreplace ${FACADE} => ./shim/ast\n`,
    "plugin/go.mod":
      "module example.com/plugin\n\nreplace example.com/kept => ../kept\n",
    settings: "",
    "ttsc/go.mod": `module ${TTSC}\n`,
  });
  const at = (name: string): string => path.join(root, name);
  const go = new AuthoredGoTool(at("sdk"));
  const env: NodeJS.ProcessEnv = { GOENV: settings, PATH: at("bin") };
  const write = (
    source: string,
    overlays: readonly string[],
    compiler?: string,
    reader?: SourcePluginWorkspace.GoModReader,
  ): string => {
    go.run(() =>
      SourcePluginWorkspace.writeGoWork(
        at(source),
        overlays.map(at),
        go.binary,
        "layout",
        env,
        reader,
        compiler === undefined ? undefined : at(compiler),
        root,
      ),
    );
    return fs.readFileSync(path.join(at(source), "go.work"), "utf8");
  };
  const place = (name: string): string => at(name).split(path.sep).join("/");

  // 1. The order of the overlays does not decide the order of replacements.
  assert.equal(write("plugin", []), "use (\n\t.\n)");
  assert.equal(
    write("plugin", ["facade", "bridge", "foreign", "compiler", "ttsc"]),
    [
      "use (",
      "\t.",
      `\t${place("foreign")}`,
      `\t${place("ttsc")}`,
      ")",
      "",
      `replace ${TTSC} v0.0.0 => ${place("ttsc")}`,
      `replace ${COMPILER} => ${place("compiler")}`,
      `replace ${COMPILER}/shim/core => ${place("bridge")}`,
      `replace ${FACADE} => ${place("facade")}`,
      "",
    ].join("\n"),
  );

  // Validation, compiler admission and output must use the same readings.
  const reads: string[] = [];
  const manifests = SourcePluginWorkspace.createGoModReader(
    go.binary,
    "layout",
    env,
    undefined,
    undefined,
    root,
  );
  const plan = () =>
    write("plugin", ["foreign", "compiler", "ttsc"], "compiler", {
      read(dir) {
        reads.push(dir);
        return manifests.read(dir);
      },
    });
  const expected = ["plugin", "foreign", "compiler", "ttsc"].map(at).sort();
  assert.equal(
    plan(),
    [
      "use (",
      "\t.",
      `\t${place("foreign")}`,
      `\t${place("ttsc")}`,
      ")",
      "",
      `replace ${TTSC} v0.0.0 => ${place("ttsc")}`,
      `replace ${COMPILER} => ${place("compiler")}`,
      "",
    ].join("\n"),
  );
  assert.deepEqual(reads.sort(), expected, "one read per workspace manifest");
  reads.length = 0;
  const foreign = at("foreign/go.mod");
  fs.writeFileSync(foreign, "module example.com/kept\n");
  assert.throws(plan, /replaces ttsc-managed module "example\.com\/kept"/);
  assert.deepEqual(reads.sort(), expected);
  fs.writeFileSync(foreign, "module example.com/foreign\n");

  // ttsc's module is the source itself here, and may replace its own shims.
  assert.equal(
    write("own", ["ttsc", "facade", "foreign", "bare"]),
    [
      "use (",
      "\t.",
      `\t${place("foreign")}`,
      ")",
      "",
      `replace ${FACADE} => ${place("facade")}`,
      "",
    ].join("\n"),
  );

  // 2. The compiler source must be the module the bridges compile against.
  write("plugin", ["compiler"], "compiler");
  for (const [source, declared] of [
    ["foreign", /declares module "example\.com\/foreign"/],
    ["bare", /has no go\.mod declaring a module/],
  ] as const)
    assert.throws(() => write("plugin", [source], source), declared);
  const manifest = path.join(at("plugin"), "go.mod");
  const original = fs.readFileSync(manifest, "utf8");
  for (const module of [TTSC, COMPILER, FACADE, "example.com/foreign"]) {
    fs.writeFileSync(manifest, `${original}replace ${module} => ../other\n`);
    assert.throws(
      () => write("plugin", ["foreign"]),
      new RegExp(
        `plugin "layout" go\\.mod replaces ttsc-managed module "${module}"`,
      ),
    );
  }
  write("plugin", []);

  // 3. Go's answer describes one state of its inputs, or is not used.
  const renamed = original.replace("example.com/plugin", "example.com/renamed");
  for (const [moved, message, change] of [
    [
      "manifest",
      /go\.mod changed while Go was reading/,
      () => fs.writeFileSync(manifest, renamed),
    ],
    [
      "settings",
      /Go tool or environment changed while reading/,
      () => fs.appendFileSync(settings, "GOFLAGS=-tags=moved\n"),
    ],
    [
      "tool",
      /Go tool or environment changed while reading/,
      () => fs.appendFileSync(go.binary, " of another release"),
    ],
  ] as const) {
    fs.writeFileSync(manifest, original);
    const reader = SourcePluginWorkspace.createGoModReader(
      go.binary,
      "moving",
      env,
      undefined,
      undefined,
      root,
    );
    const read = () => go.run(() => reader.read(at("plugin"))).modulePath;
    go.reply = ({ args }) => {
      if (args[0] === "mod") {
        go.reply = () => undefined;
        change();
      }
      return undefined;
    };
    assert.throws(read, message, moved);
    assert.equal(
      read(),
      moved === "manifest" ? "example.com/renamed" : "example.com/plugin",
      `${moved} is read again`,
    );
  }

  // A manifest that cannot be read is not a missing one.
  fs.mkdirSync(path.join(root, "unreadable", "go.mod"), { recursive: true });
  assert.throws(() => manifests.read(at("unreadable")), { code: "EISDIR" });
  assert.equal(manifests.read(at("bare")).modulePath, null);

  // 4. A copy inside its own source would grow without end.
  for (const target of ["foreign", "foreign/copy", "foreign/..copy"])
    assert.throws(
      () => SourcePluginWorkspace.materialize(at("foreign"), at(target)),
      /cannot copy plugin source into itself/,
      target,
    );
  SourcePluginWorkspace.materialize(at("foreign"), at("neighbor"));
  assert.equal(
    fs.readFileSync(path.join(at("neighbor"), "go.mod"), "utf8"),
    "module example.com/foreign\n",
  );
}
