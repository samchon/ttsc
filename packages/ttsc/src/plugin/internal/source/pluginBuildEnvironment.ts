import { CompilerLine } from "./CompilerLine";
import { CompilerTarget } from "./CompilerTarget";
import { GoToolResolution } from "./GoToolResolution";
import type { PluginBuildEnvironmentWitness } from "./PluginBuildEnvironmentWitness";
import type { PluginContentIdentities } from "./PluginContentIdentities";
import { readPluginBuildEnvironment } from "./readPluginBuildEnvironment";
import { resolveGoCompiler } from "./resolveGoCompiler";

/**
 * The digest of the environment a plugin build in `directory` is keyed on: the
 * Go compiler the build resolves there, the Go build environment `go env`
 * reports there, and the external toolchain environment
 * (`hashPluginBuildEnvironment`).
 *
 * The compiler is resolved as the build resolves it (`resolveGoCompiler`, then
 * the toolchain `directory` selects), so for a plugin's own module root this is
 * the selected identity used by its binary key; it does not certify arbitrary
 * unobserved tool/launcher inputs. A normal reading probes `go env` and reads
 * the packaged SDK identity or walks external GOROOT metadata. Witnessing a
 * newly selected environment file can repeat the probe to observe it before
 * reading. Compiler identity reuses a path-and-metadata memo; a changed
 * external SDK manifest rehashes all contributing content rather than only
 * edited files. A supplied record store lets a new process take the whole
 * reading from the record a previous process left while everything it depended
 * on still holds (`readPluginBuildEnvironment`), and otherwise the SDK and
 * executable digests from records instead of their bytes.
 *
 * @param directory The directory a build runs `go` in.
 * @param env The caller environment, `process.env` by default. Compiler tag
 *   selection runs before the build reading, just as it does in the loader.
 * @param witness Receives the paths the reading depends on and no variable
 *   carries (`hashPluginBuildEnvironment`).
 * @param identities Record store that lets a new process prove the SDK and
 *   executables from metadata (#1722).
 * @param currentReadings Optional caller-owned map sharing current native
 *   witness observations across one synchronous batch of recorded-answer
 *   checks.
 * @param projectRoot Where compiler tag selection reads stored Go flags.
 * @param batchFlags Selection already witnessed by the request owner.
 * @evidence contracts/common.md#principled-implementation The digest uses the same resolved compiler and environment serializer as the binary key, so reported toolchain state denotes the inputs actually used by the build.
 * @evidence contracts/common.md#clear-and-simple-design Compiler selection, executable resolution and hashing each stay with their owning helper; this function only composes one environment reading.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The result comes from real Go/environment inputs, not a fixed compiler version or a caller-specific substitute.
 * @evidence contracts/common.md#meaningful-documentation Native documentation identifies the module-directory meaning, cost and witness output, with parameter descriptions and separated acknowledgment tags.
 * @evidence contracts/portability.md#os-neutral-implementation Executable identity is resolved before probing, and Node filesystem/process boundaries implement native spelling rather than assuming Windows or POSIX paths are interchangeable.
 * @evidence contracts/performance.md#efficient-algorithms The wrapper resolves the compiler/tool under the supplied environment before delegating full environment hashing. Native resolution/probes, SDK metadata/name/path sorting and changed-manifest full content reads contribute cost; the final hash output is fixed-width but streamed identity/input text and full-file buffers are not. No independent duplicate source-directory digest scan is added here.
 *
 * @evidence contracts/performance.md#reuse-equivalent-work With a record store, a reading is shared across processes under the variables the Go tool receives and its witness (`readPluginBuildEnvironment`), and an optional synchronous batch map shares current witness stat observations across directories checked together; without one the Go probes run on every call. processPluginBuildEnvironment owns reuse of the whole reading within a process.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Its digest and filesystem adapter are call-local; retained compiler/content memo ownership belongs to the hasher.
 */
export function pluginBuildEnvironment(
  directory: string,
  env: NodeJS.ProcessEnv = process.env,
  witness?: PluginBuildEnvironmentWitness.Record,
  identities?: PluginContentIdentities.Store,
  currentReadings?: Map<string, string>,
  projectRoot?: string,
  batchFlags?: string | null,
): string {
  // Replay the same tag selection that precedes package and build admission.
  env = CompilerTarget.buildEnv(
    env,
    CompilerLine.NEWEST,
    projectRoot ?? directory,
    identities,
    undefined,
    witness,
    batchFlags,
  );
  const goBinary = GoToolResolution.resolveGoToolForBuild(
    resolveGoCompiler(env).binary,
    env,
    directory,
    witness,
  );
  return readPluginBuildEnvironment(
    goBinary,
    directory,
    env,
    witness,
    identities,
    currentReadings,
    projectRoot,
  );
}
