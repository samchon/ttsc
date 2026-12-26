import fs from "node:fs";
import path from "node:path";

import { createFilesystemPathIdentityContext } from "../../../internal/pathIdentity/createFilesystemPathIdentityContext";
import type { PluginContentIdentities } from "../../../plugin/internal/source/PluginContentIdentities";
import { ProjectRootFiles } from "./ProjectRootFiles";
import { readJsoncFile } from "./readJsoncFile";
import { selectReferencedProject } from "./selectReferencedProject";

/**
 * The project that owns `file`: the discovered `tsconfig` itself, or the
 * project it references that contains the file.
 *
 * A solution-style config (`"files": []` plus `references`) owns no files; it
 * delegates them. Vite, Nx, and many monorepo templates generate that layout,
 * and a runner that stops at the nearest config compiles the file with the
 * solution's empty options while the editor, which follows the references,
 * shows no error. This lookup selects within the declared reference graph:
 *
 * 1. A config that declares no `references` owns the file. Nothing is spawned, so
 *    an ordinary project avoids compiler expansion but still reads its config.
 * 2. Otherwise, the config owns the file when its own root files contain it.
 * 3. Otherwise, each reference in declaration order: a referenced config that
 *    contains the file owns it; one that does not is searched through its own
 *    references, depth-first. A reference names a config file or a directory
 *    holding `tsconfig.json`, and a cycle is visited once.
 * 4. When no project contains the file, the discovered config is kept, so the file
 *    takes the same out-of-`include` lane it always did.
 *
 * Containment is the compiler's own answer, not a reimplementation of
 * `include`/`exclude` matching: `--showConfig` lists the root files a config
 * expands to, and each is compared with the file by filesystem identity.
 * `references` are read from the config itself, because TypeScript never
 * inherits them through `extends`. Read/parse failures supply no reference
 * edges; failed compiler invocations or malformed output supply no positive
 * membership observation. The original discovered config is then a fallback,
 * not proof that it contains the file. Identity comparisons use observed
 * realpaths and case capabilities, retaining best-effort spelling when native
 * identity lookup is unavailable.
 *
 * Graph observations are shared only within this lookup, unless the caller
 * hands in `expansions`. Only complete lists answer another lookup. A failed
 * refresh supersedes the old list and the next lookup asks again. A held
 * list and declaration can answer together only under the same config
 * signature (samchon/ttsc#3224).
 *
 * A config path cannot prove that inherited options, directory membership or
 * compiler inputs still match. A new file can trigger a fresh expansion. With
 * `records`, an expansion is answered from the store under every input the
 * compiler reads for it, so a later process asks no compiler either. The
 * callback observes direct config reads, not every inherited config or compiler
 * input consulted by expansion. Synchronous compiler work has no explicit
 * execution deadline in this operation.
 *
 * @param props.tsconfig - The config project discovery found for the file.
 * @param props.file - The file whose project is asked for.
 * @param props.binary - An explicit TypeScript-Go binary, when one was given.
 * @param props.env - Complete environment shared by compiler selection and
 *   root-file expansion; omission inherits the current process environment.
 * @param props.onConfig - Called with every config this reads, so a caller that
 *   fingerprints its inputs can record them.
 * @evidence contracts/common.md#principled-implementation Successful compiler showConfig supplies root membership observations, best-effort filesystem identity compares aliases, and visited identity keys terminate repeated graph states while declaration-order DFS selects the first observed containing project. Failed observations preserve the discovered fallback without certifying membership.
 * @evidence contracts/common.md#clear-and-simple-design Reference reading, compiler expansion and membership comparison have separate local responsibilities; discovery retains its original fallback when no referenced project contains the target.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Solution handling follows references and actual compiler root lists rather than guessed include patterns or named project layouts; stale cross-request answers are not preserved by compensating target checks.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs state ownership order, fallback, callbacks and lookup-scoped reuse, with parameter explanations separated from acknowledgments.
 * @evidence contracts/portability.md#os-neutral-implementation Node path operations select native config spellings, actual filesystem identity compares target and roots, and ProjectRootFiles owns compiler invocation rather than applying OS-name case guesses.
 * @evidence contracts/performance.md#efficient-algorithms Each distinct observed config identity key is visited once in the DFS and receives at most one expansion plus one ctime-based retry. A lookup without an owner costs one stat per kept expansion, and a second search only after an edit. Decoding indexes each reported root spelling once per expansion. Exact membership costs one set lookup; the first alias question of an expansion resolves its roots once. DFS stack depth follows the reference chain.
 * @evidence contracts/performance.md#reuse-equivalent-work Visited keys avoid repeated expansion within a lookup. Callers keep roots for their build lifetime or use records that prove compiler inputs. Discovery checks the config signature and drops superseded roots. A referenced project's expansion can vouch for a declaration only under the same signature. Best-effort identity can miss physical aliases.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Identity maps, visited keys and root observations are lookup-local; only caller-supplied maps retain anything, for the caller's lifetime: one root list and one declaration with its metadata signature per config. Synchronous expansion delegates capture cleanup to ProjectRootFiles and spawnNative's finally path, whose cleanup failures are suppressed; output storage and child duration have no configured ceiling here. A nonterminating child prevents the lookup from finishing, rather than being released by this graph traversal.
 */
