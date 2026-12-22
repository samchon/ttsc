import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../compiler/internal/sharedHost/SidecarEnvironment";

/**
 * Resolve the platform-specific ttscserver binary path. Looks first at the
 * TTSCSERVER_BINARY environment override when absolute, then at the shipped
 * per-platform npm package (`@ttsc/<platform>-<arch>/bin/ttscserver`), then at
 * the local-build fallback under this package's `native/` directory.
 *
 * A relative override is ignored. Selected overrides are not checked for file
 * existence or executability here; the server launcher owns actual startup.
 * Native package-root realpath failures can propagate during local lookup.
 * Mirrors `resolveBinary` for the ttsc helper so editors that install ttsc via
 * pnpm see the LSP host alongside the existing helper.
 *
 * @evidence contracts/common.md#principled-implementation An absolute caller override precedes the host platform/architecture package and then the real package-relative development binary, preserving deployment precedence.
 * @evidence contracts/common.md#clear-and-simple-design Executable discovery returns a path or absence; helpers isolate package-root resolution and the local-build candidate without starting the server.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The local fallback addresses an actual source-checkout layout, and .exe is a native executable naming distinction rather than a consumer exception.
 * @evidence contracts/common.md#meaningful-documentation Native prose states search order, override requirements and local-development fallback; absence remains explicit in the return type.
 * @evidence contracts/portability.md#os-neutral-implementation Node's host platform/architecture select the shipped executable; shared environment lookup follows Windows name aliases while POSIX names stay exact. Native path/realpath operations anchor local lookup without inferring filesystem case policy from an OS name.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This locator retains no history or child/observer handle; returned path ownership transfers to the caller. Node module-resolution state belongs to the module loader.
 * @evidence contracts/performance.md#efficient-algorithms Ordered lookup reads environment names, resolves a platform package and otherwise performs native realpath/existence lookup for a local candidate. Windows environment key scan, path/module ancestry and text/native lookup costs are delegated and uncapped here; no descendant corpus is enumerated.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Current environment/module/native lookup selects one path; this locator establishes no persistent availability proof or cross-call result coordinator.
 */
export function resolveTtscserverBinary(
  opts: {
    env?: NodeJS.ProcessEnv;

    /** Whether the package-local build output exists. */
    exists?: (file: string) => boolean;

    /** Find the file of an installed package, throwing when it is absent. */
    installed?: (specifier: string) => string;

    platform?: NodeJS.Platform;
  } = {},
): string | null {
  const env = opts.env ?? process.env;
  const explicit = SidecarEnvironment.read(env, "TTSCSERVER_BINARY");
  if (explicit && path.isAbsolute(explicit)) {
    return explicit;
  }

  const platform = opts.platform ?? process.platform;
  const name = platform === "win32" ? "ttscserver.exe" : "ttscserver";
  try {
    return (opts.installed ?? require.resolve)(
      `@ttsc/${platform}-${process.arch}/bin/${name}`,
    );
  } catch {
    /* fall through to local lookup */
  }

  const local = path.resolve(packageRootDir(), "..", "native", name);
  return (opts.exists ?? fs.existsSync)(local) ? local : null;
}

function packageRootDir(): string {
  const moduleDir = path.resolve(__dirname, "..", "..");
  // Prefer the faster native variant; fall back to the JS implementation on
  // platforms (or environments) where `realpathSync.native` is unavailable.
  return fs.realpathSync.native?.(moduleDir) ?? fs.realpathSync(moduleDir);
}
