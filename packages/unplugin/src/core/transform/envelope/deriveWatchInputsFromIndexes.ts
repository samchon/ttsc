import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { isTransformScratchInput } from "../tsconfig/isTransformScratchInput";
import type { TtscEnvelopeDerivation } from "./TtscEnvelopeDerivation";
import type { TtscEnvelopeGraphIndexes } from "./TtscEnvelopeGraphIndexes";
import { declaresCompleteDependencies } from "./declaresCompleteDependencies";
import { derivationIdentity } from "./derivationIdentity";
import { isVolatileFile } from "./isVolatileFile";
import { selectFileDependencies } from "./selectFileDependencies";
import { selectGraphInputs } from "./selectGraphInputs";
import { selectHostInputs } from "./selectHostInputs";
import { selectResolutionCandidateInputs } from "./selectResolutionCandidateInputs";

/** Dependency metadata borrowed from a generation by watch routing. */
type Dependencies = Pick<
  ITtscCompilerTransformation.ISuccess | ITtscCompilerTransformation.IFailure,
  | "type"
  | "dependencies"
  | "dependenciesComplete"
  | "hostInputs"
  | "volatile"
  | "workspaceInputs"
>;

/**
 * Derive watch paths using indexed graph and dependency metadata. Graph paths
 * and plugin source inputs must already have normalized native spellings.
 *
 * @evidence contracts/common.md#principled-implementation The first lexical occurrence determines eligibility for its spelling. Physical graph inputs retain their separate identity-based admission, including exclusions for the delivered file and temporary config.
 * @evidence contracts/common.md#clear-and-simple-design Index preparation and watch selection have separate inputs so a watch group can borrow the latter.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Reads indexed graph and compiler-declared dependencies without reconstructing an envelope.
 * @evidence contracts/common.md#meaningful-documentation Names the retained metadata and shared selection.
 * @evidence contracts/portability.md#os-neutral-implementation Uses normalized native spelling for lexical equality and the supplied identity context for physical equality. The first accepted host input retains its supplied spelling.
 * @evidence contracts/performance.md#efficient-algorithms Graph traversal and candidate scans remain per selection. Indexed candidates and normalized dependency and plugin paths enter a single lexical Set directly. Host inputs can include raw workspace keys and are resolved at admission. A repeated normalized spelling skips scratch and identity checks. Physical graph inputs still pay their own containment and identity checks. A first dependency selection can build the producer dependency-key index.
 * @evidence contracts/performance.md#reuse-equivalent-work The supplied state shares identity and declaration indexes and the supplied graph is reused.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The call-local sets retain one entry per processed lexical spelling or accepted physical identity, plus the delivery exclusions. Their text grows with the selected paths. The caller owns the result array, and shared indexes and identity observations live in the supplied state.
 */
export function deriveWatchInputsFromIndexes(
  state: Pick<
    TtscEnvelopeDerivation,
    "identityContext" | "identities" | "selection"
  >,
  graph: Pick<
    TtscEnvelopeGraphIndexes,
    | "edges"
    | "spellings"
    | "candidates"
    | "candidatePositions"
    | "globals"
    | "configs"
    | "resolutionInputs"
  >,
  props: {
    file: string;
    projectRoot: string;
    scratchDirectory?: string;
    temporaryTsconfig?: string;
  },
  result: Dependencies,
  pluginSourceInputs: Iterable<string>,
  fileIdentity: string,
): string[] {
  const output: string[] = [];
  const physicalSeen = new Set<string>();
  const lexicalSeen = new Set([path.resolve(props.file)]);
  const excluded = new Set([fileIdentity]);
  const { temporaryTsconfig } = props;
  if (temporaryTsconfig !== undefined) {
    excluded.add(derivationIdentity(state, temporaryTsconfig));
    lexicalSeen.add(path.resolve(temporaryTsconfig));
  }
  // Shared imports repeat resolution probes (samchon/ttsc#1917). Record even
  // rejected lexical spellings so their repeats skip the scratch check.
  const appendLexical = (input: string, spelling = input): void => {
    if (lexicalSeen.has(spelling)) return;
    lexicalSeen.add(spelling);
    if (isTransformScratchInput(spelling, props.scratchDirectory)) return;
    physicalSeen.add(derivationIdentity(state, input));
    output.push(input);
  };
  const appendPhysical = (input: string): void => {
    if (isTransformScratchInput(input, props.scratchDirectory)) return;
    const identity = derivationIdentity(state, input);
    if (excluded.has(identity) || physicalSeen.has(identity)) return;
    physicalSeen.add(identity);
    lexicalSeen.add(path.resolve(input));
    output.push(input);
  };
  const dependencyProps = { ...props, result };
  for (const input of selectFileDependencies(state, props, result.dependencies))
    appendLexical(input);
  for (const input of selectGraphInputs(graph, state, {
    file: props.file,
    complete:
      declaresCompleteDependencies(state, dependencyProps) &&
      !isVolatileFile(state, dependencyProps),
  }))
    appendPhysical(input);
  // Resolver inputs, plugin dependencies, and universal host inputs
  // preserve lexical aliases. Physical deduplication would collapse
  // `alias/selection.cjs` into the selected target path, so a bundler would
  // watch only the target and miss a symlink/junction retarget.
  for (const input of selectResolutionCandidateInputs(graph, state, props.file))
    appendLexical(input);
  for (const input of selectHostInputs(dependencyProps))
    appendLexical(input, path.resolve(input));
  // A plugin's Go source is a universal input of every module, observed as a
  // whole subtree (samchon/ttsc#1487).
  for (const input of pluginSourceInputs) appendLexical(input);
  return output;
}
