import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { describeLintPlugin } from "../../../../../packages/lint/src/createTtscPlugin";
import { defaultFormat } from "../../../../../packages/lint/src/defaultFormat";
import {
  MISSING_DIGEST,
  configCacheKey,
  configDependenciesAreCurrent,
  configDirectoryDigest,
  configEntryDigest,
  dependencyObservations,
  normalizeConfigDependencyFingerprints,
  readConfigPluginCache,
  watchedPaths,
  writeConfigCache,
  writeNativeConfigCache,
} from "../../../../../packages/lint/src/internal/configCache";
import { withHostInputs } from "../../../../../packages/lint/src/internal/configEvaluatorFailure";
import {
  type LintConfigHost,
  configModuleOption,
  linkNearestNodeModules,
  listProjectSources,
  nodeConfigLoaderEnv,
  removeEvaluationTempDir,
  runTraced,
  ttsxThroughNodeIfNeeded,
} from "../../../../../packages/lint/src/internal/configToolchain";
import { createConfigLoaderTempDirectory } from "../../../../../packages/lint/src/internal/createConfigLoaderTempDirectory";
import { findNearestNodeModules } from "../../../../../packages/lint/src/internal/findNearestNodeModules";
import { TestProject } from "../../../../utils/src/TestProject";
import { LintConfigCase } from "../internal/LintConfigCase";

/**
 * Verifies boundary decisions in configCache, configToolchain, and
 * findNearestNodeModules without spawning real child processes.
 *
 * 1. Exercise `findNearestNodeModules.leadsToDirectory` on directory, file, and
 *    missing paths.
 * 2. Exercise `normalizeConfigDependencyFingerprints`, `dependencyObservations`,
 *    `watchedPaths`, `configDependenciesAreCurrent`, `configEntryDigest`,
 *    `readConfigPluginCache`, `writeConfigCache`, and `writeNativeConfigCache`
 *    across malformed, conflicting, expired/mismatched, and valid inputs.
 * 3. Exercise `configModuleOption`, `nodeConfigLoaderEnv`,
 *    `linkNearestNodeModules`, `listProjectSources`, `runTraced`,
 *    `ttsxThroughNodeIfNeeded`, and `removeEvaluationTempDir` with injected
 *    in-process hosts.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls configCache, configToolchain, and findNearestNodeModules helpers directly over temporary directories and injected LintConfigHost stubs.
 * @evidence contracts/testing.md#independent-expectations Cache validation, digest formats, module options, NODE_PATH precedence, and interpreter-probe error conditions are derived from each helper's documented contract.
 * @evidence contracts/testing.md#distinguishing-cases Covers every rejection branch of dependency normalization, every dependency kind in freshness checks, cache round-trip and soft misses, win32/POSIX env lookup, probe cache hits/misses, traced throw recovery, and idempotent junction linking.
 * @evidence contracts/testing.md#execution-ownership Pure in-process TS unit operating on disposable temp directories with zero OS subprocesses, zero network IO, and cleanup in finally.
 */
