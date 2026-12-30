import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { RuntimeFilesystem } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeFilesystem";
import { HostInputObservationPhase } from "../../../../../packages/ttsc/src/plugin/internal/load/HostInputObservationPhase";
import { PluginPackageResolution } from "../../../../../packages/ttsc/src/plugin/internal/load/PluginPackageResolution";
import { ProjectPluginEntries } from "../../../../../packages/ttsc/src/plugin/internal/load/ProjectPluginEntries";
import { collectProjectHostInputs } from "../../../../../packages/ttsc/src/plugin/internal/load/collectProjectHostInputs";
import { hashHostInputPaths } from "../../../../../packages/ttsc/src/plugin/internal/load/hashHostInputPaths";
import { realpathHostInput } from "../../../../../packages/ttsc/src/plugin/internal/load/realpathHostInput";
import { realpathHostInputPaths } from "../../../../../packages/ttsc/src/plugin/internal/load/realpathHostInputPaths";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies host-input and nearest-manifest observations avoid redundant calls
 * within one phase and re-observe afresh in a new phase or after a change.
 *
 * `realpathHostInputPaths` and `hashHostInputPaths` were called repeatedly on
 * overlapping path sets inside one post-evaluation verification phase, and
 * `PluginPackageResolution.findNearestPackageJson` ran `existingFile` twice per
 * ancestor.
 *
 * 1. Call `realpathHostInputPaths` and `hashHostInputPaths` twice in one phase
 *    with duplicate paths; assert each distinct path is observed once, and that
 *    a path one `lstat` proves absent never reaches the native realpath, in the
 *    phase and in `realpathHostInput` alone.
 * 2. Retarget a symlink, create the absent file and edit a file, then require the
 *    new realpaths and hash from a fresh phase.
 * 3. Call `PluginPackageResolution.findNearestPackageJson` from a nested directory
 *    with a counting `isFile` callback; assert each ancestor `package.json` is
 *    probed once (not twice), and a nearer manifest created before a second
 *    call is discovered.
 * 4. Collect the inputs of a nested project whose dependencies are installed
 *    beside its manifest, above it or nowhere, one of them named like a builtin
 *    and one by a relative path.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises realpathHostInputPaths, hashHostInputPaths, realpathHostInput and PluginPackageResolution.findNearestPackageJson over real files and symlinks with counted native calls, checking exact call counts and updated results after mutations.
 * @evidence contracts/testing.md#independent-expectations Exact distinct path counts, literal file contents and real filesystem symlink targets define expected counts and observations independently of implementation internals.
 * @evidence contracts/testing.md#distinguishing-cases Duplicate inputs and one shared phase contrast with fresh phases after symlink retargeting, file content edits and nearer manifest creation; an absent path and one beneath a regular file against a present file, a link and a dangling link; a dependency found at the first search root against one found farther, one found nowhere and one no search by its bare name would place.
 * @evidence contracts/testing.md#execution-ownership Discovered unit calls the maintained source helpers directly over an owned temporary directory removed in finally; no compiler, Go process or host runs.
 */
