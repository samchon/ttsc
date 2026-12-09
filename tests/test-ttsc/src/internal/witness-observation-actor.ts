import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { NativeSourcePackages } from "../../../../packages/ttsc/src/plugin/internal/source/NativeSourcePackages";
import { PluginContentIdentities } from "../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { SourceBuildCacheLayout } from "../../../../packages/ttsc/src/plugin/internal/source/SourceBuildCacheLayout";
import { SourcePluginAdmission } from "../../../../packages/ttsc/src/plugin/internal/source/SourcePluginAdmission";
import { buildSourcePlugin } from "../../../../packages/ttsc/src/plugin/internal/source/buildSourcePlugin";

// The named source unit owns this actual selection. Each selection opens a new
// identity store, as each process of a real run does, and the product's own
// trace reports how many native observations its witness checks took.
const root = process.argv[2]!;
const trace = process.env.TTSC_E2E_TRACE!;
const plugin = path.join(root, "plugin");
const goenv = path.join(root, "goenv");
const cache = path.join(root, "cache");
const answers = path.join(cache, SourceBuildCacheLayout.ANSWER_CACHE_DIRNAME);

fs.mkdirSync(plugin, { recursive: true });
fs.writeFileSync(
  path.join(plugin, "go.mod"),
  "module example.com/plugin\n\ngo 1.24\n",
);
fs.writeFileSync(
  path.join(plugin, "main.go"),
  "package main\n\nfunc main() {}\n",
);
fs.writeFileSync(
  path.join(plugin, "tagged.go"),
  "//go:build selection\n\npackage main\n",
);
fs.writeFileSync(goenv, "");
const past = new Date(Date.now() - 3_600_000);
for (const file of [
  ...fs.readdirSync(plugin).map((name) => path.join(plugin, name)),
  goenv,
])
  fs.utimesSync(file, past, past);

const env = SidecarEnvironment.merge(process.env);
// Ambient Go settings would replace the environment file this unit edits, and
// a local toolchain setting would skip the generated workspace.
for (const name of [
  "GOFLAGS",
  "GOTOOLCHAIN",
  SourcePluginAdmission.COMPILER_SOURCE_ENV,
])
  SidecarEnvironment.write(env, name, undefined);
SidecarEnvironment.write(env, "GOENV", goenv);

const select = (): NativeSourcePackages.Package => {
  const store = PluginContentIdentities.open({
    projectRoot: root,
    cacheDir: cache,
    env,
  });
  assert.ok(store);
  return NativeSourcePackages.ownPackages(
    [{ source: plugin, label: "plugin" }],
    env,
    undefined,
    store,
    // A load's readings, as loadProjectPlugins passes them.
    { environments: new Map(), sources: new Map(), witnesses: new Map() },
    root,
  )[0]!;
};
/** Every recorded answer file and its parsed record. */
const records = (): [string, { kind?: string; value?: unknown }][] =>
  fs
    .readdirSync(answers)
    .filter((name) => name.endsWith(".json"))
    .map((name) => path.join(answers, name))
    .map((file) => [file, JSON.parse(fs.readFileSync(file, "utf8"))]);
/** Every held witness check the product traced so far, in order. */
const checks = (): { observation?: string; observed: number }[] =>
  fs
    .readdirSync(trace)
    .filter((name) => name.endsWith(".jsonl"))
    .flatMap((name) =>
      fs
        .readFileSync(path.join(trace, name), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    )
    .filter(
      (row) => row.data?.phase === "plugin-build-environment-witness-held",
    )
    .map((row) => row.data);
const observed = (): number =>
  checks().reduce((sum, check) => sum + check.observed, 0);
// 1. A cold selection runs Go and records the reading, workspace and answer.
const cold = select();
const [file, selection] = records().find(
  ([, record]) => record.kind === "go-package-selection",
)!;
(selection.value as { Name: string }[])[0]!.Name = "recorded";
fs.writeFileSync(file, JSON.stringify(selection));

// 2. A warm selection answers from the records, observing each input the
//    records it consults witness once.
const keys = new Set(
  records().flatMap(([, record]) => {
    const witness = (record.value as { witness?: unknown } | null)?.witness;
    return Array.isArray(witness)
      ? (witness as [string, string][])
          .map(([key]) => key)
          .filter((key) => key !== "\0requires-toolchain-probe")
      : [];
  }),
);
const before = observed();
const warm = select();
const warmObserved = observed() - before;

// 3. Build the plugin, then build it again from the plugin cache: the checks
//    after the key's last reading share their native observations.
const build = (): string =>
  buildSourcePlugin({
    baseDir: root,
    cacheDir: cache,
    env,
    overlayDirs: [],
    pluginName: "plugin",
    quiet: true,
    source: plugin,
    ttscVersion: "unit",
    tsgoVersion: "unit",
  });
const binary = build();
const start = checks().length;
assert.equal(build(), binary);
const rebuilt = Object.fromEntries(
  checks()
    .slice(start)
    .filter((check) => check.observation !== undefined)
    .map((check) => [check.observation, check.observed]),
);

// 4. An edit of a witnessed input between selections reads Go again.
fs.writeFileSync(goenv, "GOFLAGS=-tags=selection\n");
const edited = select();

console.log(
  JSON.stringify({
    cold: { name: cold.Name, files: cold.GoFiles },
    warm: { name: warm.Name, observed: warmObserved, keys: keys.size },
    rebuilt,
    edited: { name: edited.Name, files: edited.GoFiles },
  }),
);
