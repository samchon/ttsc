import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { inheritedSidecarEnv } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/inheritedSidecarEnv";
import { publishLinkedTransformPlugins } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/publishLinkedTransformPlugins";

/**
 * Verifies a sidecar environment carries this invocation's compiler and linked
 * plugins and content-identity scratch root, never an outer ttsc run's.
 *
 * Every sidecar env starts from `process.env`. The child constructors gave an
 * inherited `TTSC_TSGO_BINARY` priority over the compiler the invocation
 * resolved, although `resolveTsgo` ranks an explicit binary first, so a parent
 * compiling with B handed its hosts A. They also set `TTSC_LINKED_PLUGINS_JSON`
 * only when this invocation linked plugins, so a nested build with none
 * inherited the outer manifest, and the Go host ran plugins it never chose or
 * failed parsing a payload it did not own.
 *
 * An inherited batch marker would tune a resident host's collector for one
 * command, and inherited compiler arguments or a wrapper's config would change
 * what a nested build compiles.
 *
 * 1. Give an inherited environment holding an outer compiler, compilation
 *    snapshot, publication switch, invalid linked manifest, batch marker,
 *    compiler arguments and config owner, and a stale record root in the
 *    composer input.
 * 2. Build a check-host env, a transform-host env with no linked plugins, and a
 *    descriptor-evaluation env with an explicit compiler.
 * 3. Assert each carries the resolved compiler and no inherited manifest, record
 *    root, snapshot or publication switch, while a caller-named manifest,
 *    snapshot and switch, opened record store and this invocation's linked list
 *    survive. Completion tokens are always cleared, including an explicit
 *    caller value in the descriptor environment.
 * 4. Require the batch marker on one-shot commands alone, and the arguments and
 *    config only of a caller that names them.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls composeNativePluginEnv, inheritedSidecarEnv and publishLinkedTransformPlugins with an outer compiler, stale record root and invalid manifest. Requires the selected compiler, correct snapshot and store, selected linked-plugin contents and current caller's analysis options.
 * @evidence contracts/testing.md#independent-expectations Literal outer, selected, caller and descriptor compiler identities establish invocation precedence independently of composition. The explicit authored plugin DTO establishes the linked list without reading it back as an expected result.
 * @evidence contracts/testing.md#distinguishing-cases Check and transform stages reject stale inherited state. The test distinguishes absent and opened record stores, explicit and inherited compiler selection, caller versus generated manifests, explicit analysis options versus stale inherited ones, one-shot versus resident commands under a contradicting caller marker, and inherited versus declared compiler arguments and config owners.
 * @evidence contracts/testing.md#execution-ownership This named source unit invokes the real pure composer with already-layered environment and selected Node identity in its Node process. Production nativePluginEnv still owns executable runtime discovery; this case supplies the inherited environment, starts no subprocess and installs no consumer.
 */