export function resolveOwningProjectConfig(props: {
  /** Absolute or invocation-relative spelling of the discovered config. */
  tsconfig: string;

  /** Native target path whose root-file membership is being resolved. */
  file: string;

  /**
   * Explicit compiler executable; otherwise resolution selects the installed
   * compiler.
   */
  binary?: string;

  /** Complete environment for compiler selection and root-file expansion. */
  env?: NodeJS.ProcessEnv;

  /** Observe each directly read config, including ones with no reference edges. */
  onConfig?: (config: string) => void;

  /**
   * Expanded root files kept across lookups, by config path, for a caller whose
   * selected builds and compiler environment already hold for the same
   * lifetime: ttsx builds each owning project once per process
   * (samchon/ttsc#1747).
   */
  expansions?: Map<string, ProjectRootFiles.IRoots>;

  /**
   * What each read config declares as references, with the metadata it had when
   * read, kept across lookups by a caller that asks once per served module.
   * Only an edit of a config can change its declaration, so an unchanged one is
   * not read and parsed again (samchon/ttsc#1852, samchon/ttsc#2458). A
   * declared path is asked for until it names a config file. When a referenced
   * config's roots and declaration agree, only a lookup that found no owner
   * checks its metadata again (samchon/ttsc#2499).
   */
  configs?: Map<string, ConfigReading>;

  /** Configs the caller has just parsed, by path, which are not read again. */
  parsed?: ReadonlyMap<string, Readonly<Record<string, unknown>>>;

  /**
   * The record store that answers an expansion whose inputs did not move,
   * opened only when a config has to be expanded (samchon/ttsc#2455).
   */
  records?: () => PluginContentIdentities.Store | undefined;
}): string {
  const discovered = path.resolve(props.tsconfig);
  const discoveredReferences = readReferences(discovered, props);
  if (discoveredReferences.length === 0) return discovered;
  const identities = createFilesystemPathIdentityContext({
    throwOnRealpathError: false,
  });
  const file = path.resolve(props.file);
  let records: { store: PluginContentIdentities.Store | undefined } | undefined;
  /**
   * Compare a compiler root observation with this lookup's target identity.
   *
   * An exact spelling answers from the expansion's set, and an alias from the
   * physical identities resolved once for that expansion.
   */
  function listed(roots: ProjectRootFiles.IRoots): boolean {
    return ProjectRootFiles.lists(roots, file, identities);
  }

  /**
   * Ask whether one project's expanded roots contain the target, retrying once
   * when target metadata indicates creation during the expansion interval.
   *
   * This closure owns the bounded retry, while rootFiles owns compiler
   * execution and listed owns filesystem identity comparison. The ctime
   * observation is a race premise, not an atomic snapshot or an arbitrary
   * delay. Both attempts finish synchronously and only this call retains its
   * root observations.
   */
  function contains(config: string): boolean {
    const kept = props.expansions?.get(config);
    const roots = kept?.complete ? kept : expand(config);
    if (listed(roots)) return true;
    // Recent ctime permits one retry after a miss; it can reflect a metadata
    // change rather than creation and is not an atomic freshness proof. A kept
    // expansion taken before the file appeared is retried the same way.
    changedAt ??= ProjectRootFiles.changedAt(props.file);
    return changedAt >= roots.takenAt && listed(expand(config));
  }
  let changedAt: number | undefined;

  /** The identity key of a config, kept with its expansion. */
  function identity(config: string): string {
    return (
      props.expansions?.get(config)?.identity ?? identities.resolve(config).key
    );
  }

  /** Expand `config` now, and keep the expansion when the caller asked to. */
  function expand(config: string): ProjectRootFiles.IRoots {
    const signature =
      props.expansions === undefined ? undefined : configSignature(config);
    const roots = ProjectRootFiles.expand(
      config,
      props.binary,
      props.env,
      (records ??= { store: props.records?.() }).store,
    );
    if (props.expansions !== undefined) {
      roots.identity = identities.resolve(config).key;
      roots.signature = signature;
      props.expansions.set(config, roots);
    }
    return roots;
  }

  /** The first project found to contain the file, or undefined. */
  function select(references: readonly string[]): string | undefined {
    let found = false;
    visited.clear();
    const owner = selectReferencedProject(discovered, references, {
      identity,
      contains: (config) => {
        visited.add(config);
        return (found = contains(config));
      },
      readReferences: (config) => readReferences(config, props, "referenced"),
    });
    return found ? owner : undefined;
  }
  const visited = new Set<string>();
  const owner = select(discoveredReferences);
  if (owner !== undefined) return owner;

  // A kept expansion is not asked for while it answers. Before no project is
  // said to own the file, a config that the program edited since is asked again.
  let moved = false;
  for (const config of visited) {
    const kept = props.expansions?.get(config);
    if (kept === undefined || kept.signature === configSignature(config))
      continue;
    props.expansions!.delete(config);
    props.configs?.delete(config);
    moved = true;
  }
  return (
    (moved ? select(readReferences(discovered, props)) : undefined) ??
    discovered
  );
}

