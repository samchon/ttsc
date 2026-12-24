import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { TrustedNodeOptions } from "../../../../../packages/ttsc/src/internal/TrustedNodeOptions";
import { TrustedPreloadGraph } from "../../../../../packages/ttsc/src/internal/TrustedPreloadGraph";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies which `NODE_OPTIONS` let the runtime, descriptor and capability
 * caches keep an answer, and that Node's own rules split them.
 *
 * All three caches ask `TrustedNodeOptions.key`. A startup file runs before
 * ttsc's recorder and a resolution option changes what a recorded path means,
 * so both refuse, while a heap size that every launch of a machine carries must
 * not turn the caches off (samchon/ttsc#2290).
 *
 * 1. Split empty, spaced, quoted and malformed text as Node's
 *    `ParseNodeOptionsEnvVar` does.
 * 2. Key options that load no code by their text without a trust list, also before
 *    a token that ends Node's reading, and refuse them once a child reports a
 *    startup module.
 * 3. Refuse every option that loads code, changes resolution, is unknown or is
 *    incomplete, although a trust list is present.
 * 4. Key trusted preloads by their observed module graph, for each way to name
 *    one, and refuse a graph, trust list or search context that does not
 *    match.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the parser and the shared key function with real preload files and asserts exact tokens, keys and refusals.
 * @evidence contracts/testing.md#independent-expectations Tokens follow ParseNodeOptionsEnvVar in Node's src/node_options.cc (v22.15.0 and v24.0.0) and end where OptionsParser::Parse in src/node_options-inl.h ends, and each option is accepted or refused by what Node documents it to do, not by reading the list under test.
 * @evidence contracts/testing.md#distinguishing-cases Covers quoting, escapes, two values of one option, both name spellings, a missing and a detached value, loader and resolution options, untrusted, missing, unloaded and glob-listed preloads, edited bytes, an added child, a foreign working directory, NODE_PATH, home and runtime.
 * @evidence contracts/testing.md#execution-ownership Unit test over one owned temp folder and a supplied module cache; it starts no process.
 */
export function test_trustednodeoptions_parses_node_options_env_rules(): void {
  for (const [text, tokens] of [
    ["", []],
    ["   ", []],
    ["--require=/a.cjs  -r /b.cjs ", ["--require=/a.cjs", "-r", "/b.cjs"]],
    // Only a space separates.
    ["--require=/a.cjs\t-r\n/b.cjs", ["--require=/a.cjs\t-r\n/b.cjs"]],
    [
      '--require "/path with spaces/port zero.cjs"',
      ["--require", "/path with spaces/port zero.cjs"],
    ],
    [
      '--require="/path with \\"q\\" and \\\\s/p.cjs"',
      ['--require=/path with "q" and \\s/p.cjs'],
    ],
    [
      "-r C:\\Users\\dev\\port-zero.cjs",
      ["-r", "C:\\Users\\dev\\port-zero.cjs"],
    ],
    ["-r 'port-zero.cjs'", ["-r", "'port-zero.cjs'"]],
    ['--require ""', ["--require"]],
    ['--require=""', ["--require="]],
    ['--require "/unterminated', null],
    ['--require "/trailing\\', null],
  ] as const)
    assert.deepEqual(TrustedPreloadGraph.parse(text), tokens, text);

  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-node-options-"),
  );
  const write = (name: string, text: string): string => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return fs.realpathSync.native(file);
  };
  const preload = write("preload.cjs", 'require("./helper");\n');
  const helper = write("helper.js", "module.exports = 1;\n");
  const added = write("added.js", "module.exports = 2;\n");
  const packaged = write("node_modules/pkg/index.js", "module.exports = 3;\n");
  const loader = write("loader.mjs", "export {};\n");
  const missing = path.join(root, "missing.cjs");

  const moduleOf = (file: string): NodeJS.Module =>
    ({ children: [], filename: file, id: file }) as unknown as NodeJS.Module;
  const preloadModule = moduleOf(preload);
  const helperModule = moduleOf(helper);
  // A builtin child has no file to prove, and modules may require each other.
  preloadModule.children.push(moduleOf("node:net"), helperModule);
  helperModule.children.push(preloadModule);
  const cache: NodeJS.Dict<NodeJS.Module> = {
    [packaged]: moduleOf(packaged),
    [preload]: preloadModule,
  };
  const trusted = [loader, missing, packaged, preload].join(path.delimiter);
  const key = (
    options: string | undefined,
    changes: Partial<Parameters<typeof TrustedNodeOptions.key>[0]> = {},
  ): string | null =>
    TrustedNodeOptions.key({
      cache,
      cwd: root,
      ...changes,
      env: SidecarEnvironment.merge(process.env, {
        NODE_OPTIONS: options,
        TTSC_CACHE_TRUSTED_PRELOADS: trusted,
        ...changes.env,
      }),
    });

  for (const empty of [undefined, "", "   "]) assert.equal(key(empty), "");
  assert.equal(key("", { expectedPreloadGraph: [preload] }), null);

  const inert = [
    "--disable-warning=ExperimentalWarning",
    "--dns-result-order=ipv4first",
    "--enable-source-maps",
    "--experimental-vm-modules --stack-trace-limit=50",
    "--expose-gc",
    "--max-http-header-size=65536",
    "--max-old-space-size=4096",
    "--max-old-space-size=8192",
    "--max_old_space_size=8192",
    "--max-semi-space-size=64 --no-deprecation",
    "--no-warnings",
    "--openssl-legacy-provider",
    "--trace-uncaught --trace-warnings --trace-deprecation",
    // Node ends at the first token that is no option.
    "--no-warnings \n",
    "\t --no-warnings",
    "--no-warnings - --import ./loader.mjs",
    "--no-warnings text --require ./missing.cjs",
  ];
  const untrusting = { TTSC_CACHE_TRUSTED_PRELOADS: undefined };
  const inertKeys = inert.map((options) => key(options, { env: untrusting }));
  for (const [index, options] of inert.entries()) {
    assert.ok(inertKeys[index], `${options} must keep the caches on`);
    assert.equal(
      key(options, { env: untrusting, expectedPreloadGraph: [] }),
      inertKeys[index],
      options,
    );
    assert.equal(
      key(options, { env: untrusting, expectedPreloadGraph: [preload] }),
      null,
      `${options} names no preload, so a reported one is unexplained`,
    );
  }
  assert.equal(new Set(inertKeys).size, inert.length);

  for (const options of [
    `--import=${pathToFileURL(loader).href}`,
    "--import ./loader.mjs",
    "--loader ./loader.mjs",
    "--conditions=development",
    "-C development",
    "--preserve-symlinks",
    "--inspect",
    "--unknown-option",
    "--max-old-space-size",
    "--max-old-space-size=",
    "--max-old-space-size 8192",
    "--no-warnings=1",
    // Without a space the line break belongs to the option.
    "--no-warnings\n",
    "--no-warnings\t--expose-gc",
    '"--no-warnings',
    "--require",
    "--require=",
    "--require=fs",
    `--require=${JSON.stringify(missing)}`,
    `--require=${JSON.stringify(helper)}`,
    `--require=${JSON.stringify(preload)} --require=${JSON.stringify(helper)}`,
    `--require=${JSON.stringify(preload)} --import ./loader.mjs`,
  ])
    assert.equal(key(options), null, `${options} must refuse`);

  const required = `--require=${JSON.stringify(preload)}`;
  const accepted = [
    required,
    `-r ${JSON.stringify(preload)}`,
    "--require ./preload.cjs",
    "-r pkg",
    `--no-warnings ${required} --max-old-space-size=4096`,
  ].map((options) => key(options));
  assert.ok(accepted.every(Boolean), JSON.stringify(accepted));
  assert.equal(new Set(accepted).size, accepted.length);

  const original = key(required)!;
  assert.equal(
    key(required, { expectedPreloadGraph: [helper, preload].sort() }),
    original,
  );
  const home = process.platform === "win32" ? "USERPROFILE" : "HOME";
  for (const [reason, changes] of [
    ["a child that loaded less", { expectedPreloadGraph: [preload] }],
    [
      "a child that loaded another file",
      { expectedPreloadGraph: [added, preload].sort() },
    ],
    ["no trust list", { env: untrusting }],
    [
      "a pattern in place of a path",
      { env: { TTSC_CACHE_TRUSTED_PRELOADS: path.join(root, "*.cjs") } },
    ],
    ["a preload this process never loaded", { cache: {} }],
    ["another search path", { env: { NODE_PATH: path.join(root, "other") } }],
    ["a search path below the working directory", { env: { NODE_PATH: "x" } }],
    ["another home folder", { env: { [home]: path.join(root, "home") } }],
    ["another runtime", { runtime: path.join(root, "node") }],
  ] as const)
    assert.equal(key(required, changes), null, `${reason} must refuse`);

  // Whatever the graph is proven by selects another answer once it moves.
  const moved = [original, key(required, { cwd: path.dirname(root) })];
  write("helper.js", "module.exports = 10;\n");
  moved.push(key(required));
  write("preload.cjs", 'require("./helper.js");\n');
  moved.push(key(required));
  helperModule.children.push(moduleOf(added));
  moved.push(key(required));
  assert.ok(moved.every(Boolean), JSON.stringify(moved));
  assert.equal(new Set(moved).size, moved.length);
  fs.rmSync(added);
  assert.equal(key(required), null, "an unreadable child must refuse");
}
