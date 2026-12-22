import { ITtscGraphEvidence } from "../structures/ITtscGraphEvidence";
import { isTestPath } from "./pathPolicy";

/** What the order of a reference list depends on. */
interface IOrderedReference {
  relation: string;
  file: string;
  evidence?: ITtscGraphEvidence;
}

/**
 * Which of two references a capped list keeps first.
 *
 * A test is not who runs the code in production, so a reference from a test
 * file comes after every other one. Then the kind leads: what a symbol calls
 * says more about it than what it names in a type position. Within a kind the
 * bundled library comes last and the source order breaks the remaining ties.
 *
 * Each criterion is compared by itself. A sum of weights would let a large line
 * number outweigh the kind.
 *
 * @evidence contracts/common.md#principled-implementation Criteria are compared one after another, so no source position can outweigh a relation kind or a test path.
 * @evidence contracts/common.md#clear-and-simple-design One comparator orders the reference lists of details and entrypoints.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The order follows relation kinds and path conventions, never named projects or expected answers.
 * @evidence contracts/common.md#meaningful-documentation Native prose states every criterion, its reason and why they are not added up.
 * @evidenceExclude contracts/performance.md#efficient-algorithms compares a fixed number of fields of two references.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work pure comparison with nothing to share.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources returns a number and retains nothing.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation compares coordinate strings of in-memory facts; no file, path or process.
 */
export function compareReferences(
  left: IOrderedReference,
  right: IOrderedReference,
): number {
  return (
    Number(isTestPath(left.file)) - Number(isTestPath(right.file)) ||
    relationRank(left.relation) - relationRank(right.relation) ||
    Number(isBundled(left.file)) - Number(isBundled(right.file)) ||
    compareEvidence(left.evidence, right.evidence)
  );
}

/**
 * The order of two source positions by line, then by column. A missing position
 * comes last.
 *
 * @evidence contracts/common.md#principled-implementation Line and column are compared separately, so a wide column never passes the next line.
 * @evidence contracts/common.md#clear-and-simple-design One comparator serves the reference order and the trace order.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing position is ordered last instead of being given an invented line.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the order and the place of a missing position.
 * @evidenceExclude contracts/performance.md#efficient-algorithms compares two pairs of numbers.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work pure comparison with nothing to share.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources returns a number and retains nothing.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation compares numbers; no file, path or process.
 */
export function compareEvidence(
  left: ITtscGraphEvidence | undefined,
  right: ITtscGraphEvidence | undefined,
): number {
  return (
    (left?.startLine ?? LAST) - (right?.startLine ?? LAST) ||
    (left?.startCol ?? LAST) - (right?.startCol ?? LAST)
  );
}

const LAST = Number.MAX_SAFE_INTEGER;

function isBundled(file: string): boolean {
  return file.startsWith("bundled://");
}

function relationRank(kind: string): number {
  switch (kind) {
    case "calls":
      return 0;
    case "instantiates":
      return 1;
    case "accesses":
    case "renders":
      return 2;
    case "overrides":
      return 3;
    case "extends":
    case "implements":
      return 4;
    case "type_ref":
      return 5;
    default:
      return 6;
  }
}
