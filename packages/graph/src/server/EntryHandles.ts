import { TtscGraphMemory } from "../model/TtscGraphMemory";
import { TtscGraphReadonly } from "../model/TtscGraphReadonly";
import { ITtscGraphEntrypoints } from "../structures/ITtscGraphEntrypoints";
import { ITtscGraphNode as NodeShape } from "../structures/ITtscGraphNode";
import { SymbolNotation } from "./SymbolNotation";
import { resolveGraphHandle } from "./resolveHandle";
import { decoratorsOf, signatureOf } from "./runDetails";
import { runLookup } from "./runLookup";

type ITtscGraphNode = TtscGraphReadonly<NodeShape>;

/**
 * Where a code question enters the graph, before anything around it is read.
 *
 * @evidence contracts/common.md#principled-implementation Two sources give a start: the ranked matches of the words, and the handles that the question writes. They stay apart, because only the second names its symbol.
 * @evidence contracts/common.md#clear-and-simple-design Entrypoints and a tour enter through one search and show a node in one form, so the same question starts both at the same symbols.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No question or symbol is special. Lookup ranks, the handle resolver resolves, and a handle that names nothing is not replaced by a guess.
 * @evidence contracts/common.md#meaningful-documentation The headline states where the step stands in a request, and each member states what it returns.
 * @evidence contracts/performance.md#efficient-algorithms A question costs one lookup and one resolution for each handle in it.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work No answer is kept, because a request reads its question once; the indexes belong to the graph.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The namespace holds no state, and its results belong to the caller.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation It reads the graph and the question in memory; no file, path or process.
 */
export namespace EntryHandles {
  /**
   * The symbols that a question matches and those that it writes out.
   *
   * @evidence contracts/common.md#principled-implementation Matches and written handles are separate lists, since a rank is a guess and a written handle is not.
   * @evidence contracts/common.md#clear-and-simple-design Both lists have the types of the published entrypoints result, so no caller converts them.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The mark says when the limit left a match out, so a cut list never passes for a whole one.
   * @evidence contracts/common.md#meaningful-documentation Each member states what it lists and when it is set.
   * @evidenceExclude contracts/performance.md#efficient-algorithms data shape only: it contains no loop or algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work data shape only: it computes nothing another request could share.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources data shape only: it holds no handle, task or retained state.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation data shape only: it touches no file, path or process.
   */
  export interface IHandles {
    /** Best matches of the words of the question. */
    hits: ITtscGraphEntrypoints["hits"];

    /** Handles written in the question, resolved when possible. */
    mentions: ITtscGraphEntrypoints.IMention[];

    /** Whether the limit left a match out. */
    truncated: boolean;
  }

  /**
   * Finds the handles of a question.
   *
   * @param limit Number of hits at most.
   * @evidence contracts/common.md#principled-implementation A handle that the question writes is resolved, and an unresolved one stays a mention instead of an inferred start.
   * @evidence contracts/common.md#clear-and-simple-design Entrypoints and a tour start here. The references around a handle belong to the result that shows them.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The tags that a lookup hit can carry are dropped by name, because no other result declares them.
   * @evidence contracts/common.md#meaningful-documentation The prose states the two origins of a handle and what the mark speaks of.
   * @evidence contracts/performance.md#efficient-algorithms One lookup ranks the hits, and each mention resolves through the indexes of the graph.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A question is read once per request, and the lookup shares the indexes of its generation.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The result holds at most `limit` hits and the mentions of one question, and nothing is kept.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation It reads the graph in memory; no file, path or process.
   */
  export function of(
    graph: TtscGraphMemory,
    query: string,
    limit: number,
  ): IHandles {
    const { hits, truncated } = runLookup(graph, {
      type: "lookup",
      query,
      limit,
    }).result;
    return {
      // `lookup` may carry the documentation tags that matched a citation query.
      // No other result has such a field.
      hits: hits.map(({ docTags: _docTags, ...hit }) => ({ ...hit })),
      mentions: directMentions(graph, query).map((handle) => {
        const resolved = resolveGraphHandle(graph, handle, 6);
        const mention: ITtscGraphEntrypoints.IMention = { handle };
        if (resolved.node !== undefined)
          mention.node = nodeOf(graph, resolved.node);
        if (resolved.candidates !== undefined)
          mention.candidates = resolved.candidates.map((node) =>
            nodeOf(graph, node),
          );
        return mention;
      }),
      truncated: truncated === true,
    };
  }

  /**
   * Shows a node as an entrypoint.
   *
   * @evidence contracts/common.md#principled-implementation Every field is the recorded fact of the node, and an absent fact leaves its field out.
   * @evidence contracts/common.md#clear-and-simple-design Mentions and neighborhoods show a node in one form.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Fields are copied by name, so nothing internal of the graph reaches a result.
   * @evidence contracts/common.md#meaningful-documentation The summary states the form that the function owns.
   * @evidence contracts/performance.md#efficient-algorithms Constant work beside the signature and the decorators of one node.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A result owns its mutable copy.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation It copies facts in memory; no file, path or process.
   */
  export function nodeOf(
    graph: TtscGraphMemory,
    node: ITtscGraphNode,
  ): ITtscGraphEntrypoints.INode {
    const out: ITtscGraphEntrypoints.INode = {
      id: node.id,
      name: node.qualifiedName ?? node.name,
      kind: node.kind,
      file: node.file,
    };
    if (node.evidence?.startLine !== undefined)
      out.line = node.evidence.startLine;
    const signature = signatureOf(graph, node);
    if (signature !== undefined) out.signature = signature;
    const decorators = decoratorsOf(node);
    if (decorators !== undefined) out.decorators = decorators;
    return out;
  }
}

function directMentions(graph: TtscGraphMemory, query: string): string[] {
  const handles = new Set<string>();
  // An id holds a file name and often a dotted symbol. It is one mention, also
  // when its file is out of date, so neither part is read as a name of its own.
  const rest = query.replace(/[^\s`]+/g, (token) => {
    const handle = normalizeNodeIdToken(token);
    if (handle === undefined) return token;
    handles.add(handle);
    return "#";
  });
  for (const handle of SymbolNotation.quoted(rest)) handles.add(handle);
  for (const handle of SymbolNotation.dotted(graph, rest)) handles.add(handle);
  return [...handles];
}

function normalizeNodeIdToken(raw: string): string | undefined {
  const value = raw
    .trim()
    .replace(/^[`"'([{]+/, "")
    .replace(/[`"',.;:)\]}]+$/, "");
  return /^[^\s#]+#[^\s#]+:(class|interface|type|enum|function|method|variable|property)$/.test(
    value,
  )
    ? value
    : undefined;
}
