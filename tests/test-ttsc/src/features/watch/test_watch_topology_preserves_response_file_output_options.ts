import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { type WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a watch passes over the outputs a response file's options select,
 * and reports every other declared input, through actual watch callbacks.
 *
 * A response file (`@flags.rsp`) can move `outDir`, toggle emit, add
 * declarations, maps and build info, or select another project. An output
 * reported as a changed input rebuilds after every build, and an input taken
 * for an output is never rebuilt for, so the watch must read the options as the
 * compiler expands them, in order, with each frame's own directory.
 *
 * 1. For each option profile, declare a product and a data twin and edit each,
 *    then a source: assert only the data twin reports a project change, and the
 *    source a compiler change.
 * 2. In the first profile, edit the response file: assert a config change and that
 *    the former product reports as data; delete it, then change it while a
 *    listing reads it: assert each refresh fails.
 * 3. Select another project and its reference through the response file: assert
 *    each keeps its own outputs, and after reselecting the root that the former
 *    products report as data while the root's product stays quiet.
 * 4. Change the positional JSX suffix, suppress emit and switch projects.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual source WatchTopology reads real configs and response files, then admits data callbacks and suppresses independently named products through its public project-input boundary. Edits, deletion and repair exercise response reload ownership.
 * @evidence contracts/testing.md#independent-expectations Literal path/report pairs follow final ordered compiler assignments and the configured controls; neither topology output inference nor private state generates an expected result.
 * @evidence contracts/testing.md#distinguishing-cases Moving outDir, noEmit true/false/null, declarations/maps, incremental/build-info paths, JSX defaults and resets, inline-map suppression, literal @ scalar operands, nested/repeated frames, UTF encodings and final direct overrides distinguish expanded options from top-level token projection. A compiler-source overlap remains a genuine input. Response-selected project and reference configs keep their own products, then a same-session selector edit admits the former product as data. The positional launcher keeps the configured destination when a response changes JSX and supplies a private output directory. Only the copied suffix stays quiet. A check or declaration-only request leaves both suffixes observable. Reselecting the project restores the former copy as data.
 * @evidence contracts/testing.md#execution-ownership One tracked temporary project owns real bytes and recorded source-adapter subscriptions. The explicit membership callback asserts the original unexpanded request. finally closes every supplied handle; TestProject removes the allocation at process exit. Actual native emit, watcher transport and compiler processes remain E2E responsibilities.
 */
export async function test_watch_topology_preserves_response_file_output_options(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-response-options-"),
  );
  const source = path.join(root, "view.tsx");
  const response = path.join(root, "flags.rsp");
  const nested = path.join(root, "nested", "inner.rsp");
  const failures: Error[] = [];
  const directories = [
    "configured",
    "selected",
    "final",
    "types",
    "types/src",
    "nested",
    "src",
    "@literal",
  ];
  for (const directory of directories) {
    const location = path.join(root, directory);
    fs.mkdirSync(location);
    fs.writeFileSync(path.join(location, "CaseProof.txt"), "case evidence");
  }
  fs.writeFileSync(source, "export const view = 1;\n");
  // Keep each fixture directory nonempty. On Windows the identity resolver can
  // then observe alternate-name case behavior without launching fsutil. Check
  // the real ancestor chain as well before any topology transaction starts.
  if (process.platform === "win32") {
    const proofDirectories = new Set(
      directories.map((name) => path.join(root, name)),
    );
    let ancestor = root;
    while (true) {
      proofDirectories.add(ancestor);
      const parent = path.dirname(ancestor);
      if (parent === ancestor) break;
      ancestor = parent;
    }
    for (const directory of proofDirectories) {
      assert.ok(
        fs.readdirSync(directory).some((name) => {
          const alternate = name.replace(/[a-zA-Z]/, (letter) =>
            letter === letter.toLowerCase()
              ? letter.toUpperCase()
              : letter.toLowerCase(),
          );
          if (alternate === name) return false;
          try {
            fs.realpathSync.native(path.join(directory, name));
            fs.realpathSync.native(path.join(directory, alternate));
            return true;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT")
              return false;
            return fs.existsSync(path.join(directory, name));
          }
        }),
        `fixture has no read-only case witness: ${directory}`,
      );
    }
  }
  const profiles: {
    name: string;
    text: string;
    after?: string[];
    config?: Record<string, unknown>;
    emit?: boolean;
    /** The Program's files, the first of which is edited; `view.tsx` alone. */
    members?: readonly string[];
    positional?: readonly string[];
    encoding?: "utf8-bom" | "utf16le" | "utf16be";
    expected: readonly (readonly [string, boolean])[];
  }[] = [
    {
      name: "moved outDir",
      text: "--outDir selected",
      expected: [
        ["configured/data.md", true],
        ["selected/data.md", false],
      ],
    },
    {
      name: "later direct assignment",
      text: "--outDir selected",
      after: ["--outDir", "final"],
      expected: [
        ["selected/data.md", true],
        ["final/data.md", false],
      ],
    },
    {
      name: "noEmit overrides wrapper emit",
      text: "--noEmit",
      emit: true,
      expected: [
        ["configured/view.js", true],
        ["configured/view.d.ts", true],
      ],
    },
    {
      name: "false overrides wrapper noEmit",
      text: "--noEmit false",
      config: { outDir: null },
      emit: false,
      expected: [
        ["view.jsx", false],
        ["view.js", true],
      ],
    },
    {
      name: "null clears configured noEmit",
      text: "--noEmit null",
      config: { noEmit: true, outDir: null },
      expected: [
        ["view.jsx", false],
        ["view.js", true],
      ],
    },
    {
      name: "declaration-only and maps",
      text: "--declaration --emitDeclarationOnly --declarationDir types --declarationMap",
      expected: [
        ["types/view.d.ts", false],
        ["types/view.d.ts.map", false],
        ["configured/view.js", true],
      ],
    },
    {
      name: "incremental build-info",
      text: "--incremental --tsBuildInfoFile selected/state.tsbuildinfo --noEmit",
      expected: [
        ["selected/state.tsbuildinfo", false],
        ["selected/other.tsbuildinfo", true],
      ],
    },
    {
      name: "JSX and source map",
      text: "--jsx react --sourceMap",
      config: { outDir: null },
      expected: [
        ["view.js", false],
        ["view.js.map", false],
        ["view.jsx", true],
      ],
    },
    {
      name: "inline map removes separate product",
      text: "--jsx react --sourceMap --inlineSourceMap",
      config: { outDir: null },
      expected: [
        ["view.js", false],
        ["view.js.map", true],
      ],
    },
    {
      name: "false map reset",
      text: "--jsx react --sourceMap false",
      config: { sourceMap: true, outDir: null },
      expected: [
        ["view.js", false],
        ["view.js.map", true],
      ],
    },
    ...["null", '""'].map((value) => ({
      name: `JSX reset ${value}`,
      text: `--jsx ${value}`,
      config: { outDir: null },
      expected: [
        ["view.js", false],
        ["view.jsx", true],
      ] as const,
    })),
    {
      name: "path reset",
      text: "--outDir null --jsx react",
      expected: [
        ["view.js", false],
        ["configured/view.js", true],
      ],
    },
    {
      name: "literal @ operand",
      text: "--outDir @literal",
      expected: [
        ["@literal/data.md", false],
        ["configured/data.md", true],
      ],
    },
    {
      name: "output root overlaps real inputs",
      text: "--outDir .",
      expected: [["data.md", true]],
    },
    {
      name: "composite and default build-info",
      text: "--declarationMap",
      config: { composite: true },
      expected: [
        ["input.md", true],
        ["configured/view.d.ts", false],
        ["configured/view.d.ts.map", false],
        ["configured/tsconfig.tsbuildinfo", false],
      ],
    },
    ...(["utf8-bom", "utf16le", "utf16be"] as const).map((encoding) => ({
      name: encoding,
      text: "--outDir selected",
      encoding,
      expected: [
        ["selected/data.md", false],
        ["configured/data.md", true],
      ] as const,
    })),
    {
      name: "nested frames retain native cwd",
      text: "@nested/inner.rsp @nested/inner.rsp",
      expected: [
        ["selected/data.md", false],
        ["configured/data.md", true],
      ],
    },
    {
      name: "positional copy uses the response suffix",
      text: "--outDir selected --jsx react",
      positional: ["view.tsx"],
      expected: [
        ["configured/view.js", false],
        ["configured/view.jsx", true],
        ["selected/view.js", true],
        ["configured/data.md", true],
      ],
    },
    {
      name: "positional noEmit leaves every copy path observable",
      text: "--outDir selected --jsx react --noEmit",
      positional: ["view.tsx"],
      expected: [
        ["configured/view.jsx", true],
        ["configured/view.js", true],
        ["selected/view.js", true],
        ["configured/data.md", true],
      ],
    },
    {
      name: "positional declarations stay private",
      text: "--declaration --emitDeclarationOnly",
      positional: ["view.tsx"],
      expected: [
        ["configured/view.jsx", true],
        ["configured/view.js", true],
        ["configured/view.d.ts", true],
      ],
    },
    {
      name: "positional wrapper noEmit remains copy authority",
      text: "--noEmit false",
      positional: ["view.tsx"],
      emit: false,
      expected: [["configured/view.jsx", true]],
    },
    {
      name: "a configured noEmit copies no positional file",
      text: "--strict",
      config: { noEmit: true },
      positional: ["view.tsx"],
      expected: [["configured/view.jsx", true]],
    },
    {
      name: "several positional files copy none",
      text: "--strict",
      members: ["view.tsx", "other.ts"],
      positional: ["view.tsx", "other.ts"],
      expected: [["configured/view.jsx", true]],
    },
    {
      name: "wrapper emit overrides what the config withholds",
      text: "--strict",
      config: {
        declaration: true,
        emitDeclarationOnly: true,
        noEmit: true,
        outDir: null,
      },
      emit: true,
      expected: [
        ["view.jsx", false],
        ["view.d.ts", false],
      ],
    },
    {
      name: "configured inline map",
      text: "--strict",
      config: { inlineSourceMap: true, outDir: null, sourceMap: true },
      expected: [
        ["view.jsx", false],
        ["view.jsx.map", true],
      ],
    },
    {
      name: "null clears every configured place",
      text: "--declarationDir null --rootDir null --tsBuildInfoFile null",
      config: {
        declaration: true,
        declarationDir: "types",
        incremental: true,
        outDir: ".",
        rootDir: "src",
        tsBuildInfoFile: "selected/state.tsbuildinfo",
      },
      members: ["src/main.ts"],
      expected: [
        ["src/main.js", false],
        ["main.js", true],
        ["src/main.d.ts", false],
        ["types/src/main.d.ts", true],
        ["tsconfig.tsbuildinfo", false],
        ["selected/state.tsbuildinfo", true],
      ],
    },
    {
      name: "default build-info follows the config's place below rootDir",
      text: "--strict",
      config: { incremental: true, rootDir: "src" },
      members: ["src/main.ts"],
      expected: [["tsconfig.tsbuildinfo", false]],
    },
    {
      name: "module formats beside their sources",
      text: "--strict",
      config: {
        allowJs: true,
        declaration: true,
        outDir: null,
        sourceMap: true,
      },
      members: ["mod.mts", "com.cts", "own.mjs", "old.cjs"],
      expected: [
        ["mod.mjs", false],
        ["mod.d.mts", false],
        ["com.cjs", false],
        ["com.d.cts", false],
        ["own.d.mts", false],
        ["old.d.cts", false],
        ["mod.js", true],
        // A script without `outDir` is no output of itself.
        ["own.mjs.map", true],
      ],
    },
    {
      // samchon/ttsc#2751
      name: "a JSON member is no copy of itself",
      text: "--strict",
      config: { outDir: "." },
      members: ["view.tsx", "data.json"],
      expected: [["data.json", true]],
    },
  ];
  for (const [index, profile] of profiles.entries()) {
    const fail = (name: string, cause: unknown): void => {
      failures.push(new Error(`${profile.name}: ${name}`, { cause }));
    };
    const changes: WatchInputChange[] = [];
    let changeResponseDuringRead = false;
    const observed = recordWatchers(watchDirectoryThroughFsWatch);
    const passthrough = ["@flags.rsp", ...(profile.after ?? [])];
    const names = profile.members ?? ["view.tsx"];
    const members = names.map((name) => path.join(root, name));
    const edited = members[0]!;
    const topology = new WatchTopology(
      {
        cwd: root,
        tsconfig: path.join(root, "tsconfig.json"),
        files: (profile.positional ?? []).map((name) => path.join(root, name)),
        emit: profile.emit,
        passthrough,
      },
      {
        onError: (location, error) => fail(location, error),
        onInputChange: (change) => changes.push(change),
        onTopologyChange: () => undefined,
      },
      observed.openDirectoryWatch,
      observed.openFileWatch,
      fs.readdirSync,
      (project, options) => {
        assert.equal(project.root, root);
        assert.deepEqual(options.passthrough, passthrough);
        if (changeResponseDuringRead)
          fs.writeFileSync(response, "--outDir final");
        return members;
      },
    );
    try {
      for (const member of members)
        fs.writeFileSync(member, "export const view = 1;\n");
      fs.writeFileSync(
        path.join(root, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            outDir: "configured",
            jsx: "preserve",
            ...profile.config,
          },
          files: names,
        }),
      );
      fs.writeFileSync(nested, "--outDir selected");
      const bytes = profile.encoding?.startsWith("utf16")
        ? Buffer.concat([
            Buffer.from([0xff, 0xfe]),
            Buffer.from(profile.text, "utf16le"),
          ])
        : Buffer.from(
            (profile.encoding === "utf8-bom" ? "\ufeff" : "") + profile.text,
          );
      if (profile.encoding === "utf16be") bytes.swap16();
      fs.writeFileSync(response, bytes);
      const targets = profile.expected.map(([name]) => path.join(root, name));
      for (const target of targets)
        fs.writeFileSync(target, `initial:${index}`);
      topology.refresh(false);
      topology.setProjectInputs({ root, files: targets, globs: [] });
      await topology.whenIdle();
      for (const [targetIndex, target] of targets.entries()) {
        try {
          const previous = changes.length;
          fs.writeFileSync(target, `changed:${index}:${targetIndex}`);
          deliverWatchEvent(observed.watchers, target, "change");
          await topology.whenIdle();
          assert.equal(
            changes
              .slice(previous)
              .some(
                (change) => change.kind === "project" && change.path === target,
              ),
            profile.expected[targetIndex]![1],
            profile.expected[targetIndex]![0],
          );
        } catch (cause) {
          fail(profile.expected[targetIndex]![0], cause);
        }
      }
      if (index === 0) {
        const previous = changes.length;
        fs.writeFileSync(response, "--outDir final");
        deliverWatchEvent(observed.watchers, response, "change");
        await topology.whenIdle();
        assert.ok(
          changes
            .slice(previous)
            .some(
              (change) => change.kind === "config" && change.path === response,
            ),
        );
        topology.refresh(false);
        topology.setProjectInputs({ root, files: targets, globs: [] });
        await topology.whenIdle();
        const beforeData = changes.length;
        fs.writeFileSync(targets[1]!, "now ordinary selected data");
        deliverWatchEvent(observed.watchers, targets[1]!, "change");
        await topology.whenIdle();
        assert.ok(
          changes
            .slice(beforeData)
            .some(
              (change) =>
                change.kind === "project" && change.path === targets[1],
            ),
        );
        fs.unlinkSync(response);
        assert.throws(() => topology.refresh(false), /ENOENT/);
        fs.writeFileSync(response, "--outDir selected");
        topology.refresh(false);
        changeResponseDuringRead = true;
        assert.throws(
          () => topology.refresh(false),
          /changed after project selection/,
        );
        changeResponseDuringRead = false;
        fs.writeFileSync(response, "--outDir selected");
        topology.refresh(false);
      }
      const beforeSource = changes.length;
      fs.writeFileSync(edited, `export const view = ${index + 2};\n`);
      deliverWatchEvent(observed.watchers, edited, "change");
      await topology.whenIdle();
      assert.ok(
        changes
          .slice(beforeSource)
          .some(
            (change) => change.kind === "compiler" && change.path === edited,
          ),
      );
    } catch (cause) {
      fail("setup or reload", cause);
    } finally {
      topology.close();
      assert.ok(observed.watchers.every((watcher) => watcher.active === false));
    }
  }
  // A response-selected root and each reference retain their own config/output
  // identity while all forwarded relative options retain the original cwd.
  const other = path.join(root, "other");
  const child = path.join(root, "child");
  for (const directory of [other, child]) {
    fs.mkdirSync(directory);
    fs.mkdirSync(path.join(directory, "products"));
    fs.writeFileSync(
      path.join(directory, "input.ts"),
      "export const value = 1;\n",
    );
    fs.writeFileSync(path.join(directory, "data.md"), "declared data");
    fs.writeFileSync(
      path.join(directory, "products", "data.md"),
      "product data",
    );
    fs.writeFileSync(
      path.join(directory, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { outDir: "products" },
        files: ["input.ts"],
        ...(directory === other ? { references: [{ path: "../child" }] } : {}),
      }),
    );
  }
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    '{"compilerOptions":{"outDir":"configured"},"files":["view.tsx"]}',
  );
  fs.writeFileSync(response, "--project other/tsconfig.json");
  const selectedChanges: WatchInputChange[] = [];
  const selectedWatchers = recordWatchers(watchDirectoryThroughFsWatch);
  const selectedTopology = new WatchTopology(
    { cwd: root, files: [], passthrough: ["@flags.rsp"] },
    {
      onError: (location, cause) =>
        failures.push(new Error(location, { cause })),
      onInputChange: (change) => selectedChanges.push(change),
      onTopologyChange: () => undefined,
    },
    selectedWatchers.openDirectoryWatch,
    selectedWatchers.openFileWatch,
    fs.readdirSync,
    (project, options) => {
      assert.ok([root, other, child].includes(project.root));
      assert.equal(options.compilerArgsCwd, root);
      assert.equal(options.pinCompilerProject, true);
      assert.deepEqual(options.passthrough, ["@flags.rsp"]);
      return [
        project.root === root ? source : path.join(project.root, "input.ts"),
      ];
    },
  );
  try {
    selectedTopology.refresh(false);
    const controls = [
      [path.join(root, "configured/data.md"), true],
      [path.join(other, "data.md"), true],
      [path.join(other, "products/data.md"), false],
      [path.join(child, "data.md"), true],
      [path.join(child, "products/data.md"), false],
    ] as const;
    selectedTopology.setProjectInputs({
      root,
      files: controls.map(([file]) => file),
      globs: [],
    });
    await selectedTopology.whenIdle();
    for (const [file, expected] of controls) {
      try {
        const before = selectedChanges.length;
        fs.appendFileSync(file, "changed");
        deliverWatchEvent(selectedWatchers.watchers, file, "change");
        await selectedTopology.whenIdle();
        assert.equal(
          selectedChanges
            .slice(before)
            .some(
              (change) => change.kind === "project" && change.path === file,
            ),
          expected,
          file,
        );
      } catch (cause) {
        failures.push(
          new Error("response-selected project/ref callback " + file, {
            cause,
          }),
        );
      }
    }
    const before = selectedChanges.length;
    fs.writeFileSync(response, "--project tsconfig.json");
    deliverWatchEvent(selectedWatchers.watchers, response, "change");
    await selectedTopology.whenIdle();
    assert.ok(
      selectedChanges
        .slice(before)
        .some((change) => change.kind === "config" && change.path === response),
    );
    selectedTopology.refresh(false);
    selectedTopology.setProjectInputs({
      root,
      files: controls.map(([file]) => file),
      globs: [],
    });
    await selectedTopology.whenIdle();
    const formerProduct = path.join(other, "products/data.md");
    const prior = selectedChanges.length;
    fs.appendFileSync(formerProduct, "now declared ordinary data");
    deliverWatchEvent(selectedWatchers.watchers, formerProduct, "change");
    await selectedTopology.whenIdle();
    // Reload changes several product/data memberships, so the first input
    // event establishes the new baseline with one aggregate invalidation.
    assert.ok(
      selectedChanges
        .slice(prior)
        .some(
          (change) =>
            change.kind === "project" &&
            change.invalidate === true &&
            change.path === undefined,
        ),
    );
    // Once that baseline is current, former root/reference products are
    // ordinary declared inputs, while the newly selected product stays quiet.
    for (const [file, expected] of [
      [formerProduct, true],
      [path.join(child, "products/data.md"), true],
      [path.join(root, "configured/data.md"), false],
    ] as const) {
      try {
        const beforeInput = selectedChanges.length;
        fs.appendFileSync(file, "independent content change");
        deliverWatchEvent(selectedWatchers.watchers, file, "change");
        await selectedTopology.whenIdle();
        assert.equal(
          selectedChanges
            .slice(beforeInput)
            .some(
              (change) => change.kind === "project" && change.path === file,
            ),
          expected,
          file,
        );
      } catch (cause) {
        failures.push(
          new Error("response-reloaded input callback " + file, { cause }),
        );
      }
    }
  } catch (cause) {
    failures.push(
      new Error("response-selected project/reference reload", { cause }),
    );
  } finally {
    selectedTopology.close();
    assert.ok(selectedWatchers.watchers.every((watcher) => !watcher.active));
  }
  // The positional lane copies only one file, using the same selected config
  // as its producer. Neither the old locator nor private side products own it.
  const positionalProducts = [
    path.join(root, "configured/view.js"),
    path.join(other, "products/view.js"),
  ];
  for (const file of positionalProducts)
    fs.writeFileSync(file, "copied product");
  fs.writeFileSync(response, "--project other/tsconfig.json");
  const positionalChanges: WatchInputChange[] = [];
  const positionalWatchers = recordWatchers(watchDirectoryThroughFsWatch);
  const positionalTopology = new WatchTopology(
    { cwd: root, files: [source], passthrough: ["@flags.rsp"] },
    {
      onError: (location, cause) =>
        failures.push(new Error(location, { cause })),
      onInputChange: (change) => positionalChanges.push(change),
      onTopologyChange: () => undefined,
    },
    positionalWatchers.openDirectoryWatch,
    positionalWatchers.openFileWatch,
    fs.readdirSync,
    () => [source],
  );
  try {
    positionalTopology.refresh(false);
    const data = path.join(other, "data.md");
    const inputs = [...positionalProducts, data];
    positionalTopology.setProjectInputs({ root, files: inputs, globs: [] });
    await positionalTopology.whenIdle();
    for (const selected of [1, 0]) {
      if (selected === 0) {
        const beforeReload = positionalChanges.length;
        fs.writeFileSync(response, "--project tsconfig.json");
        deliverWatchEvent(positionalWatchers.watchers, response, "change");
        await positionalTopology.whenIdle();
        assert.ok(
          positionalChanges
            .slice(beforeReload)
            .some(
              (change) => change.kind === "config" && change.path === response,
            ),
        );
        positionalTopology.refresh(false);
        positionalTopology.setProjectInputs({ root, files: inputs, globs: [] });
        await positionalTopology.whenIdle();
        fs.appendFileSync(data, "new membership baseline");
        deliverWatchEvent(positionalWatchers.watchers, data, "change");
        await positionalTopology.whenIdle();
      }
      for (const [index, file] of positionalProducts.entries()) {
        try {
          const before = positionalChanges.length;
          fs.appendFileSync(file, "independent copied-path edit");
          deliverWatchEvent(positionalWatchers.watchers, file, "change");
          await positionalTopology.whenIdle();
          assert.equal(
            positionalChanges
              .slice(before)
              .some(
                (change) => change.kind === "project" && change.path === file,
              ),
            index !== selected,
            file,
          );
        } catch (cause) {
          failures.push(
            new Error("positional selected copied path " + file, { cause }),
          );
        }
      }
    }
  } catch (cause) {
    failures.push(new Error("positional selected project reload", { cause }));
  } finally {
    positionalTopology.close();
    assert.ok(positionalWatchers.watchers.every((watcher) => !watcher.active));
  }
  if (failures.length !== 0)
    throw new AggregateError(
      failures,
      "response output callback matrix failed",
    );
}
