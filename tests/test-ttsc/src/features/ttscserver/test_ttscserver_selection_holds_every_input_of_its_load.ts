import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { captureLSPPluginSelectionInputs } from "../../../../../packages/ttsc/src/launcher/internal/ttscserver/captureLSPPluginSelectionInputs";
import { DiscoveryManifestProjection } from "../../../../../packages/ttsc/src/plugin/internal/load/DiscoveryManifestProjection";
import { hashHostInputPaths } from "../../../../../packages/ttsc/src/plugin/internal/load/hashHostInputPaths";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { TestProject } from "../../../../utils/src/TestProject";

type Loaded = Parameters<typeof captureLSPPluginSelectionInputs>[0];
type SourceHolds = NonNullable<
  Parameters<typeof captureLSPPluginSelectionInputs>[1]
>;

/**
 * Verifies what a language-server session holds of each kind of input its
 * plugin load reported: source directories, deferred files, linked manifests
 * and the metadata of external Go inputs.
 *
 * 1. Every source directory travels with the digests of the files a build reads,
 *    empty directories included; a source that is missing or a file travels
 *    without entries, and each source is asked for its state with the project.
 *    One source of another state refuses the selection.
 * 2. The names, suffixes and directories a build passes over travel in their own
 *    member. A deferred input neither travels nor refuses. Replace a directory
 *    with a file containing the reserved marker and check both proof states.
 * 3. A manifest only discovery read holds by what discovery reads, on Linux and
 *    macOS also when it is a link, and refuses once it is gone.
 * 4. Each kind of external input travels with the metadata of its kind, a missing
 *    one with its path alone, and an environment variable not at all. A file
 *    whose bytes were read travels once, with their digest, and refuses the
 *    selection once it is gone.
 *
 * @evidence contracts/testing.md#behavioral-verification The real capture runs over real files, links and directories, and the value a session receives is compared whole.
 * @evidence contracts/testing.md#independent-expectations Digests are computed here from the authored text under the written framing, omissions are written out, and metadata comes from the native stat of the authored entry.
 * @evidence contracts/testing.md#distinguishing-cases Directory, omitted and missing proofs differ on the same file. A retained physical target can still invalidate an unproved file. Linked manifest rows run on Linux and macOS because Windows file links can require privileges.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary directory; the answer of the Go tool is supplied, so no process starts.
 */