export function test_host_input_observations_deduplicate_within_phase(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-host-input-dedup-")),
  );
  try {
    const fileA = path.join(root, "a.txt");
    const fileB = path.join(root, "b.txt");
    const link = path.join(root, "link.txt");
    fs.writeFileSync(fileA, "alpha\n");
    fs.writeFileSync(fileB, "bravo\n");
    fs.symlinkSync(fileA, link, "file");

    const ledger = new TestFailureLedger();

    ledger.row(
      "realpathHostInputPaths deduplicates duplicates and a shared phase",
      () => {
        const absent = path.join(root, "absent.txt");
        const underFile = path.join(fileA, "nested.txt");
        const broken = path.join(root, "broken.txt");
        fs.symlinkSync(path.join(root, "nowhere"), broken, "file");
        const seen: string[] = [];
        const resolved: string[] = [];
        const phase = HostInputObservationPhase.create({
          lstatSync: ((file: string, options?: fs.StatSyncOptions) => {
            seen.push(file);
            return fs.lstatSync(file, options);
          }) as typeof fs.lstatSync,
          realpath: (file) => {
            resolved.push(String(file));
            return RuntimeFilesystem.hostInputRealpath(file);
          },
        });
        assert.deepEqual(
          realpathHostInputPaths(
            [fileA, link, fileA, absent, underFile, broken],
            phase,
          ),
          {
            [fileA]: fileA,
            [link]: fileA,
            [absent]: null,
            [underFile]: null,
            [broken]: null,
          },
        );
        assert.deepEqual(
          realpathHostInputPaths([link, fileB, absent, fileA], phase),
          { [link]: fileA, [fileB]: fileB, [absent]: null, [fileA]: fileA },
        );
        assert.deepEqual(
          seen,
          [fileA, link, absent, broken, fileB],
          "each distinct path is observed once, and none below a file",
        );
        assert.deepEqual(
          resolved,
          [fileA, link, broken, fileB],
          "a path proven absent is not resolved",
        );
        resolved.length = 0;
        assert.deepEqual(
          [link, absent, underFile, broken].map((file) =>
            realpathHostInput(file, (existing) => {
              resolved.push(existing);
              return fs.realpathSync.native(existing);
            }),
          ),
          [fileA, null, null, null],
        );
        assert.deepEqual(resolved, [link, broken]);

        // A fresh phase observes the new target and the new file.
        fs.rmSync(link, { force: true });
        fs.symlinkSync(fileB, link, "file");
        fs.writeFileSync(absent, "present\n");
        assert.deepEqual(realpathHostInputPaths([link, absent]), {
          [link]: fileB,
          [absent]: absent,
        });
      },
    );

    ledger.row(
      "hashHostInputPaths deduplicates duplicates and a shared phase",
      () => {
        const seen: string[] = [];
        const phase = HostInputObservationPhase.create({
          readFile: (file, noFollow) => {
            seen.push(String(file));
            return RuntimeFilesystem.readObservedRegularFile(file, noFollow);
          },
        });
        const first = hashHostInputPaths([fileA, fileA], phase);
        const second = hashHostInputPaths([fileA, fileB], phase);
        assert.equal(first[fileA], second[fileA]);
        assert.deepEqual(
          seen,
          [fileA, fileB],
          "each distinct file is read once in one phase",
        );

        fs.writeFileSync(fileA, "alpha-updated\n");
        const fresh = hashHostInputPaths([fileA]);
        assert.notEqual(
          fresh[fileA],
          first[fileA],
          "a fresh phase must re-hash edited content",
        );
      },
    );

    ledger.row("findNearestPackageJson probes each ancestor once", () => {
      const pkgRoot = path.join(root, "pkg");
      const nested = path.join(pkgRoot, "a", "b", "c");
      fs.mkdirSync(nested, { recursive: true });
      const rootManifest = path.join(pkgRoot, "package.json");
      fs.writeFileSync(rootManifest, '{"name":"root"}');
      const probes: string[] = [];
      const found = PluginPackageResolution.findNearestPackageJson(
        nested,
        (file) => {
          probes.push(file);
          return PluginPackageResolution.existingFile(file);
        },
      );
      assert.equal(found, rootManifest);
      assert.equal(
        probes.length,
        4,
        `expected 4 ancestor probes (c, b, a, pkg), got ${probes.length}: ${JSON.stringify(probes)}`,
      );

      // Creating a nearer package.json must be observed by the next call.
      const nearerManifest = path.join(pkgRoot, "a", "b", "package.json");
      fs.writeFileSync(nearerManifest, '{"name":"nearer"}');
      assert.equal(
        PluginPackageResolution.findNearestPackageJson(nested),
        nearerManifest,
      );
    });

    ledger.row(
      "resolvePluginEntries reuses bracketed discovery manifests and re-resolves without them",
      () => {
        const proj = path.join(root, "proj");
        const depA = path.join(proj, "node_modules", "dep-a");
        const depPlugin = path.join(proj, "node_modules", "dep-plugin");
        fs.mkdirSync(depA, { recursive: true });
        fs.mkdirSync(depPlugin, { recursive: true });
        fs.writeFileSync(
          path.join(proj, "tsconfig.json"),
          '{"compilerOptions":{}}',
        );
        fs.writeFileSync(
          path.join(proj, "package.json"),
          JSON.stringify({
            name: "proj",
            dependencies: { "dep-a": "1.0.0", "dep-plugin": "1.0.0" },
          }),
        );
        fs.writeFileSync(
          path.join(depA, "package.json"),
          JSON.stringify({ name: "dep-a" }),
        );
        fs.writeFileSync(
          path.join(depPlugin, "package.json"),
          JSON.stringify({
            name: "dep-plugin",
            ttsc: { plugin: { transform: "./plugin.js" } },
          }),
        );
        fs.writeFileSync(
          path.join(depPlugin, "plugin.js"),
          "module.exports = {};",
        );
        const project = readProjectConfig({ cwd: proj });
        const discovered = {
          dependencyManifests: new Map<string, string | undefined>(),
        };
        collectProjectHostInputs(project, true, undefined, discovered);

        let fallbackResolves = 0;
        const withDiscovery = ProjectPluginEntries.resolvePluginEntries(
          project,
          undefined,
          undefined,
          {
            ...discovered,
            resolveDependencyPackageJson: (name, projectRoot) => {
              fallbackResolves += 1;
              return PluginPackageResolution.resolveDependencyPackageJson(
                name,
                projectRoot,
              );
            },
          },
        );
        assert.equal(
          fallbackResolves,
          0,
          "bracketed discovery readings must avoid re-resolving direct dependencies",
        );
        assert.equal(withDiscovery.length, 1);
        assert.equal(withDiscovery[0]!.config.transform, "./plugin.js");

        // A second load without discovery readings must resolve afresh.
        let freshResolves = 0;
        const withoutDiscovery = ProjectPluginEntries.resolvePluginEntries(
          project,
          undefined,
          undefined,
          {
            resolveDependencyPackageJson: (name, projectRoot) => {
              freshResolves += 1;
              return PluginPackageResolution.resolveDependencyPackageJson(
                name,
                projectRoot,
              );
            },
          },
        );
        assert.equal(freshResolves, 2);
        assert.deepEqual(withoutDiscovery, withDiscovery);

        // Through a symlinked project directory, collectProjectHostInputs must
        // not populate dependencyManifests for a mismatched physical root.
        const linkedProj = path.join(root, "linked-proj");
        fs.symlinkSync(
          proj,
          linkedProj,
          process.platform === "win32" ? "junction" : "dir",
        );
        const linkedProject = readProjectConfig({ cwd: linkedProj });
        const linkedDiscovered = {
          dependencyManifests: new Map<string, string | undefined>(),
        };
        collectProjectHostInputs(
          linkedProject,
          true,
          linkedProj,
          linkedDiscovered,
        );
        assert.equal(
          linkedDiscovered.dependencyManifests.size,
          0,
          "symlinked project root must fall back to physical dependency resolution",
        );
      },
    );

    ledger.row(
      "every manifest that could redirect discovery is an input",
      () => {
        const workspace = path.join(root, "workspace");
        const app = path.join(workspace, "packages", "app");
        const manifest = (directory: string, name?: string): string =>
          path.join(
            directory,
            ...(name === undefined ? [] : ["node_modules", name]),
            "package.json",
          );
        const write = (file: string, value: object): void => {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, JSON.stringify(value));
        };
        const config = path.join(app, "tsconfig.json");
        write(config, {});
        write(manifest(workspace), {
          dependencies: { near: "1.0.0", events: "1.0.0", "./beside": "1.0.0" },
          devDependencies: { far: "1.0.0", gone: "1.0.0", near: "2.0.0" },
        });
        write(manifest(workspace, "near"), { name: "near" });
        write(manifest(root, "far"), { name: "far" });
        const project = readProjectConfig({ tsconfig: config });
        const discovered: Parameters<typeof collectProjectHostInputs>[3] = {
          dependencyManifests: new Map(),
        };
        const inputs = collectProjectHostInputs(
          project,
          true,
          undefined,
          discovered,
        );
        assert.deepEqual(inputs, [...new Set(inputs)].sort());
        assert.deepEqual(
          inputs.filter(
            (file) =>
              file.startsWith(root + path.sep) &&
              path.basename(file) === "package.json",
          ),
          [
            manifest(app),
            manifest(path.dirname(app)),
            manifest(workspace),
            manifest(workspace, "near"),
            manifest(workspace, "far"),
            manifest(root, "far"),
            // Named like a builtin of Node, and searched for all the same.
            manifest(workspace, "events"),
            manifest(root, "events"),
            // Relative, so Node resolves it from the manifest alone.
            manifest(path.join(workspace, "beside")),
            manifest(workspace, "gone"),
            manifest(root, "gone"),
          ].sort(),
        );
        assert.ok(inputs.includes(config));
        assert.deepEqual(discovered, {
          dependencyManifests: new Map<string, string | undefined>([
            ["near", manifest(workspace, "near")],
            ["events", undefined],
            ["./beside", undefined],
            ["far", manifest(root, "far")],
            ["gone", undefined],
          ]),
          projectManifest: JSON.parse(
            fs.readFileSync(manifest(workspace), "utf8"),
          ),
          projectManifestInput: manifest(workspace),
          projectPackageJson: manifest(workspace),
        });
        const configured = collectProjectHostInputs(project, false);
        assert.ok(configured.includes(config));
        assert.ok(!configured.includes(manifest(workspace)));
      },
    );

    ledger.throwIfFailed(
      "host input and manifest observation deduplication failed",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