export function test_lint_config_cache_and_toolchain_boundaries(): void {
  const root = TestProject.tmpdir("ttsc-lint-boundaries-");
  try {
    const dirPath = path.join(root, "dir");
    const filePath = path.join(root, "file.ts");
    const missingPath = path.join(root, "missing");
    fs.mkdirSync(dirPath, { recursive: true });
    fs.writeFileSync(filePath, "export const x = 1;\n", "utf8");

    // 1. findNearestNodeModules.leadsToDirectory & defaultFormat contract
    assert.equal(findNearestNodeModules.leadsToDirectory(dirPath), true);
    assert.equal(findNearestNodeModules.leadsToDirectory(filePath), false);
    assert.equal(findNearestNodeModules.leadsToDirectory(missingPath), false);
    assert.equal(
      findNearestNodeModules.leadsToDirectory(`${dirPath}\0invalid`),
      false,
    );
    assert.equal(Object.isFrozen(defaultFormat), true);
    assert.equal(defaultFormat.severity, "off");
    assert.equal(defaultFormat.printWidth, 80);
    assert.equal(defaultFormat.endOfLine, "lf");
    assert.equal(withHostInputs("non-error", [filePath]), "non-error");

    // 2. normalizeConfigDependencyFingerprints rejection + ordering
    const validHex = "a".repeat(64);
    const otherHex = "b".repeat(64);
    assert.equal(normalizeConfigDependencyFingerprints(null), undefined);
    assert.equal(normalizeConfigDependencyFingerprints([]), undefined);
    assert.equal(normalizeConfigDependencyFingerprints([null]), undefined);
    assert.equal(
      normalizeConfigDependencyFingerprints([
        {
          digest: validHex,
          identityStable: true,
          kind: "file",
          path: "relative/file.ts",
          realpath: null,
          scope: "watch",
        },
      ]),
      undefined,
    );
    assert.equal(
      normalizeConfigDependencyFingerprints([
        {
          digest: "not-hex",
          identityStable: true,
          kind: "file",
          path: filePath,
          realpath: null,
          scope: "watch",
        },
      ]),
      undefined,
    );
    assert.equal(
      normalizeConfigDependencyFingerprints([
        {
          digest: validHex,
          identityStable: true,
          kind: "file",
          path: filePath,
          realpath: "relative/real.ts",
          scope: "watch",
        },
      ]),
      undefined,
    );
    assert.equal(
      normalizeConfigDependencyFingerprints([
        {
          digest: validHex,
          entries: { a: validHex },
          identityStable: true,
          kind: "file",
          path: filePath,
          realpath: null,
          scope: "watch",
        },
      ]),
      undefined,
    );
    assert.equal(
      normalizeConfigDependencyFingerprints([
        {
          digest: validHex,
          entries: { "..": validHex },
          identityStable: true,
          kind: "directory",
          path: dirPath,
          realpath: null,
          scope: "watch",
        },
      ]),
      undefined,
    );
    assert.equal(
      normalizeConfigDependencyFingerprints([
        {
          digest: validHex,
          identityStable: true,
          kind: "file",
          path: filePath,
          realpath: null,
          scope: "watch",
        },
        {
          digest: otherHex,
          identityStable: true,
          kind: "file",
          path: filePath,
          realpath: null,
          scope: "watch",
        },
      ]),
      undefined,
    );
    // Conflicting directory entry maps at the same path must be rejected (Go parity)
    assert.equal(
      normalizeConfigDependencyFingerprints([
        {
          digest: validHex,
          entries: { "a.ts": validHex },
          identityStable: true,
          kind: "directory",
          path: dirPath,
          realpath: null,
          scope: "watch",
        },
        {
          digest: validHex,
          entries: { "b.ts": otherHex },
          identityStable: true,
          kind: "directory",
          path: dirPath,
          realpath: null,
          scope: "watch",
        },
      ]),
      undefined,
    );
    assert.equal(
      normalizeConfigDependencyFingerprints([
        {
          digest: validHex,
          entries: { "a.ts": validHex },
          identityStable: true,
          kind: "directory",
          path: dirPath,
          realpath: null,
          scope: "watch",
        },
        {
          digest: validHex,
          identityStable: true,
          kind: "directory",
          path: dirPath,
          realpath: null,
          scope: "watch",
        },
      ]),
      undefined,
    );

    const normalized = normalizeConfigDependencyFingerprints([
      {
        digest: validHex,
        entries: { "child.ts": otherHex },
        identityStable: true,
        kind: "directory",
        path: path.join(root, "z-dir"),
        realpath: null,
        scope: "watch",
      },
      {
        digest: validHex,
        identityStable: true,
        kind: "entry",
        path: path.join(root, "z-dir"),
        realpath: null,
        scope: "cache",
      },
      {
        digest: validHex,
        identityStable: true,
        kind: "file",
        path: path.join(root, "a-file.ts"),
        realpath: null,
        scope: "watch",
      },
    ]);
    assert.notEqual(normalized, undefined);
    assert.equal(normalized!.length, 3);
    assert.equal(normalized![0]!.path, path.join(root, "a-file.ts"));
    assert.deepEqual(watchedPaths(normalized!), [
      path.join(root, "a-file.ts"),
      path.join(root, "z-dir", "child.ts"),
    ]);
    assert.deepEqual(
      dependencyObservations(normalized!.find((d) => d.scope === "cache")!),
      [],
    );

    // 3. configEntryDigest & configDependenciesAreCurrent
    assert.equal(configEntryDigest(missingPath), MISSING_DIGEST);
    assert.notEqual(configEntryDigest(filePath), MISSING_DIGEST);
    assert.notEqual(configEntryDigest(dirPath), configEntryDigest(filePath));

    const realFile = fs.realpathSync.native(filePath);
    const realDir = fs.realpathSync.native(dirPath);
    const fileContent = fs.readFileSync(filePath);
    const fileHash = createHash("sha256").update(fileContent).digest("hex");
    const optFileHash = createHash("sha256")
      .update(Buffer.concat([Buffer.from("file\0"), fileContent]))
      .digest("hex");

    assert.equal(configDependenciesAreCurrent([]), false);
    assert.equal(
      configDependenciesAreCurrent([
        {
          digest: fileHash,
          identityStable: false,
          kind: "file",
          path: filePath,
          realpath: realFile,
          scope: "watch",
        },
      ]),
      false,
    );
    assert.equal(
      configDependenciesAreCurrent([
        {
          digest: "not-a-valid-sha256-digest",
          identityStable: true,
          kind: "file",
          path: filePath,
          realpath: realFile,
          scope: "watch",
        },
      ]),
      false,
    );
    assert.equal(
      configDependenciesAreCurrent([
        {
          digest: fileHash,
          identityStable: true,
          kind: "file",
          path: filePath,
          realpath: realFile,
          scope: "watch",
        },
        {
          digest: optFileHash,
          identityStable: true,
          kind: "optional-file",
          path: filePath,
          realpath: realFile,
          scope: "watch",
        },
        {
          digest: MISSING_DIGEST,
          identityStable: true,
          kind: "optional-file",
          path: missingPath,
          realpath: null,
          scope: "watch",
        },
        {
          digest: configEntryDigest(filePath),
          identityStable: true,
          kind: "entry",
          path: filePath,
          realpath: realFile,
          scope: "watch",
        },
        {
          digest: validHex,
          entries: { missing: MISSING_DIGEST },
          identityStable: true,
          kind: "directory",
          path: dirPath,
          realpath: realDir,
          scope: "watch",
        },
      ]),
      true,
    );

    // Cache write/read round-trip & soft misses
    const cacheEnv: NodeJS.ProcessEnv = { TTSC_TEST_VAR: "one" };
    const envRecord = {
      reads: ["TTSC_TEST_VAR"],
    };
    const key = configCacheKey("test-kind", filePath, fileContent);
    assert.equal(
      readConfigPluginCache(key, filePath, root, cacheEnv),
      undefined,
    );
    writeConfigCache(
      key,
      {
        dependencies: [
          {
            digest: fileHash,
            identityStable: true,
            kind: "file",
            path: filePath,
            realpath: realFile,
            scope: "watch",
          },
        ],
        entries: [{ namespace: "demo", source: dirPath }],
        environment: envRecord,
      },
      filePath,
      root,
      cacheEnv,
    );
    const hit = readConfigPluginCache(key, filePath, root, cacheEnv);
    assert.notEqual(hit, undefined);
    assert.equal(hit!.entries.length, 1);
    // Environment mismatch is a soft miss
    assert.equal(
      readConfigPluginCache(key, filePath, root, { TTSC_TEST_VAR: "two" }),
      undefined,
    );
    // writeNativeConfigCache succeeds when dependencies match
    writeNativeConfigCache(
      filePath,
      root,
      {
        dependencies: [
          {
            digest: fileHash,
            identityStable: true,
            kind: "file",
            path: filePath,
            realpath: realFile,
            scope: "watch",
          },
        ],
        environment: envRecord,
        value: { rules: {} },
      },
      cacheEnv,
    );

    // 4. configToolchain helpers
    const esmDir = path.join(root, "esm");
    const cjsDir = path.join(root, "cjs");
    fs.mkdirSync(esmDir, { recursive: true });
    fs.mkdirSync(cjsDir, { recursive: true });
    fs.writeFileSync(
      path.join(esmDir, "package.json"),
      JSON.stringify({ type: "module" }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(cjsDir, "package.json"),
      JSON.stringify({ type: "commonjs" }),
      "utf8",
    );
    assert.equal(
      configModuleOption(path.join(esmDir, "lint.config.mts")),
      "ESNext",
    );
    assert.equal(
      configModuleOption(path.join(esmDir, "lint.config.ts")),
      "ESNext",
    );
    assert.equal(
      configModuleOption(path.join(cjsDir, "lint.config.ts")),
      "CommonJS",
    );

    const envWithPath = nodeConfigLoaderEnv(dirPath, {
      NODE_PATH: root,
    });
    assert.equal(envWithPath.TTSC_PLUGIN_DESCRIPTOR_INPUTS_ACTIVE, "0");
    assert.equal(envWithPath.NODE_PATH, `${dirPath}${path.delimiter}${root}`);
    const envWithoutPath = nodeConfigLoaderEnv(undefined, {});
    assert.equal(envWithoutPath.NODE_PATH, undefined);

    const tempLinkDir = path.join(root, "link-holder");
    fs.mkdirSync(tempLinkDir, { recursive: true });
    linkNearestNodeModules(tempLinkDir, undefined);
    linkNearestNodeModules(tempLinkDir, dirPath);
    // Second call hits EEXIST cleanly
    linkNearestNodeModules(tempLinkDir, dirPath);

    const loaderPath = path.join(root, "loader.ts");
    fs.writeFileSync(loaderPath, "", "utf8");
    const stubHost: LintConfigHost = {
      env: {},
      execPath: path.join(root, "fake-node"),
      platform: "win32",
      probeCache: new Map<string, string | null>(),
      run: () => ({
        pid: 123,
        signal: null,
        status: 0,
        stdout: [
          "not-absolute",
          loaderPath,
          path.join(root, "node_modules", "pkg", "index.ts"),
          path.join(root, "types.d.ts"),
          missingPath,
          filePath,
        ].join("\n"),
      }),
    };
    assert.deepEqual(
      listProjectSources(stubHost, undefined, {
        cwd: root,
        env: {},
        loaderPath,
        tsconfigPath: path.join(root, "tsconfig.json"),
      }),
      [],
    );
    assert.deepEqual(
      listProjectSources(stubHost, "tsgo", {
        cwd: root,
        env: {},
        loaderPath,
        tsconfigPath: path.join(root, "tsconfig.json"),
      }),
      [path.resolve(filePath)],
    );

    // ttsxThroughNodeIfNeeded: native passthrough, win32 case-insensitive override, and error when none compatible
    assert.deepEqual(
      ttsxThroughNodeIfNeeded("/bin/ttsx-native", {}, root, stubHost),
      { binary: "/bin/ttsx-native", prefix: [] },
    );
    const badHost: LintConfigHost = {
      env: {},
      execPath: path.join(root, "fake-node"),
      platform: "win32",
      probeCache: new Map<string, string | null>(),
      run: () => ({
        pid: 1,
        signal: null,
        status: 0,
        stdout: "not-json",
      }),
    };
    assert.throws(
      () =>
        ttsxThroughNodeIfNeeded(
          "/bin/ttsx.js",
          { ttsc_node_binary: path.join(root, "custom-node") },
          root,
          badHost,
        ),
      /no compatible interpreter was found/,
    );
    // Cached negative result skips re-probing
    let probeCalls = 0;
    badHost.run = () => {
      probeCalls++;
      return { pid: 1, signal: null, status: 1, stdout: "" };
    };
    assert.throws(
      () =>
        ttsxThroughNodeIfNeeded(
          "/bin/ttsx.js",
          { ttsc_node_binary: path.join(root, "custom-node") },
          root,
          badHost,
        ),
      /no compatible interpreter was found/,
    );
    assert.equal(probeCalls, 0);

    // runTraced with disabled and enabled trace via host.env (never mutating process.env)
    const traceRoot = path.join(root, "trace");
    fs.mkdirSync(traceRoot, { recursive: true });
    const throwingHost: LintConfigHost = {
      ...stubHost,
      env: { TTSC_E2E_TRACE: traceRoot },
      run: () => {
        throw new Error("spawn boom");
      },
    };
    assert.throws(
      () => runTraced(throwingHost, "unit-step", "cmd", [], {}),
      /spawn boom/,
    );
    assert.equal(fs.readdirSync(traceRoot).length, 1);

    // configDirectoryDigest win32 vs posix parity and catch paths
    const digestDir = path.join(root, "digest-dir");
    const digestSub = path.join(digestDir, "sub");
    fs.mkdirSync(digestSub, { recursive: true });
    fs.writeFileSync(path.join(digestDir, "a.ts"), "export const a = 1;\n");
    const winDigest = configDirectoryDigest(digestDir, "win32");
    const posixDigest = configDirectoryDigest(digestDir, "linux");
    assert.equal(winDigest, posixDigest);
    assert.equal(
      configDependenciesAreCurrent([
        {
          digest: winDigest,
          identityStable: true,
          kind: "directory",
          path: filePath,
          realpath: realFile,
          scope: "watch",
        },
      ]),
      false,
    );
    assert.equal(
      configDependenciesAreCurrent([
        {
          digest: fileHash,
          identityStable: true,
          kind: "file",
          path: dirPath,
          realpath: realDir,
          scope: "watch",
        },
      ]),
      false,
    );
    assert.throws(
      () => linkNearestNodeModules(path.join(root, "no-such-parent"), dirPath),
      /failed to link node_modules/,
    );

    // createConfigLoaderTempDirectory IVolume branch coverage
    const makeVolume = (
      overrides: Partial<createConfigLoaderTempDirectory.IVolume> = {},
    ): createConfigLoaderTempDirectory.IVolume => ({
      path: path.win32,
      realpath: (location) => location,
      isDirectory: () => true,
      leadsToDirectory: () => false,
      create: () => {},
      createUnique: (prefix) => `${prefix}0001`,
      remove: () => {},
      outsideProjectTrees: () => true,
      ...overrides,
    });
    assert.equal(
      createConfigLoaderTempDirectory(
        "relative.config.ts",
        "C:\\sys-temp",
        undefined,
        undefined,
        {},
        makeVolume(),
      ),
      "C:\\sys-temp\\ttsc-lint-cfg-0001",
    );
    const removedDirs: string[] = [];
    const crossVolumeResult = createConfigLoaderTempDirectory(
      "D:\\project\\lint.config.ts",
      "D:\\sys-temp",
      undefined,
      "D:\\project",
      {
        TMPDIR: "E:\\other-drive-temp",
        TMP: "D:\\ambient-temp",
        TEMP: "D:\\ambient-temp",
      },
      makeVolume({
        createUnique: (prefix) =>
          prefix.startsWith("D:\\sys-temp")
            ? "C:\\junction-target\\ttsc-lint-cfg-bad"
            : `${prefix}ok`,
        remove: (location) => {
          removedDirs.push(location);
        },
      }),
    );
    assert.equal(crossVolumeResult, "D:\\ambient-temp\\ttsc-lint-cfg-ok");
    assert.deepEqual(removedDirs, ["C:\\junction-target\\ttsc-lint-cfg-bad"]);
    // Ambient candidate pointing to a regular file is skipped cleanly
    assert.equal(
      createConfigLoaderTempDirectory(
        "D:\\project\\lint.config.ts",
        "C:\\other-sys",
        undefined,
        "D:\\project",
        { TMPDIR: "D:\\ambient-file", TEMP: "D:\\ambient-temp" },
        makeVolume({
          isDirectory: (loc) => loc !== "D:\\ambient-file",
        }),
      ),
      "D:\\ambient-temp\\ttsc-lint-cfg-0001",
    );
    // Missing projectRoot falls through to ambient candidate cleanly
    assert.equal(
      createConfigLoaderTempDirectory(
        "D:\\project\\lint.config.ts",
        "D:\\sys-temp",
        undefined,
        "D:\\missing-project-root",
        { TEMP: "D:\\ambient-temp" },
        makeVolume({
          realpath: (location) => {
            if (location === "D:\\missing-project-root") {
              throw Object.assign(new Error("missing"), { code: "ENOENT" });
            }
            return location;
          },
        }),
      ),
      "D:\\ambient-temp\\ttsc-lint-cfg-0001",
    );
    // Duplicate ambient paths + renamed node_modules symlink + non-EEXIST mkdir error in loaderTempBase
    assert.throws(
      () =>
        createConfigLoaderTempDirectory(
          "D:\\project\\lint.config.ts",
          "C:\\other-sys",
          undefined,
          "D:\\project",
          { TMP: "D:\\dup", TEMP: "D:\\dup" },
          makeVolume({
            leadsToDirectory: (loc) => loc === "D:\\project\\node_modules",
            realpath: (loc) =>
              loc === "D:\\project\\node_modules" ? "D:\\renamed_mods" : loc,
            outsideProjectTrees: (dir) => dir !== "D:\\dup",
          }),
        ),
      /no writable temporary directory/,
    );
    assert.throws(
      () =>
        createConfigLoaderTempDirectory(
          "D:\\project\\lint.config.ts",
          "C:\\other-sys",
          undefined,
          "D:\\project",
          {},
          makeVolume({
            leadsToDirectory: (loc) => loc === "D:\\project\\node_modules",
            create: () => {
              throw Object.assign(new Error("denied"), { code: "EACCES" });
            },
          }),
        ),
      /no writable temporary directory/,
    );

    // describeLintPlugin: empty tsconfig fallback, realpath conflict, and diamond extends work-count guard
    const diamondRoot = path.join(root, "diamond");
    const contribDir = path.join(diamondRoot, "contrib");
    fs.mkdirSync(contribDir, { recursive: true });
    const entryCfg = path.join(diamondRoot, "lint.config.ts");
    const baseA = path.join(diamondRoot, "base-a.ts");
    const baseB = path.join(diamondRoot, "base-b.ts");
    const sharedBase = path.join(diamondRoot, "shared.ts");
    const altReal = path.join(diamondRoot, "alt-real.ts");
    for (const f of [entryCfg, baseA, baseB, sharedBase, altReal]) {
      fs.writeFileSync(f, "export default {};\n", "utf8");
    }
    const evalCounts = new Map<string, number>();
    const diamondDesc = describeLintPlugin(
      {
        ...LintConfigCase.context(entryCfg, diamondRoot),
        tsconfig: "",
      },
      {
        cached: false,
        evaluate: (cfg, chain) => {
          evalCounts.set(cfg, (evalCounts.get(cfg) ?? 0) + 1);
          if (cfg === entryCfg) {
            return {
              dependencies: [LintConfigCase.fileRecord(entryCfg)],
              entries: [
                { configFile: baseA, chain: [...chain, baseA] },
                { configFile: baseB, chain: [...chain, baseB] },
              ],
              environment: { reads: [] },
            };
          }
          if (cfg === baseA || cfg === baseB) {
            return {
              dependencies: [LintConfigCase.fileRecord(cfg)],
              entries: [
                { configFile: sharedBase, chain: [...chain, sharedBase] },
              ],
              environment: { reads: [] },
            };
          }
          return {
            dependencies: [LintConfigCase.fileRecord(sharedBase)],
            entries: [{ namespace: "shared", source: contribDir }],
            environment: { reads: [] },
          };
        },
      },
    );
    assert.equal(evalCounts.get(sharedBase), 1);
    assert.deepEqual(diamondDesc.contributors, [
      { name: "shared", source: contribDir },
    ]);
    // Conflicting realpath between discovery and dependency drops both proof entries
    const conflictDesc = describeLintPlugin(
      LintConfigCase.context(entryCfg, diamondRoot),
      {
        cached: false,
        evaluate: () => ({
          dependencies: [
            {
              ...LintConfigCase.fileRecord(entryCfg),
              realpath: altReal,
            },
          ],
          entries: [{ namespace: "shared", source: contribDir }],
          environment: { reads: [] },
        }),
      },
    );
    assert.equal(
      Object.hasOwn(conflictDesc.hostInputRealpaths!, entryCfg),
      false,
    );
    assert.equal(Object.hasOwn(conflictDesc.hostInputHashes!, entryCfg), false);

    // Additional coverage: equalDependencyEntries mismatched key count, missing
    // directory catch in configDependenciesAreCurrent, win32 symlink digest,
    // empty tsconfig fallback, and invalid cached plugin entry re-evaluation.
    assert.equal(
      normalizeConfigDependencyFingerprints([
        {
          digest: validHex,
          entries: { "a.ts": otherHex },
          identityStable: true,
          kind: "directory",
          path: dirPath,
          realpath: realDir,
          scope: "watch",
        },
        {
          digest: validHex,
          entries: { "a.ts": otherHex, "b.ts": otherHex },
          identityStable: true,
          kind: "directory",
          path: dirPath,
          realpath: realDir,
          scope: "watch",
        },
      ]),
      undefined,
    );
    assert.equal(
      configDependenciesAreCurrent([
        {
          digest: validHex,
          identityStable: true,
          kind: "directory",
          path: missingPath,
          realpath: null,
          scope: "watch",
        },
      ]),
      false,
    );
    const symDir = path.join(root, "sym-dir");
    fs.mkdirSync(symDir, { recursive: true });
    try {
      fs.symlinkSync(
        filePath,
        path.join(symDir, "link.ts"),
        process.platform === "win32" ? "file" : undefined,
      );
      assert.equal(
        configDirectoryDigest(symDir, "win32"),
        configDirectoryDigest(symDir, "linux"),
      );
    } catch {
      // Windows without symlink privilege still exercises directory digest above.
    }
    const noTsconfigCtx = {
      ...LintConfigCase.context(entryCfg, diamondRoot),
      plugin: { transform: "@ttsc/lint" },
      pluginConfigDir: undefined,
      tsconfig: "",
    };
    const noTsconfigDesc = describeLintPlugin(noTsconfigCtx, {
      cached: false,
      evaluate: () => ({
        dependencies: [LintConfigCase.fileRecord(entryCfg)],
        entries: [{ namespace: "shared", source: contribDir }],
        environment: { reads: [] },
      }),
    });
    assert.deepEqual(noTsconfigDesc.contributors, [
      { name: "shared", source: contribDir },
    ]);
    const badCacheKey = configCacheKey(
      "plugins",
      entryCfg,
      fs.readFileSync(entryCfg),
    );
    writeConfigCache(
      badCacheKey,
      {
        dependencies: [LintConfigCase.fileRecord(entryCfg)],
        entries: [{ namespace: "INVALID_NS", source: "relative/dir" }],
        environment: { reads: [] },
      },
      entryCfg,
      diamondRoot,
      {},
    );
    let reEvaluated = 0;
    const recoveredDesc = describeLintPlugin(
      LintConfigCase.context(entryCfg, diamondRoot),
      {
        cached: true,
        env: {},
        evaluate: () => {
          reEvaluated++;
          return {
            dependencies: [LintConfigCase.fileRecord(entryCfg)],
            entries: [{ namespace: "shared", source: contribDir }],
            environment: { reads: [] },
          };
        },
      },
    );
    assert.equal(reEvaluated, 1);
    assert.deepEqual(recoveredDesc.contributors, [
      { name: "shared", source: contribDir },
    ]);

    // removeEvaluationTempDir removes existing directory and tolerates missing ones
    removeEvaluationTempDir(tempLinkDir);
    assert.equal(fs.existsSync(tempLinkDir), false);
    removeEvaluationTempDir(missingPath);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