export function test_ttscserver_selection_holds_every_input_of_its_load(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttscserver-selection-inputs-"),
  );
  const at = (...segments: string[]) => path.join(root, ...segments);
  const write = (text: string, ...segments: string[]): string => {
    fs.mkdirSync(path.dirname(at(...segments)), { recursive: true });
    fs.writeFileSync(at(...segments), text);
    return at(...segments);
  };
  const digest = (text: string): string =>
    createHash("sha256").update(`file\0${text}`).digest("hex");
  const capture = (loaded: Partial<Loaded>, holds: SourceHolds = () => true) =>
    captureLSPPluginSelectionInputs(
      {
        deferredHostInputs: [],
        hostInputHashes: {},
        hostInputRealpaths: {},
        hostInputs: [],
        pluginSources: {},
        ...loaded,
      },
      holds,
    );
  /** The maps have no prototype, which JSON does not carry either. */
  const plain = (value: unknown): unknown =>
    value === undefined ? undefined : JSON.parse(JSON.stringify(value));

  const failures: string[] = [];
  const verify = (name: string, run: () => void): void => {
    try {
      run();
    } catch (error) {
      failures.push(`${name}: ${(error as Error).message}`);
    }
  };

  // 1 to 3.
  write("package main\n", "source", "main.go");
  write("module plugin\n", "source", "go.mod");
  write("package rules\n", "source", "rules", "rule.go");
  fs.mkdirSync(at("source", "empty"));
  write("go 1.26\n", "source", "go.work");
  write("package old\n", "source", "main.go~");
  write("package dep\n", "source", "node_modules", "dep", "dep.go");
  const file = write("not a directory\n", "file.go");
  const pluginSources = {
    [at("source")]: "state of the source",
    [at("absent")]: "state of nothing",
    [file]: "state of the file",
  };
  const sources = {
    [at("source")]: {
      "go.mod": digest("module plugin\n"),
      "main.go": digest("package main\n"),
    },
    [at("source", "empty")]: {},
    [at("source", "rules")]: { "rule.go": digest("package rules\n") },
  };
  verify("sources", () => {
    const asked: unknown[] = [];
    const captured = capture(
      { pluginSources, project: { root: at("app") } },
      (...request) => {
        asked.push(request);
        return true;
      },
    );
    assert.deepEqual(plain(captured), {
      descriptorFiles: {},
      omittedNames: ["go.work", "go.work.sum", ".DS_Store", "Thumbs.db"],
      omittedSuffixes: [".tgz", ".tar.gz", "~"],
      prunedDirectoryNames: ["node_modules", ".git", ".ttsc"],
      sourceFiles: sources,
    });
    assert.deepEqual(
      asked,
      Object.entries(pluginSources).map(([directory, state]) => [
        directory,
        state,
        { projectRoot: at("app") },
      ]),
    );
  });
  for (const moved of Object.keys(pluginSources))
    verify(`moved source ${path.basename(moved)}`, () =>
      assert.equal(
        capture({ pluginSources }, (directory) => directory !== moved),
        undefined,
      ),
    );

  const kept = write("kept\n", "app", "kept.json");
  const deferred = write("deferred\n", "app", "deferred.json");
  verify("deferred input", () =>
    assert.deepEqual(
      plain(
        capture({
          deferredHostInputs: [deferred],
          hostInputHashes: { [deferred]: "another state" },
          hostInputs: [kept, deferred],
        })?.descriptorFiles,
      ),
      { [at("app")]: { "kept.json": digest("kept\n") } },
    ),
  );
  verify("the same input not deferred", () =>
    assert.equal(
      capture({
        hostInputHashes: { [deferred]: "another state" },
        hostInputs: [kept, deferred],
      }),
      undefined,
    ),
  );

  const candidate = at("candidate");
  const marker = "ttsc:host-input:directory\0";
  fs.mkdirSync(candidate);
  const observed = {
    hostInputs: [candidate],
    hostInputRealpaths: { [candidate]: fs.realpathSync.native(candidate) },
  };
  const directoryProof = {
    ...observed,
    hostInputHashes: {
      [candidate]: createHash("sha256").update(marker).digest("hex"),
    },
  };
  verify("unchanged directory", () => assert.ok(capture(directoryProof)));
  fs.rmdirSync(candidate);
  fs.writeFileSync(candidate, marker);
  verify("directory proof matched a regular file", () =>
    assert.equal(capture(directoryProof), undefined),
  );
  verify("omitted proof keeps a file watch", () =>
    assert.deepEqual(plain(capture(observed)?.descriptorFiles), {
      [root]: { candidate: digest(marker) },
    }),
  );
  verify("missing file proof", () =>
    assert.equal(
      capture({ ...observed, hostInputHashes: { [candidate]: null } }),
      undefined,
    ),
  );
  verify("omitted hash still checks the target", () =>
    assert.equal(
      capture({ ...observed, hostInputRealpaths: { [candidate]: kept } }),
      undefined,
    ),
  );

  // 3.
  const manifest = (version: string, script: string): string =>
    JSON.stringify({
      dependencies: { plugin: version },
      name: "app",
      scripts: { build: script },
    });
  for (const linked of [false, true]) {
    // A file link needs a privilege on Windows that no user has to hold.
    if (linked && process.platform === "win32") continue;
    const name = linked ? "linked" : "plain";
    const target = write(manifest("1", "ttsc"), name, "target.json");
    const location = linked ? at(name, "package.json") : target;
    if (linked) fs.symlinkSync(target, location);
    const hash = hashHostInputPaths([location])[location]!;
    const loaded = {
      discoveryManifestProjections: {
        [location]: DiscoveryManifestProjection.of(fs.readFileSync(location))!,
      },
      hostInputHashes: { [location]: hash },
      hostInputs: [location],
    };
    for (const [edit, text, holds] of [
      ["nothing", manifest("1", "ttsc"), true],
      ["a script", manifest("1", "ttsc --watch"), true],
      ["a dependency", manifest("2", "ttsc"), false],
      ["all of it", undefined, false],
    ] as const)
      verify(`${name} manifest, ${edit} changed`, () => {
        if (text === undefined) fs.rmSync(target);
        else fs.writeFileSync(target, text);
        assert.deepEqual(
          capture(loaded)?.discoveryManifests,
          holds ? [location] : undefined,
        );
        assert.equal(capture(loaded) !== undefined, holds);
      });
  }

  // 4.
  const directory = at("external");
  const settings = write("GOFLAGS=\n", "external", "go.env");
  const link = at("link");
  fs.symlinkSync(directory, link, "junction");
  const witness: PluginBuildEnvironmentWitness.Record = new Map();
  PluginBuildEnvironmentWitness.addDirectoryIdentity(witness, directory);
  PluginBuildEnvironmentWitness.addDirectoryIdentity(witness, settings);
  PluginBuildEnvironmentWitness.addLink(witness, link);
  PluginBuildEnvironmentWitness.add(witness, settings);
  PluginBuildEnvironmentWitness.add(witness, at("missing.env"));
  PluginBuildEnvironmentWitness.addEnvironment(
    witness,
    "TTSC_TEST_ABSENT_VARIABLE",
    undefined,
  );
  const base64 = (text: string | Buffer): string =>
    Buffer.from(text as string).toString("base64");
  const stats = (location: string) => fs.lstatSync(location, { bigint: true });
  const common = (location: string) => ({
    device: String(stats(location).dev),
    inode: String(stats(location).ino),
    mode: Number(stats(location).mode),
    path: base64(location),
  });
  const written = (location: string) => ({
    changed: String(stats(location).ctimeNs),
    modified: String(stats(location).mtimeNs),
  });
  const entries: Record<string, object> = {
    "a directory": {
      ...common(directory),
      group: String(stats(directory).gid),
      kind: "directory",
      owner: String(stats(directory).uid),
      physical: base64(fs.realpathSync.native(directory)),
    },
    "a file where a directory was asked for": {
      kind: "directory",
      path: base64(settings),
    },
    "a link": {
      ...common(link),
      ...written(link),
      kind: "link",
      // Windows gives a link no size that means anything.
      ...(process.platform !== "win32" && { size: String(stats(link).size) }),
      target: base64(fs.readlinkSync(link, { encoding: "buffer" })),
    },
    "a file": {
      ...common(settings),
      ...written(settings),
      kind: "stat",
      size: "9",
    },
    "a missing file": { kind: "stat", path: base64(at("missing.env")) },
  };
  const held = capture({
    workspaceInputs: PluginBuildEnvironmentWitness.watchInputs([witness], root),
  })?.workspaceFiles;
  verify("external inputs", () =>
    assert.equal(held?.length, Object.keys(entries).length),
  );
  for (const [name, expected] of Object.entries(entries))
    verify(`external input: ${name}`, () => {
      const { kind, path: location } = expected as {
        kind: string;
        path: string;
      };
      assert.deepEqual(
        held?.find((entry) => entry.kind === kind && entry.path === location),
        expected,
      );
    });

  const tool = write("tool\n", "external", "go");
  const bytes = createHash("sha256").update("tool\n").digest("hex");
  const read = (metadata: boolean) => {
    const proof: PluginBuildEnvironmentWitness.Record = new Map();
    if (metadata) PluginBuildEnvironmentWitness.add(proof, tool);
    PluginBuildEnvironmentWitness.executableDigest(tool, proof);
    return {
      workspaceInputs: PluginBuildEnvironmentWitness.watchInputs([proof], root),
    };
  };
  const present = [read(false), read(true)];
  const row = {
    ...common(tool),
    ...written(tool),
    digest: bytes,
    kind: "stat",
    size: "5",
  };
  for (const loaded of present)
    verify("a file whose bytes were read", () =>
      assert.deepEqual(capture(loaded)?.workspaceFiles, [row]),
    );
  fs.rmSync(tool);
  for (const loaded of present)
    verify("a file that went after its bytes were read", () =>
      assert.equal(capture(loaded), undefined),
    );
  assert.equal(failures.length, 0, failures.join("\n"));
}
