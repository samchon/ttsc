import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import { createAliasPaths } from "../../../../../packages/unplugin/src/core/transform/alias/createAliasPaths";
import { createTransformTsconfig } from "../../../../../packages/unplugin/src/core/transform/tsconfig/createTransformTsconfig";
import { readTransformTsconfigState } from "../../../../../packages/unplugin/src/core/transform/tsconfig/readTransformTsconfigState";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies generated configuration preserves path anchors and plugin payloads.
 *
 * The real materializer writes a native scratch wrapper, read independently as
 * JSON. This tests configuration preparation, not native plugin execution or
 * compiler diagnostics. Literal protocol paths use native path.join anchors and
 * forward-slash encoding independently of the production alias readers.
 *
 * 1. Read a config that inherits from a file, and one that inherits from a
 *    package.
 * 2. Generate the config with aliases and inline plugins, and assert its paths,
 *    its plugin entries and the untouched entries of the caller.
 * 3. Generate without options, with top-level plugins, and with both channels, and
 *    assert that only inline options cause a file.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls readTransformTsconfigState/createAliasPaths/createTransformTsconfig/resolveOptions over real JSONC and package-manifest presets. Actual wrapper JSON must extend the selected config, preserve inherited and inline mappings, add absolute bundler exact/subtree mappings, avoid invented baseUrl and anchor plugin config/configFile/transform paths at the project rather than scratch.
 * @evidence contracts/testing.md#independent-expectations Literal inherited #lib/#preset, inline #inline and bundler @lib mappings identify expected addresses. Authored prefix/upper/suffix entries and untouched payload fields fix order and preservation independently; expected values never call the materializer, paths reader or normalization under test. File extends keep authored lexical anchors; package-preset anchors use independently observed Node realpath spelling, preserving Windows short-name semantics.
 * @evidence contracts/testing.md#distinguishing-cases JSONC inheritance and package.json tsconfig selection contrast with an unchanged no-overlay config. Relative path-typed plugin fields contrast with opaque payload and package specifiers; top-level ordered plugin options contrast with inline compilerOptions plugins. Top-level-only caller props keep the original config; combined caller props materialize only the normalized inline list and leave the separate native override channel unchanged.
 * @evidence contracts/testing.md#execution-ownership One discoverable source unit owns these actual filesystem/configuration operations in process. It installs nothing and starts no compiler, Go peer, plugin binary or host. Native type errors, banner output, plugin execution order and forwarded configFile evidence remain E2E producer/consumer connections; JSON preparation is not their certificate.
 */
export function test_generated_tsconfig_preserves_alias_and_plugin_option_boundaries(): void {
  const ledger = new TestFailureLedger();
  for (const preset of [false, true]) {
    const name = preset ? "a package preset" : "a file preset";
    const project = createPresetProject(preset);
    ledger.row(`${name}: the generated config`, () => assertOverlay(project));
    ledger.row(`${name}: the two plugin channels`, () =>
      assertPluginChannels(project),
    );
  }
  ledger.throwIfFailed("the generated config");
}

/** Path-typed fields beside a payload that only looks like one. */
const inlinePlugins = () => [
  {
    transform: "./plugin.cjs",
    name: "fixture",
    config: "./fixture.config.json",
    configFile: "./config/banner.config.json",
    operation: "kept-operation",
    path: "./opaque-payload",
    prefix: "a:",
  },
  { transform: "package-plugin", name: "package" },
];

/** The same entries as a config outside the project has to spell them. */
const anchoredPlugins = (root: string) => [
  {
    transform: path.join(root, "plugin.cjs"),
    name: "fixture",
    config: path.join(root, "fixture.config.json"),
    configFile: path.join(root, "config", "banner.config.json"),
    operation: "kept-operation",
    path: "./opaque-payload",
    prefix: "a:",
  },
  { transform: "package-plugin", name: "package" },
];

const slash = (file: string): string => file.replace(/\\/g, "/");