/** The references one config declares, under the metadata it was read with. */
interface ConfigReading {
  /** Identity, size and both stamps of the config. */
  signature: string;

  /** Each declared path, absolute, whatever it names on disk. */
  targets: readonly string[];

  /** The config file each declared path was found to name, by its position. */
  files?: (string | undefined)[];
}

/**
 * The config files `config` references, resolved, in declaration order. A
 * reference that names nothing on disk is skipped, as the compiler reports it
 * on its own.
 *
 * What a declared path names is asked until it names a config file, whether the
 * declaration was read or kept, so a reference can gain its target without an
 * edit of the config. A found one is kept with the declaration.
 *
 * WARNING (samchon/ttsc#2499): each served module asked for every reference of
 * a solution again.
 *
 * @param role Discovery reads references before checking membership. A
 *   referenced project has already checked membership and may have refreshed
 *   its expansion for a new file or after a failed command.
 */
function readReferences(
  config: string,
  props: Pick<
    Parameters<typeof resolveOwningProjectConfig>[0],
    "configs" | "expansions" | "onConfig" | "parsed"
  >,
  role: "discovered" | "referenced" = "discovered",
): string[] {
  props.onConfig?.(config);
  const reading = declaredReferences(config, props, role);
  const files = (reading.files ??= []);
  const out: string[] = [];
  reading.targets.forEach((target, index) => {
    const file = (files[index] ??= configFileOf(target));
    if (file !== undefined) out.push(file);
  });
  return out;
}

/** The config file a declared reference path names now, if any. */
function configFileOf(target: string): string | undefined {
  const file = isDirectory(target)
    ? path.join(target, "tsconfig.json")
    : target;
  return isFile(file) ? file : undefined;
}

/**
 * Reuse a declaration under matching metadata. Check again after parsing so
 * an edit during the read prevents caching. An unreadable config declares
 * nothing and is not kept.
 *
 * Only string paths in a references array count. They are anchored at this
 * config's directory and never inherited through extends.
 */
function declaredReferences(
  config: string,
  props: Pick<
    Parameters<typeof resolveOwningProjectConfig>[0],
    "configs" | "expansions" | "parsed"
  >,
  role: "discovered" | "referenced",
): Pick<ConfigReading, "files" | "targets"> {
  const roots = props.expansions?.get(config);
  const kept = props.configs?.get(config);
  // A refreshed list cannot vouch for an older declaration (#3224).
  if (
    role === "referenced" &&
    kept !== undefined &&
    kept.signature === roots?.signature
  )
    return kept;
  // Discovery can retire stale positive membership before it is used.
  const discovered = role === "discovered" && roots !== undefined;
  const signature =
    props.configs !== undefined || discovered
      ? configSignature(config)
      : undefined;
  if (discovered && (signature === undefined || roots.signature !== signature))
    props.expansions!.delete(config);
  if (kept !== undefined && kept.signature === signature) return kept;
  props.configs?.delete(config);
  let references: unknown;
  try {
    references = (props.parsed?.get(config) ?? readJsoncFile(config))
      .references;
  } catch {
    return { targets: [] };
  }
  const targets: string[] = [];
  for (const reference of Array.isArray(references) ? references : []) {
    const spelled = (reference as { path?: unknown } | null)?.path;
    if (typeof spelled === "string")
      targets.push(path.resolve(path.dirname(config), spelled));
  }
  if (
    props.configs === undefined ||
    signature === undefined ||
    configSignature(config) !== signature
  )
    return { targets };
  const reading: ConfigReading = { signature, targets };
  props.configs.set(config, reading);
  return reading;
}

/**
 * Identity, size and both stamps of a config file, or `undefined` when it
 * cannot be observed; a write or replacement moves at least one of them.
 */
function configSignature(config: string): string | undefined {
  try {
    const stats = fs.statSync(config, { bigint: true });
    return [
      stats.dev,
      stats.ino,
      stats.size,
      stats.mtimeNs,
      stats.ctimeNs,
    ].join(":");
  } catch {
    return undefined;
  }
}

/**
 * Whether a native reference path currently names a directory. Stat failures
 * supply no positive classification; compiler diagnostics own them.
 *
 * Node stat follows symlinks and reads the directory bit without traversing
 * contents. Classification is current rather than inferred from separators or
 * cached across mutations, and the synchronous request retains no descriptor.
 */
function isDirectory(location: string): boolean {
  try {
    return fs.statSync(location).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Whether a native candidate currently names a regular file. Stat failures
 * exclude the candidate and remain for compiler diagnostics.
 *
 * One Node stat follows symlinks and reads the regular-file bit, rather than
 * guessing from extensions or enumerating directory contents. It retains no
 * descriptor or classification across later filesystem mutations.
 */
function isFile(location: string): boolean {
  try {
    return fs.statSync(location).isFile();
  } catch {
    return false;
  }
}
