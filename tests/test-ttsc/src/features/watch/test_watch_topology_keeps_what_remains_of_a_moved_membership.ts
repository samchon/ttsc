import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a report that moves the members keeps every output, config and key
 * that still stands, and gives up the others (samchon/ttsc#2149).
 *
 * The topology is revised by the members that came or went, so what two members
 * share must outlive the first of them.
 *
 * 1. Under a project that emits beside its sources, report one source more and
 *    several less. The output of the new source, one that a remaining source
 *    shares and the build info stay quiet; the output of a departed source is
 *    data. A config that was also a member still reloads.
 * 2. Report the last member of a directory outside the project gone: nothing
 *    watches that directory.
 * 3. Where names fold case, report a second spelling of a member and drop it: the
 *    member is still heard. A JSON member is no output of itself where `outDir`
 *    names its folder in another case (samchon/ttsc#2751). Report a file the
 *    command names gone from the members: it is still heard.
 * 4. Emit declarations alone: no JSON member is copied, so a file where its copy
 *    would lie is data.
 * 5. Two distinct sources emit one case-equivalent output. Remove either
 *    source, add it back, then remove both. Only the final departure releases
 *    the output to project inputs (#3187).
 * 6. Two projects map different source roots to the same JavaScript,
 *    declaration and map files. Keep them until the reference leaves too.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology applies reports and decides recorded notifications over real files.
 * @evidence contracts/testing.md#independent-expectations Which source the authored project emits to which file fixes what is an output after each report.
 * @evidence contracts/testing.md#distinguishing-cases An arrived, a departed and a shared output, a config that leaves the members, an emptied directory and a second spelling each lose something else when a revision forgets them.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary projects, recorded watchers and case policy; the compiler-input operation is supplied, so no compiler or OS subscription starts.
 */
export async function test_watch_topology_keeps_what_remains_of_a_moved_membership(): Promise<void> {
  // 1.
  const emitting = open({
    compilerOptions: { incremental: true, tsBuildInfoFile: "src/info.js" },
    include: ["src"],
  });
  try {
    const { at, edited, report, topology, tsconfig, watchers, write } =
      emitting;
    const [shared, remaining, departed, info, outside] = [
      "src/shared.ts",
      "src/shared.tsx",
      "src/departed.ts",
      "src/info.ts",
      "lib/outside.ts",
    ].map(write) as [string, string, string, string, string];
    const outputs = ["shared", "arrived", "info", "departed"].map((name) =>
      write(`src/${name}.js`),
    );
    await report([shared, remaining, departed, info, outside, tsconfig]);
    topology.setProjectInputs({ files: outputs, globs: [], root: at("") });
    await topology.whenIdle();
    await report([remaining, write("src/arrived.ts"), outside]);
    for (const output of outputs)
      assert.deepEqual(
        await edited(output),
        output === at("src/departed.js") ? ["project"] : [],
        path.basename(output),
      );
    assert.deepEqual(await edited(tsconfig, " "), ["config"]);

    // 2.
    const heard = (): boolean =>
      watchers.some(({ active, location }) => active && location === at("lib"));
    assert.equal(heard(), true);
    await report([remaining, at("src/arrived.ts")]);
    assert.equal(heard(), false);
  } finally {
    emitting.topology.close();
  }

  // 3.
  const folding = open(
    { compilerOptions: { noEmit: true }, include: ["src"] },
    () => () => false,
  );
  try {
    const { at, edited, report, write } = folding;
    const member = write("src/member.ts");
    await report([member]);
    await report([member, at("src/MEMBER.ts")]);
    await report([member]);
    assert.deepEqual(await edited(member), ["compiler"]);
  } finally {
    folding.topology.close();
  }
  const copying = open(
    { compilerOptions: { outDir: "SRC", rootDir: "src" }, include: ["src"] },
    () => () => false,
  );
  try {
    const { at, edited, report, topology, write } = copying;
    const member = write("src/data.json");
    await report([member]);
    topology.setProjectInputs({ files: [member], globs: [], root: at("") });
    await topology.whenIdle();
    assert.ok((await edited(member)).includes("project"));
  } finally {
    copying.topology.close();
  }

  const positional = open(
    { compilerOptions: { noEmit: true }, include: ["src"] },
    undefined,
    ["src/named.ts"],
  );
  try {
    const { edited, report, write } = positional;
    const [named, other] = ["src/named.ts", "src/other.ts"].map(write) as [
      string,
      string,
    ];
    await report([named, other]);
    await report([other]);
    assert.deepEqual(await edited(named), ["compiler"]);
  } finally {
    positional.topology.close();
  }

  // 4.
  const declaring = open({
    compilerOptions: {
      declaration: true,
      emitDeclarationOnly: true,
      outDir: "dist",
      rootDir: "src",
    },
    include: ["src"],
  });
  try {
    const { at, edited, report, topology, write } = declaring;
    const input = write("src/data.json");
    const beside = write("dist/data.json");
    // Of an output directory that holds a member, only the outputs are products.
    await report([write("src/main.ts"), input, write("dist/member.ts")]);
    topology.setProjectInputs({ files: [beside], globs: [], root: at("") });
    await topology.whenIdle();
    assert.ok((await edited(beside)).includes("project"));
  } finally {
    declaring.topology.close();
  }

  // 5.
  for (const reverse of [false, true]) {
    const folded = open({ include: ["src"] }, () => () => false);
    try {
      const { at, edited, report, topology, write } = folded;
      const upper = write("src/Left.ts");
      const lower = write("src/left.tsx");
      const other = write("src/other.ts");
      const output = write(reverse ? "src/Left.js" : "src/left.js");
      const first = reverse ? lower : upper;
      const last = reverse ? upper : lower;
      await report([first, last, other]);
      topology.setProjectInputs({ files: [output], globs: [], root: at("") });
      await topology.whenIdle();
      await report([last, other]);
      assert.deepEqual(
        await edited(output),
        [],
        "the remaining producer still owns the folded output",
      );
      await report([last, first, other]);
      await report([first, other]);
      assert.deepEqual(await edited(output), []);
      await report([other]);
      assert.deepEqual(await edited(output), ["project"]);
    } finally {
      folded.topology.close();
    }
  }

  // 6.
  const options = {
    declaration: true,
    declarationMap: true,
    rootDir: "src",
    sourceMap: true,
  };
  const projects = open({
    compilerOptions: { ...options, outDir: "dist" },
    references: [{ path: "../lib" }],
  });
  try {
    const { at, edited, referenced, report, topology, write } = projects;
    fs.writeFileSync(
      write("lib/tsconfig.json"),
      JSON.stringify({
        compilerOptions: { ...options, composite: true, outDir: "../app/dist" },
      }),
    );
    const app = write("src/main.ts");
    const lib = write("lib/src/main.ts");
    referenced.push(lib);
    // The directory itself remains an input throughout.
    const keep = write("dist/keep.ts");
    const outputs = ["js", "js.map", "d.ts", "d.ts.map"].map((suffix) =>
      write("dist/main." + suffix),
    );
    await report([app, app, keep]);
    topology.setProjectInputs({ files: outputs, globs: [], root: at("") });
    await topology.whenIdle();
    await report([keep]);
    for (const output of outputs)
      assert.deepEqual(await edited(output), [], path.basename(output));
    assert.ok((await edited(lib)).includes("compiler"));
    referenced.length = 0;
    await report([keep]);
    for (const output of outputs)
      assert.ok(
        (await edited(output)).includes("project"),
        path.basename(output),
      );
  } finally {
    projects.topology.close();
  }
}

/** Watch the reported root and an optional reference with its own listing. */
function open(
  config: object,
  observeCaseSensitivity?: ConstructorParameters<typeof WatchTopology>[6],
  files: string[] = [],
) {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-moved-members-"),
  );
  // The project is a folder of its own, so `lib` lies outside.
  const at = (name: string): string =>
    path.join(root, name.startsWith("lib") ? "" : "app", name);
  const write = (name: string): string => {
    const file = at(name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "export const value = 1;\n");
    return file;
  };
  const tsconfig = write("tsconfig.json");
  fs.writeFileSync(tsconfig, JSON.stringify(config));
  let members: string[] = [];
  const referenced: string[] = [];
  const changes: WatchInputChange[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    { cwd: at(""), files, projectRoot: at(""), tsconfig },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    (project) => (project.path === tsconfig ? members : referenced),
    observeCaseSensitivity,
  );
  return {
    at,
    referenced,
    /** The kinds of change one edit is reported as. */
    edited: async (file: string, text = "// edited\n"): Promise<string[]> => {
      changes.length = 0;
      fs.appendFileSync(file, text);
      deliverWatchEvent(recorder.watchers, file, "change");
      await topology.whenIdle();
      return changes.map(({ kind }) => kind);
    },
    report: async (files: string[]): Promise<void> => {
      members = files;
      topology.refresh(true, files, undefined, Date.now());
      await topology.whenIdle();
    },
    topology,
    tsconfig,
    watchers: recorder.watchers,
    write,
  };
}
