import { TestProject } from "@ttsc/testing";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Runtime import helpers for the Metro source units.
 *
 * Authored owners are loaded under the unit loader. A config call and a worker
 * each get an environment of their own, so nothing native starts and nothing of
 * this process is replaced.
 */
export namespace TestMetroRuntime {
  /** `withTtsc` publishing into `environment`, with a session it only counts. */
  export async function configure(): Promise<{
    environment: NodeJS.ProcessEnv;
    sessions: () => number;
    withTtsc: (config: any, options?: any) => any;
  }> {
    const { withTtsc } = await loadIndex();
    const environment: NodeJS.ProcessEnv = {};
    let sessions = 0;
    return {
      environment,
      sessions: () => sessions,
      withTtsc: (config, options) =>
        withTtsc(config, options, {
          environment,
          openSession: () => void ++sessions,
        }),
    };
  }

  /**
   * Authored owners are loaded from source so the unit exercises the code under
   * review.
   */
  function runtimeUrl(entry: string): string {
    return pathToFileURL(
      path.resolve(
        TestProject.WORKSPACE_ROOT,
        "packages/metro/src",
        `${entry}.ts`,
      ),
    ).href;
  }

  /** Load the package entry (`withTtsc`, types). */
  export async function loadIndex(): Promise<any> {
    return import(runtimeUrl("index"));
  }

  /**
   * Load the internal options module (`serializeOptions`,
   * `resolveOptionsFromEnv`, `ENV_KEY`).
   */
  export async function loadOptions(): Promise<any> {
    return import(runtimeUrl("core/options"));
  }

  /**
   * Load the internal fingerprint module (`prepareSnapshot`,
   * `computeProjectFingerprint`, `readSnapshotState`).
   */
  export async function loadFingerprint(): Promise<any> {
    return import(runtimeUrl("core/fingerprint"));
  }

  /** Load the worker transformer wrapper (`transform`, `getCacheKey`). */
  export async function loadWorker(): Promise<any> {
    return import(runtimeUrl("worker"));
  }

  let freshCounter = 0;

  /**
   * Load a fresh instance of the fingerprint module, without the snapshot
   * failures the shared instance remembers.
   */
  export async function loadFreshFingerprint(): Promise<any> {
    freshCounter += 1;
    return import(`${runtimeUrl("core/fingerprint")}?case=${freshCounter}`);
  }

  /**
   * Write a worker module that Metro would name in `transformerPath`, and hand
   * its callbacks to `bridge`.
   *
   * The adapter loads the same instance, because Node keeps one module per
   * file, so the callbacks reach it without a global.
   */
  export function writeWorker(
    file: string,
    bridge: {
      transform: (...args: any[]) => Promise<unknown>;
      getCacheKey?: (...args: unknown[]) => string;
    },
  ): string {
    fs.writeFileSync(file, "module.exports = {};\n", "utf8");
    Object.assign(createRequire(file)(file) as object, bridge);
    return file;
  }

  let fakeUpstreamPath: string | undefined;
  let fakeUpstreamNoCacheKeyPath: string | undefined;

  /**
   * Write (once) a fake upstream Metro transformer and return its absolute
   * path.
   *
   * `transform` echoes everything it receives back inside the returned `ast`,
   * so a test can assert exactly what the ttsc stage handed downstream.
   * `getCacheKey` echoes its forwarded arguments, so a test can prove the args
   * (e.g. `projectRoot`) reach the upstream key.
   */
  export function fakeUpstreamPathOnDisk(): string {
    if (fakeUpstreamPath !== undefined) {
      return fakeUpstreamPath;
    }
    const dir = TestProject.tmpdir("ttsc-metro-upstream-");
    const file = path.join(dir, "upstream.cjs");
    fs.writeFileSync(
      file,
      [
        "exports.transform = async function (params) {",
        "  return {",
        "    ast: {",
        "      __fakeUpstream: true,",
        "      src: params.src,",
        "      filename: params.filename,",
        "      options: params.options,",
        "      plugins: params.plugins,",
        "    },",
        "  };",
        "};",
        "exports.getCacheKey = function (...args) {",
        '  return "fake-upstream:" + JSON.stringify(args[0] ?? null);',
        "};",
        "",
      ].join("\n"),
      "utf8",
    );
    fakeUpstreamPath = file;
    return file;
  }

