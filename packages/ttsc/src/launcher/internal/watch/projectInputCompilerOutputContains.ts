import type { ProjectInputPathIdentityContext } from "../../../internal/pathIdentity/ProjectInputPathIdentityContext";

/**
 * Recognize a compiler output file or a subtree containing only products.
 *
 * An output directory can also contain declared inputs. Keep the project root
 * and any subtree sharing compiler membership eligible for observation. Cache
 * the membership comparison within the caller's identity transaction.
 *
 * @evidence contracts/common.md#principled-implementation Exact output identities take precedence for files. A containing directory qualifies only when it contains neither the project root nor a compiler input.
 * @evidence contracts/common.md#clear-and-simple-design Both indexes belong to the same path identity transaction. Each retains the population used to build it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The caller's resolved compiler membership and path containment operation establish overlap. An output directory alone cannot suppress all project inputs.
 * @evidence contracts/common.md#meaningful-documentation The headline states the condition, and the next paragraph explains mixed input/output subtrees and the reuse lifetime.
 * @evidence contracts/portability.md#os-neutral-implementation The supplied identity operation owns case and physical containment, including native aliases and path boundaries.
 * @evidence contracts/performance.md#efficient-algorithms A registered key needs only a map lookup. Index physical aliases once on the first file miss. Directory queries scan output roots and check membership up to the first overlap once per containing root.
 * @evidence contracts/performance.md#reuse-equivalent-work Replacing the immutable compiler membership resets overlap decisions. Replacing the output map resets only exact keys. A new identity context resolves aliases afresh.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The weak key lets the transaction and its path observations expire together. Each active transaction holds one key per output file and one boolean per examined root.
 */
export function projectInputCompilerOutputContains(props: {
  compilerInputs: ReadonlyMap<string, string>;
  cache: WeakMap<Identities, OutputIndex>;
  identities: Identities;
  location: string;
  outputFiles?: ReadonlyMap<string, string>;
  outputs: ReadonlyMap<string, string>;
  projectRoot: string;
}): boolean {
  const {
    compilerInputs,
    cache,
    identities,
    location,
    outputFiles,
    outputs,
    projectRoot,
  } = props;
  if (!outputFiles?.size && !outputs.size) return false;
  // A shared destination can change spelling when a producer leaves. The
  // registered key still covers it before the new spelling exists (#3187).
  if (outputFiles?.size && outputFiles.has(identities.lexicalKey(location)))
    return true;
  let index = cache.get(identities);
  if (!index) {
    index = {};
    cache.set(identities, index);
  }
  if (outputFiles?.size) {
    if (index.files?.population !== outputFiles) {
      const keys = new Set<string>();
      for (const file of outputFiles.values())
        keys.add(identities.resolve(file).key);
      index.files = { population: outputFiles, keys };
    }
    if (index.files.keys.has(identities.resolve(location).key)) return true;
  }
  if (!outputs.size) return false;
  if (index.directories?.inputs !== compilerInputs)
    index.directories = { inputs: compilerInputs, overlaps: new Map() };
  const { overlaps } = index.directories;
  for (const output of outputs.values()) {
    if (!identities.isWithin(output, location)) continue;
    if (projectRoot !== "" && identities.isWithin(output, projectRoot))
      continue;
    let overlapsCompilerInput = overlaps.get(output);
    if (overlapsCompilerInput === undefined) {
      overlapsCompilerInput = false;
      for (const input of compilerInputs.values())
        if (identities.isWithin(output, input)) {
          overlapsCompilerInput = true;
          break;
        }
      overlaps.set(output, overlapsCompilerInput);
    }
    if (!overlapsCompilerInput) return true;
  }
  return false;
}

type Identities = Pick<
  ProjectInputPathIdentityContext,
  "isWithin" | "lexicalKey" | "resolve"
>;

interface OutputIndex {
  files?: { population: ReadonlyMap<string, string>; keys: Set<string> };
  directories?: {
    inputs: ReadonlyMap<string, string>;
    overlaps: Map<string, boolean>;
  };
}