export const test_ttsc_sidecar_env_owns_the_compiler_and_linked_plugin_manifest =
  (): void => {
    // What an outer run published for its own compiler arguments and config.
    const outerRun = {
      TTSC_PRIVATE_CONFIG_OVERLAY: "/outer/overlay.json",
      TTSC_SEMANTIC_CONFIG_PATH: "/outer/tsconfig.json",
      TTSC_TSGO_ARGS: '["--strict"]',
      TTSC_TSGO_ARGS_CWD: "/outer",
    };
    const inherited = SidecarEnvironment.merge(process.env, {
      ...outerRun,
      TTSC_BATCH: "1",
      TTSC_COMPILATION_SNAPSHOT: "/outer/snapshot.json",
      TTSC_COMPILATION_SNAPSHOT_PUBLISH: "0",
      TTSC_LINKED_PLUGINS_JSON: "{not json",
      TTSC_NODE_BINARY: "/outer/node",
      TTSC_TSGO_BINARY: "/outer/tsgo",
    });
    const inherit = (caller?: NodeJS.ProcessEnv, tsgo?: string) =>
      inheritedSidecarEnv(caller, tsgo, inherited);
    const requireRun = (
      env: NodeJS.ProcessEnv,
      expected: NodeJS.ProcessEnv,
      message: string,
    ): void => {
      for (const name of Object.keys(outerRun))
        assert.equal(env[name], expected[name], `${message} ${name}`);
    };
    const projectRoot = os.tmpdir();
    const tsconfig = path.join(projectRoot, "tsconfig.json");
    const project = {
      configPaths: [tsconfig],
      compilerOptions: { plugins: [] },
      identity: {
        invocationCwd: projectRoot,
        logicalConfigPath: tsconfig,
        logicalProjectRoot: projectRoot,
        physicalConfigPath: tsconfig,
        physicalProjectRoot: projectRoot,
      },
      path: tsconfig,
      pluginBaseDirs: [],
      root: projectRoot,
    };
    const execution: Parameters<
      typeof BuildExecution.composeNativePluginEnv
    >[2] = {
      compilerSelection: {
        args: [],
        assignments: new Map(),
        passthrough: [],
        compilerArgsCwd: projectRoot,
        inspectionError: undefined,
        observations: new Map(),
        project,
        projectGuard: [],
      },
      cwd: projectRoot,
      nativePlugins: [],
      pluginConfigDir: undefined,
      pluginSetupFailure: undefined,
      project,
      projectNoEmit: false,
      projectRoot,
      rewriteRelativeImportExtensionsForEmit: false,
      tsgo: {
        binary: "/selected/tsgo",
        packageJson: "",
        packageRoot: "/selected",
        version: "custom",
      },
      tsconfig,
    };
    const plugin = (
      stage: "check" | "transform",
    ): NonNullable<
      Parameters<typeof BuildExecution.composeNativePluginEnv>[4]
    > => ({
      binary: "/selected/host",
      config: {},
      kind: "executable",
      source: "/selected/source",
      stage,
    });

    // Count the caller and destination separately. An invocation may observe
    // the caller again, but its channels must share that observation.
    const caller = { TTSC_SEMANTIC_CONFIG_PATH: "/first" };
    let reads = 0;
    const counted = new Proxy(caller, {
      ownKeys(target) {
        ++reads;
        return Reflect.ownKeys(target);
      },
    });
    assert.equal(inherit(counted).TTSC_SEMANTIC_CONFIG_PATH, "/first");
    assert.equal(reads, 1, "one caller scan including the merge");
    caller.TTSC_SEMANTIC_CONFIG_PATH = "/second";
    let destinations = 0;
    const target = new Proxy<NodeJS.ProcessEnv>(
      { ttsc_semantic_config_path: "/stale", OTHER: "keep" },
      {
        ownKeys(value) {
          ++destinations;
          return Reflect.ownKeys(value);
        },
      },
    );
    reads = 0;
    const composed = BuildExecution.composeNativePluginEnv(
      target,
      counted,
      execution,
      "/selected/node",
      plugin("transform"),
    );
    assert.equal(composed, target);
    assert.equal(composed.OTHER, "keep");
    assert.equal(composed.TTSC_SEMANTIC_CONFIG_PATH, "/second");
    const windows = process.platform === "win32";
    assert.equal(
      composed.ttsc_semantic_config_path,
      windows ? undefined : "/stale",
    );
    assert.equal(reads, windows ? 1 : 0, "caller names");
    assert.equal(destinations, windows ? 1 : 0, "destination aliases");
    const aliases = inherit({
      ttsc_tsgo_args: "lower",
      TTSC_TSGO_ARGS: "",
      ttsc_tsgo_args_cwd: "other",
      TTSC_TSGO_ARGS_CWD: undefined,
    });
    assert.equal(aliases.TTSC_TSGO_ARGS, "");
    assert.equal(Object.hasOwn(aliases, "TTSC_TSGO_ARGS_CWD"), false);
    assert.equal(aliases.ttsc_tsgo_args, windows ? undefined : "lower");
    assert.equal(aliases.ttsc_tsgo_args_cwd, windows ? undefined : "other");

    for (const stage of ["check", "transform"] as const) {
      const env = BuildExecution.composeNativePluginEnv(
        SidecarEnvironment.merge(inherited, {
          TTSC_NATIVE_PLUGIN_RECORD_ROOT: "/outer/cache",
          TTSC_DIAGNOSTICS_COMPLETION_TOKEN: "ttsc:diagnostics-complete:outer",
          ttsc_diagnostics_completion_token: "lowercase-outer",
        }),
        undefined,
        execution,
        "/selected/node",
        plugin(stage),
      );
      assert.equal(env.TTSC_TSGO_BINARY, "/selected/tsgo", stage);
      assert.equal(env.TTSC_COMPILATION_SNAPSHOT, undefined, stage);
      assert.equal(env.TTSC_COMPILATION_SNAPSHOT_PUBLISH, undefined, stage);
      assert.equal(env.TTSC_LINKED_PLUGINS_JSON, undefined, stage);
      assert.equal(env.TTSC_NATIVE_PLUGIN_RECORD_ROOT, undefined, stage);
      assert.equal(env.TTSC_NODE_BINARY, "/selected/node", stage);
      assert.equal(env.TTSC_DIAGNOSTICS_COMPLETION_TOKEN, undefined, stage);
      assert.equal(
        env.ttsc_diagnostics_completion_token,
        process.platform === "win32" ? undefined : "lowercase-outer",
        stage,
      );
      requireRun(env, {}, stage);
      assert.equal(env.TTSC_BATCH, undefined, `resident ${stage}`);

      // A one-shot command is marked, a resident one never, whatever its
      // caller says; the caller's own compiler arguments and config stay.
      for (const [batch, caller, expected] of [
        [true, "0", "1"],
        [false, "1", undefined],
      ] as const) {
        const named = {
          TTSC_BATCH: caller,
          TTSC_SEMANTIC_CONFIG_PATH: "/project/tsconfig.json",
          TTSC_TSGO_ARGS: '["--noImplicitAny"]',
        };
        const own = BuildExecution.composeNativePluginEnv(
          SidecarEnvironment.merge(inherited, named),
          named,
          execution,
          "/selected/node",
          plugin(stage),
          undefined,
          batch,
        );
        assert.equal(own.TTSC_BATCH, expected, `${stage} ${batch}`);
        requireRun(own, named, `${stage} caller`);
      }
    }
    const withStore = BuildExecution.composeNativePluginEnv(
      SidecarEnvironment.merge(inherited, {
        TTSC_NATIVE_PLUGIN_RECORD_ROOT: "/outer/cache",
      }),
      undefined,
      {
        ...execution,
        identities: {
          root: "/selected/cache",
          references: new Map<bigint, bigint>(),
          listings: new Set<bigint>(),
          version: "test",
        },
      },
      "/selected/node",
      plugin("check"),
    );
    assert.equal(withStore.TTSC_NATIVE_PLUGIN_RECORD_ROOT, "/selected/cache");
    const overridden = BuildExecution.composeNativePluginEnv(
      SidecarEnvironment.merge(inherited, {
        TTSC_TSGO_BINARY: "/caller/tsgo",
      }),
      { TTSC_TSGO_BINARY: "/caller/tsgo" },
      execution,
      "/selected/node",
      plugin("check"),
    );
    assert.equal(overridden.TTSC_TSGO_BINARY, "/selected/tsgo");

    const descriptor = inherit(
      {
        TTSC_DIAGNOSTICS_COMPLETION_TOKEN: "ttsc:diagnostics-complete:outer",
      },
      "/explicit/tsgo",
    );
    assert.equal(descriptor.TTSC_TSGO_BINARY, "/explicit/tsgo");
    assert.equal(descriptor.TTSC_LINKED_PLUGINS_JSON, undefined);
    assert.equal(descriptor.TTSC_COMPILATION_SNAPSHOT, undefined);
    assert.equal(descriptor.TTSC_COMPILATION_SNAPSHOT_PUBLISH, undefined);
    assert.equal(descriptor.TTSC_BATCH, undefined);
    requireRun(descriptor, {}, "descriptor");
    const declared = {
      TTSC_BATCH: "1",
      TTSC_PRIVATE_CONFIG_OVERLAY: "/project/overlay.json",
      TTSC_SEMANTIC_CONFIG_PATH: "/project/tsconfig.json",
      TTSC_TSGO_ARGS: '["--strict"]',
      TTSC_TSGO_ARGS_CWD: "/project",
      UNRELATED: "kept",
    };
    const kept = inherit(declared);
    requireRun(kept, declared, "declared");
    assert.equal(kept.TTSC_BATCH, undefined);
    assert.equal(kept.UNRELATED, "kept");
    const lastStage = inherit({
      TTSC_COMPILATION_SNAPSHOT: "/own/snapshot.json",
      TTSC_COMPILATION_SNAPSHOT_PUBLISH: "0",
    });
    assert.equal(lastStage.TTSC_COMPILATION_SNAPSHOT_PUBLISH, "0");
    assert.equal(descriptor.TTSC_DIAGNOSTICS_COMPLETION_TOKEN, undefined);
    assert.equal(
      inherit({ TTSC_COMPILATION_SNAPSHOT: "/own/snapshot.json" })
        .TTSC_COMPILATION_SNAPSHOT,
      "/own/snapshot.json",
    );
    assert.equal(
      inherit().TTSC_TSGO_BINARY,
      "/outer/tsgo",
      "with no explicit compiler the inherited override still applies",
    );

    const named: NodeJS.ProcessEnv = {
      TTSC_LINKED_PLUGINS_JSON: "[]",
      TTSC_LINKED_TRANSFORM_PROJECTS: "outer.json",
      TTSC_LINKED_CHECK_DIAGNOSTICS: "outer",
    };
    publishLinkedTransformPlugins(
      SidecarEnvironment.channels(named, {
        TTSC_LINKED_PLUGINS_JSON: "[]",
        TTSC_LINKED_TRANSFORM_PROJECTS: "current.json",
        TTSC_LINKED_CHECK_DIAGNOSTICS: "1",
      }),
      [],
    );
    assert.equal(named.TTSC_LINKED_PLUGINS_JSON, "[]");
    assert.equal(named.TTSC_LINKED_TRANSFORM_PROJECTS, "current.json");
    assert.equal(named.TTSC_LINKED_CHECK_DIAGNOSTICS, "1");

    const own: NodeJS.ProcessEnv = {
      TTSC_LINKED_PLUGINS_JSON: "{not json",
      TTSC_LINKED_TRANSFORM_PROJECTS: "outer.json",
      TTSC_LINKED_CHECK_DIAGNOSTICS: "1",
    };
    publishLinkedTransformPlugins(SidecarEnvironment.channels(own, undefined), [
      {
        binary: "/selected/linked-host",
        source: "/selected/linked-source",
        kind: "linked",
        config: { transform: "x" },
        name: "linked",
        stage: "transform",
      },
    ]);
    assert.deepEqual(JSON.parse(own.TTSC_LINKED_PLUGINS_JSON!), [
      { config: { transform: "x" }, name: "linked", stage: "transform" },
    ]);
    assert.equal(own.TTSC_LINKED_TRANSFORM_PROJECTS, undefined);
    assert.equal(own.TTSC_LINKED_CHECK_DIAGNOSTICS, undefined);
  };