/** A project whose base config lies in it, or in an installed package. */
const createPresetProject = (preset: boolean) => {
  const root = TestProject.tmpdir("ttsc-config-policy-unit-");
  const directory = preset
    ? path.join(root, "node_modules", "example-preset")
    : root;
  const inheritedKey = preset ? "#preset/*" : "#lib/*";
  TestProject.writeFiles(root, {
    "src/main.ts": "export const kept = 1;\n",
    "plugin.cjs": "module.exports = () => {};\n",
    "config/banner.config.json": '{"ok":true}',
    "fixture.config.json": '{"ok":true}',
    "tsconfig.json": JSON.stringify({
      compilerOptions: { plugins: [] },
      extends: preset ? "example-preset" : "./base.json",
      include: ["src"],
    }),
  });
  TestProject.writeFiles(directory, {
    "base.json": `{
// inherited JSONC mapping
"compilerOptions":{"paths":{"${inheritedKey}":["./types/*"]}},
}
`,
    ...(preset
      ? {
          "package.json": JSON.stringify({
            name: "example-preset",
            version: "1.0.0",
            tsconfig: ".\\base.json",
          }),
        }
      : {}),
  });
  // File extends retain their lexical anchor; Node package lookup resolves
  // the installed preset physically, independently observed before the read.
  const inheritedDirectory = preset ? fs.realpathSync(directory) : directory;
  return {
    inheritedPaths: {
      [inheritedKey]: [slash(path.join(inheritedDirectory, "types", "*"))],
    },
    root,
    scratch: TestProject.tmpdir("ttsc-config-policy-scratch-"),
    tsconfig: path.join(root, "tsconfig.json"),
  };
};

/** Generate a config by its options, and return its path. */
const generate = (
  project: ReturnType<typeof createPresetProject>,
  options: Omit<Parameters<typeof createTransformTsconfig>[0], "tsconfig">,
): string =>
  createTransformTsconfig(
    { ...options, tsconfig: project.tsconfig },
    project.scratch,
    readTransformTsconfigState(project.tsconfig, true, project.root),
    { configDir: project.root, tsconfig: project.tsconfig },
  ).path;

const assertOverlay = (
  project: ReturnType<typeof createPresetProject>,
): void => {
  const { inheritedPaths, root, scratch, tsconfig } = project;
  assert.deepEqual(
    readTransformTsconfigState(tsconfig, true, root).effectivePaths,
    inheritedPaths,
  );
  const target = path.join(root, "src", "modules");
  const aliasPaths = createAliasPaths({ "@lib": target });
  assert.deepEqual(aliasPaths, {
    "@lib": [slash(target)],
    "@lib/*": [slash(path.join(target, "*"))],
  });
  const plugins = inlinePlugins();
  const generated = generate(project, {
    aliasPaths,
    compilerOptions: { paths: { "#inline/*": ["./inline/*"] }, plugins },
  });
  assert.equal(generated, path.join(scratch, "tsconfig.json"));
  const wrapper = JSON.parse(fs.readFileSync(generated, "utf8"));
  assert.equal(wrapper.extends, slash(tsconfig));
  assert.equal(Object.hasOwn(wrapper.compilerOptions, "baseUrl"), false);
  assert.deepEqual(wrapper.compilerOptions.paths, {
    ...inheritedPaths,
    "#inline/*": [slash(path.join(root, "inline", "*"))],
    "@lib": [slash(target)],
    "@lib/*": [slash(path.join(target, "*"))],
  });
  assert.deepEqual(wrapper.compilerOptions.plugins, anchoredPlugins(root));
  assert.deepEqual(plugins, inlinePlugins(), "the caller's entries stay");
  assert.equal(
    generate(project, { aliasPaths: {}, compilerOptions: {} }),
    tsconfig,
    "nothing to add needs no file",
  );
};

/**
 * Capture passes these two channels separately: `compilerOptions` into the
 * generated config and top-level plugins directly into the compiler.
 */
const assertPluginChannels = (
  project: ReturnType<typeof createPresetProject>,
): void => {
  const { root, scratch, tsconfig } = project;
  const topLevel = () => [
    { transform: "./plugin.cjs", name: "prefix", prefix: "a:" },
    { transform: "./plugin.cjs", name: "upper" },
    { transform: "./plugin.cjs", name: "suffix", suffix: ":z" },
  ];
  const ordered = topLevel();
  const plugins = inlinePlugins();

  const inline = resolveOptions({ compilerOptions: { plugins } });
  assert.equal(inline.plugins, undefined);
  assert.equal(inline.compilerOptions.plugins, plugins);

  const alone = resolveOptions({ plugins: ordered });
  assert.equal(alone.plugins, ordered);
  assert.equal(
    generate(project, { ...alone, aliasPaths: {} }),
    tsconfig,
    "top-level plugins alone need no file",
  );

  const both = resolveOptions({
    compilerOptions: { plugins },
    plugins: ordered,
  });
  const generated = generate(project, { ...both, aliasPaths: {} });
  assert.equal(generated, path.join(scratch, "tsconfig.json"));
  assert.deepEqual(
    JSON.parse(fs.readFileSync(generated, "utf8")).compilerOptions.plugins,
    anchoredPlugins(root),
    "the file holds the inline plugins alone",
  );
  assert.equal(both.plugins, ordered);
  assert.deepEqual(ordered, topLevel(), "the other channel stays");
  assert.deepEqual(plugins, inlinePlugins(), "the caller's entries stay");
};
