import path from "node:path";

import { isTransformScratchInput } from "../tsconfig/isTransformScratchInput";
import { declaresCompleteDependencies } from "./declaresCompleteDependencies";
import { derivationIdentity } from "./derivationIdentity";
import { deriveWatchInputsFromIndexes } from "./deriveWatchInputsFromIndexes";
import { isVolatileFile } from "./isVolatileFile";
import { selectDependencyEntries } from "./selectDependencyEntries";
import { selectHostInputs } from "./selectHostInputs";

/**
 * Answer which files of a generation have one of the `changed` paths in their
 * watch list (samchon/ttsc#2326).
 *
 * `deriveWatchInputsFromIndexes` answers which inputs one file has, by walking
 * everything the file imports. A change asks the opposite question for every
 * served file at once. This pass finds the changed paths among the generation's
 * inputs, then walks the import edges backwards from the files that name them.
 *
 * A file's own path never belongs to its watch list. The backward walk cannot
 * tell which changed path reached a file, so a file that is itself changed is
 * answered by its derived list.
 *
 * @param changed Resolved native paths, in the spelling the generation's inputs
 *   were registered under.
 * @returns A predicate over delivered files.
 * @evidence contracts/common.md#principled-implementation Each input category keeps the condition under which the derived list contains it: completeness drops globals and imports, and never drops configs, candidates or host inputs.
 * @evidence contracts/common.md#clear-and-simple-design One pass marks the changed inputs, one backward walk spreads each mark, and the predicate combines the marks.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Scratch paths and the generated config are excluded as the derived list excludes them, and self-changed files use that list itself.
 * @evidence contracts/common.md#meaningful-documentation The paragraphs state the direction of the question and why a self-changed file differs.
 * @evidence contracts/portability.md#os-neutral-implementation Paths are compared as registered, and files by the generation's filesystem identity.
 * @evidence contracts/performance.md#efficient-algorithms Linear in the generation's edges, candidates and declared dependencies, once per change. A file then costs a few lookups, except a self-changed one, which costs its own closure.
 * @evidence contracts/performance.md#reuse-equivalent-work All files asked about one change share the pass; identities and declaration sets come from the generation state.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The marks live with the returned predicate, which the caller drops with the change.
 */
export function selectAffectedFiles(
  state: Parameters<typeof deriveWatchInputsFromIndexes>[0],
  graph: Parameters<typeof deriveWatchInputsFromIndexes>[1],
  options: Omit<Parameters<typeof deriveWatchInputsFromIndexes>[2], "file">,
  result: Parameters<typeof deriveWatchInputsFromIndexes>[3],
  pluginSourceInputs: readonly string[],
  changed: ReadonlySet<string>,
): (file: string) => boolean {
  const { projectRoot, scratchDirectory, temporaryTsconfig } = options;
  const inputs = new Set(
    [...changed].filter(
      (input) => !isTransformScratchInput(input, scratchDirectory),
    ),
  );
  if (temporaryTsconfig !== undefined)
    inputs.delete(path.resolve(temporaryTsconfig));
  if (inputs.size === 0) return () => false;
  const isChanged = (input: string): boolean => inputs.has(input);
  const identities = new Set(
    [...inputs].map((input) => derivationIdentity(state, input)),
  );

  const everyFile =
    graph.configs.some(isChanged) ||
    graph.resolutionInputs.some(isChanged) ||
    pluginSourceInputs.some(isChanged) ||
    selectHostInputs({ projectRoot, result }).some((input) =>
      isChanged(path.resolve(input)),
    );
  const everyIncomplete = graph.globals.some(isChanged);

  const importers = new Map<string, string[]>();
  const naming: string[] = [];
  for (const [source, targets] of graph.edges)
    for (const target of targets) {
      const identity = derivationIdentity(state, target);
      const sources = importers.get(identity);
      if (sources === undefined) importers.set(identity, [source]);
      else sources.push(source);
      if (isChanged(target)) naming.push(source);
    }
  const reaching = (sources: readonly string[]): Set<string> => {
    const reached = new Set(sources);
    // A Set visits the entries added while it is iterated.
    for (const identity of reached)
      for (const importer of importers.get(identity) ?? [])
        reached.add(importer);
    return reached;
  };
  const importing = reaching(naming);
  const resolving = reaching(
    graph.candidates
      .filter((entry) => entry.files.some(isChanged))
      .map((entry) => entry.source),
  );

  // Producers repeat the same few spellings in many lists.
  const declared = new Map<string, boolean>();
  const declaring = new Set<unknown>();
  for (const entries of Object.values(result.dependencies ?? {})) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (typeof entry !== "string" || entry.length === 0) continue;
      let moved = declared.get(entry);
      if (moved === undefined) {
        moved = isChanged(path.resolve(projectRoot, entry));
        declared.set(entry, moved);
      }
      if (moved) {
        declaring.add(entries);
        break;
      }
    }
  }

  return (file) => {
    const identity = derivationIdentity(state, file);
    if (inputs.has(path.resolve(file)) || identities.has(identity))
      return deriveWatchInputsFromIndexes(
        state,
        graph,
        { ...options, file },
        result,
        pluginSourceInputs,
        identity,
      ).some((input) => inputs.has(path.resolve(input)));
    if (everyFile || resolving.has(identity)) return true;
    const props = { file, projectRoot, result };
    if (
      declaring.size !== 0 &&
      declaring.has(selectDependencyEntries(state, props, result.dependencies))
    )
      return true;
    return (
      (everyIncomplete || importing.has(identity)) &&
      (!declaresCompleteDependencies(state, props) ||
        isVolatileFile(state, props))
    );
  };
}