  /**
   * A fake upstream that exports `transform` only (no `getCacheKey`), to
   * exercise the branch where the upstream contributes no cache key.
   */
  export function fakeUpstreamWithoutCacheKeyOnDisk(): string {
    if (fakeUpstreamNoCacheKeyPath !== undefined) {
      return fakeUpstreamNoCacheKeyPath;
    }
    const dir = TestProject.tmpdir("ttsc-metro-upstream-nokey-");
    const file = path.join(dir, "upstream.cjs");
    fs.writeFileSync(
      file,
      [
        "exports.transform = async function (params) {",
        "  return { ast: { __fakeUpstream: true, src: params.src } };",
        "};",
        "",
      ].join("\n"),
      "utf8",
    );
    fakeUpstreamNoCacheKeyPath = file;
    return file;
  }

  let fakeUpstreamThrowingCacheKeyPath: string | undefined;

  /**
   * A fake upstream whose `getCacheKey` throws, to exercise the inner catch in
   * `upstreamCacheKey` (a throwing upstream key must not crash cache keying).
   */
  export function fakeUpstreamThrowingCacheKeyOnDisk(): string {
    if (fakeUpstreamThrowingCacheKeyPath !== undefined) {
      return fakeUpstreamThrowingCacheKeyPath;
    }
    const dir = TestProject.tmpdir("ttsc-metro-upstream-throw-");
    const file = path.join(dir, "upstream.cjs");
    fs.writeFileSync(
      file,
      [
        "exports.transform = async function (params) {",
        "  return { ast: { __fakeUpstream: true, src: params.src } };",
        "};",
        "exports.getCacheKey = function () {",
        '  throw new Error("upstream getCacheKey boom");',
        "};",
        "",
      ].join("\n"),
      "utf8",
    );
    fakeUpstreamThrowingCacheKeyPath = file;
    return file;
  }

  /**
   * Run `body` with the callbacks of a worker of its own, which was started
   * with these options published.
   *
   * @param worker What else its environment holds, which is nothing by default,
   *   and the compiled projects its deliveries share.
   */
  export async function withTransformerEnv(
    options: Record<string, unknown>,
    body: (mod: any) => unknown,
    snapshotRunId?: string,
    {
      environment,
      generations,
    }: { environment?: NodeJS.ProcessEnv; generations?: unknown } = {},
  ): Promise<any> {
    const { ENV_KEY, serializeOptions } = await loadOptions();
    const { createTransformWorker } = await import(
      runtimeUrl("core/TransformWorker")
    );
    const { transform, transformKey } = await import(runtimeUrl("transformer"));
    const worker = createTransformWorker(
      { ...environment, [ENV_KEY]: serializeOptions(options, snapshotRunId) },
      generations,
    );
    return await body({
      getCacheKey: (...args: unknown[]) => transformKey(worker, args),
      transform: (params: unknown) => transform(params, worker),
    });
  }

  /**
   * Convenience over {@link withTransformerEnv}: run one transform and return
   * its result.
   */
  export async function runTransform(props: {
    options: Record<string, unknown>;
    params: {
      src: string;
      filename: string;
      options?: Record<string, unknown>;
      [key: string]: unknown;
    };
    snapshotRunId?: string;
  }): Promise<{ ast: Record<string, unknown> }> {
    return withTransformerEnv(
      props.options,
      (mod) => mod.transform({ options: {}, ...props.params }),
      props.snapshotRunId,
    );
  }
}
