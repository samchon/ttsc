import type { TtscBunLoaderOptions } from "./TtscBunLoaderOptions";
import { bunRuntime } from "./bunRuntime";
import { registerOptions } from "./registerOptions";

/**
 * Register the ttsc transform as a Bun **runtime** plugin.
 *
 * The other `@ttsc/unplugin/*` adapters cover bundlers (`Bun.build`, Vite,
 * Webpack, …). This entry is the runtime counterpart: loading it registers the
 * same transform on Bun's module loader, so `bun run` / `bun test` apply ttsc
 * plugins (e.g. typia's `typia/lib/transform`) as files are imported, with no
 * bundling step. Wire it up once via a `bunfig.toml` preload entry — `preload =
 * ["@ttsc/unplugin/bun-register"]` — or imperatively with `import
 * "@ttsc/unplugin/bun-register"`. Options are read from the nearest
 * `tsconfig.json`, identical to the bundler adapters.
 *
 * The first call registers one loader. Calls before its first transformable
 * TypeScript load use last-call-wins and capture options by value, so an
 * explicit call right after importing this module replaces the preload defaults
 * without installing a shadowing loader. Entering the first such load locks
 * that snapshot synchronously. Later calls with a structurally identical value
 * are idempotent; a different value throws rather than pretending a resolved
 * loader changed configuration.
 *
 * The `filter` option selects the project modules ttsc transforms and is
 * described by `TtscBunLoaderOptions`. It is an ordinary option for snapshots,
 * so a later call with an equal filter is idempotent. The first TypeScript
 * module outside `node_modules` locks the snapshot whether or not the filter
 * selects it.
 *
 * @throws When called explicitly off the Bun runtime, when options are not
 *   structured-cloneable, when `filter` holds a value that is not a RegExp, or
 *   when a different option value is supplied after the first load. The
 *   import-time registration of the entry stays silent off Bun so the module is
 *   harmless to import from Node (tests, tooling).
 * @evidence contracts/common.md#principled-implementation
 *   The running process decides whether a Bun runtime exists; registerOptions
 *   then owns snapshots, the lock and installation on that runtime.
 * @evidence contracts/common.md#clear-and-simple-design
 *   The entry only detects the capability and delegates, so the public
 *   signature carries no runtime parameter.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   An off-runtime call reports an unsupported request; it does not patch Bun
 *   or pretend that a loader was registered.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native paragraphs distinguish preload and explicit registration, option
 *   locking and thrown failures; separated tags follow documentation guidance.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation
 *   Performs no filesystem, path or process operation of its own.
 * @evidence contracts/performance.md#efficient-algorithms
 *   One property lookup precedes registerOptions, which pays for cloning and,
 *   after the lock, comparing the supplied option graph.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Every call passes the same runtime object, by which registerOptions finds
 *   the one shared registration.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Retains nothing itself. registerOptions keeps the detached snapshot in
 *   runtime state for the runtime session.
 */
export function register(options?: TtscBunLoaderOptions): void {
  const runtime = bunRuntime();
  if (runtime === undefined) {
    throw new Error(
      "@ttsc/unplugin/bun-register must run under the Bun runtime " +
        "(globalThis.Bun.plugin is unavailable). Use a bundler adapter such as " +
        "@ttsc/unplugin/vite for non-Bun toolchains.",
    );
  }
  registerOptions(runtime, options);
}
