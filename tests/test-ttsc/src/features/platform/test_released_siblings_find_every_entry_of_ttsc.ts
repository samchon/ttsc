import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that the packages released with ttsc 0.41.2 still find everything
 * they import from `ttsc`.
 *
 * `@ttsc/lint`, `@ttsc/metro`, `@ttsc/unplugin` and `@ttsc/graph` 0.41.2 accept
 * every later 0.41 version of `ttsc`. An update of `ttsc` alone therefore loads
 * their old code beside the new entries. No package of the repository imports
 * what only they use, so nothing else notices a lost entry
 * (samchon/ttsc#3915).
 *
 * 1. Resolve each entry they import in the manifest of the checkout and in the one
 *    that npm publishes. Both lead to one module.
 * 2. Load that module and require every value they import from it, with the
 *    members they call.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual manifest names the module, and the module is loaded and asked for each name.
 * @evidence contracts/testing.md#independent-expectations The entries, names and members were read from the sources at the tag v0.41.2 and are written out here.
 * @evidence contracts/testing.md#distinguishing-cases One row for each entry separates a lost entry from a lost name. `HeldTerminationSignals` alone stands behind an entry that no package of the repository imports.
 * @evidence contracts/testing.md#execution-ownership One in-process unit reads the checkout. It starts no process and no build.
 */
export async function test_released_siblings_find_every_entry_of_ttsc(): Promise<void> {
  const root = path.join(TestProject.WORKSPACE_ROOT, "packages", "ttsc");
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  ) as IManifest;
  const failures = new TestFailureLedger();
  for (const [entry, names] of Object.entries(IMPORTED))
    await failures.rowAsync(`ttsc${entry.slice(1)}`, async () => {
      const source = manifest.exports[entry]?.types;
      assert.ok(source, "the checkout exports no such entry");
      const output = source.replace(/^\.\/src\/(.*)\.ts$/, "./lib/$1");
      assert.deepEqual(manifest.publishConfig.exports[entry], {
        types: `${output}.d.ts`,
        default: `${output}.js`,
      });
      const loaded = (await import(
        pathToFileURL(path.join(root, source)).href
      )) as Record<string, Record<string, unknown> | undefined>;
      for (const [name, members] of Object.entries(names)) {
        const value = loaded[name];
        assert.ok(value, `${name} is gone`);
        for (const member of members)
          assert.notEqual(value[member], undefined, `${name}.${member}`);
      }
    });
  for (const exports of [manifest.exports, manifest.publishConfig.exports])
    failures.row("ttsc/package.json", () =>
      assert.equal(exports["./package.json"], "./package.json"),
    );
  failures.throwIfFailed("a released package does not load beside this ttsc");
}

/** Each entry, its values and the members of those values that are used. */
const IMPORTED: Record<string, Record<string, readonly string[]>> = {
  ".": {
    CapabilityPluginResolver: [],
    TtscCompiler: [],
    resolveCapabilityPluginResolution: [],
    resolveCompilerEnvironment: [],
    serializeCompilerError: [],
  },
  "./binary": { resolveBinary: [], resolveTsgo: [] },
  "./path-identity": {
    createFilesystemPathIdentityContext: [],
    resolveFilesystemPath: [],
    resolveProjectIdentity: [],
  },
  "./tsconfig": {
    ConfigJsonText: [],
    compilerUsesCaseSensitiveFileNames: [],
    isRelativePluginSpecifier: [],
    parseJsonc: [],
    resolveTsconfigExtends: [],
    tsconfigExtendsFileCandidates: [],
  },
  "./plugin-source": {
    CompilerTarget: ["resolve"],
    PluginBuildEnvironmentReadings: ["cached", "cachedAll", "prepare"],
    PluginBuildEnvironmentWitness: ["holds", "retryBaseline"],
    pluginBuildVersions: [],
    pluginSourceCovers: [],
    pluginSourceDigest: [],
    pluginSourceDirectoryEvidence: [],
    pluginSourceFilesSignature: [],
    pluginSourceProofStorage: [],
    pluginSourceState: [],
    pluginSourceStateHolds: [],
    processPluginBuildEnvironment: [],
    projectClockReferences: [],
    provenPluginSourceDigest: [],
    realpathHostInput: [],
  },
  "./internal/compiler-input": {
    DiscoveryManifestProjection: ["of"],
    compilerInputTextHash: [],
    listCompilerEntries: [],
    nativeCompilerInputFilesystem: [],
    nativeInputPredicateState: [],
    packageManifestProjectionHolds: [],
  },
  "./internal/system-temp": {
    systemTempOutsideProject: [
      "candidates",
      "installationTemp",
      "outsideProjectTrees",
      "withinInstallationTemp",
    ],
  },
  "./internal/termination-signals": {
    HeldTerminationSignals: ["hold", "whileChildRuns"],
  },
};

type Entries = Record<string, { types: string; default: string } | undefined>;

interface IManifest {
  exports: Entries;
  publishConfig: { exports: Entries };
}
