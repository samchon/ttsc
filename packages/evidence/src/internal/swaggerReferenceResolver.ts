import { canonicalDigest } from "./canonicalDigest";
import type { normalizeSwaggerDocument } from "./normalizeSwaggerDocument";

type INormalizedDocument = ReturnType<typeof normalizeSwaggerDocument>;

/** One component target, identified by its decoded pointer. */
interface ITarget {
  pointer: string;
  value: unknown;
}

/** What a resolved value holds beyond its own text. */
interface ITally {
  /** Characters of the value written out, without JSON punctuation. */
  size: number;

  /** Digests of the targets that stay references. */
  components: Set<string>;
}

/** How one value is resolved. */
interface IWalk {
  tally: ITally;

  /** Pointers of the targets that are being settled together. */
  group: ReadonlySet<string>;

  /**
   * Pointers of the targets written out around the value, whose references stay
   * as written. Without them, every reference into the group stays.
   */
  open?: Set<string>;

  /** Whether the value stands beside a reference, whose target is open. */
  beside?: boolean;

  /** Characters that the text may still take. */
  budget?: { left: number };
}

/** A target written into its users, together with the group it belongs to. */
type IWrittenTarget = { value: unknown; group: ReadonlySet<string> } & ITally;

/** A written target, or one that its users name with its digest. */
type ISettledTarget = IWrittenTarget | { digest: string };

/**
 * The size from which targets are named instead of written into their users.
 * Each level of a document can refer to the next one several times, so without
 * a bound the text doubles per level.
 *
 * It decides the digest of a document, so another value expires reviews.
 */
const MAX_INLINE_SIZE: number = 1024 * 1024;

/**
 * Replaces local `$ref` values into `components` with what they name.
 *
 * The converter preserves references rather than inlining them, so an operation
 * as written covers the name of a contract and not the contract. Every pointer
 * under `#/components/` is followed, because a request body, a response, a
 * parameter, a header, a callback and a link are each part of the operation. A
 * pointer anywhere else stays as written: `#/paths/...` would fold one
 * operation into another.
 *
 * Siblings of a `$ref` are kept and override what it names, as OpenAPI 3.1
 * says. A reference back to that target stays below such a key, but a component
 * outside of the target's group keeps its own text there. So the result does
 * not depend on the order of the operations.
 *
 * An undeclared or malformed reference stays as written. Example, default,
 * const, enum and extension values are data and are copied.
 *
 * A reference to a target that is being written out around it stays, so targets
 * that refer to each other have one text for each of them. That text holds
 * every route through the others, and the routes of a few dozen targets are
 * more than any process can write. Targets whose texts together exceed
 * {@link MAX_INLINE_SIZE} are digested as one group instead: their users keep
 * the reference, and `components` holds the digest. A single target beyond the
 * size is treated the same way.
 *
 * The resolver settles each target once for one document, so the operations of
 * the document share the work.
 *
 * @internal
 */
export const swaggerReferenceResolver = (normalized: INormalizedDocument) => {
  const settled = new Map<string, ISettledTarget>();

  const isData = (holder: object, key: string): boolean =>
    key.startsWith("x-") || normalized.isLiteral(holder, key);

  /** The targets that a value refers to, outside of what they hold. */
  const targetsOf = (value: unknown, targets: ITarget[] = []): ITarget[] => {
    if (value === null || typeof value !== "object") return targets;
    if (Array.isArray(value)) {
      for (const element of value) targetsOf(element, targets);
      return targets;
    }
    for (const [key, element] of Object.entries(value))
      if (key === "$ref" && typeof element === "string") {
        const target = normalized.referenceAt(element).target;
        if (target !== undefined) targets.push(target);
      } else if (!isData(value, key)) targetsOf(element, targets);
    return targets;
  };

  /**
   * Settles a target after everything it refers to.
   *
   * This is Tarjan's search for strongly connected components with its own
   * stack, so its depth is the nesting of one target and not the length of a
   * chain of references.
   */
  const settle = (root: ITarget): ISettledTarget => {
    const indexes = new Map<string, number>();
    const open: ITarget[] = [];
    const frames: Array<{
      target: ITarget;
      index: number;
      lowest: number;
      pending: ITarget[];
    }> = [];
    const enter = (target: ITarget): void => {
      const index = indexes.size;
      indexes.set(target.pointer, index);
      open.push(target);
      frames.push({
        target,
        index,
        lowest: index,
        pending: targetsOf(target.value),
      });
    };
    enter(root);
    while (frames.length !== 0) {
      const frame = frames[frames.length - 1]!;
      const next = frame.pending.pop();
      if (next !== undefined) {
        if (settled.has(next.pointer)) continue;
        const index = indexes.get(next.pointer);
        if (index === undefined) enter(next);
        else frame.lowest = Math.min(frame.lowest, index);
        continue;
      }
      frames.pop();
      const parent = frames[frames.length - 1];
      if (parent !== undefined)
        parent.lowest = Math.min(parent.lowest, frame.lowest);
      if (frame.lowest === frame.index)
        settleGroup(open.splice(open.lastIndexOf(frame.target)));
    }
    return settled.get(root.pointer)!;
  };

  /** Settles targets that all reach each other, or a single one. */
  const settleGroup = (targets: ITarget[]): void => {
    const group = new Set(targets.map((target) => target.pointer));
    const texts = writeOut(targets, group);
    if (texts !== undefined) {
      for (const [pointer, text] of texts) settled.set(pointer, text);
      return;
    }
    const tally = emptyTally();
    const members = nameEachOther(targets, { tally, group });
    const digest = canonicalDigest({
      components: [...tally.components].sort(),
      members,
    });
    for (const pointer of group) settled.set(pointer, { digest });
  };

  /** Every target once, by its pointer. References between them stay. */
  const nameEachOther = (
    targets: ITarget[],
    state: IWalk,
  ): Record<string, unknown> =>
    Object.fromEntries(
      targets.map(({ pointer, value }) => [pointer, walk(value, state)]),
    );

  /** The text of each target, or nothing if they exceed the size together. */
  const writeOut = (
    targets: ITarget[],
    group: ReadonlySet<string>,
  ): Map<string, IWrittenTarget> | undefined => {
    if (targets.length > 1) {
      // The text of each target holds every other one at least once, nested in
      // the worst case. So this also bounds the depth of the walk below.
      const tally = emptyTally();
      nameEachOther(targets, { tally, group });
      if (tally.size * targets.length > MAX_INLINE_SIZE) return undefined;
    }
    const texts = new Map<string, IWrittenTarget>();
    const budget = { left: MAX_INLINE_SIZE };
    try {
      for (const { pointer, value } of targets) {
        const tally = emptyTally();
        const open = new Set([pointer]);
        const text = walk(value, { tally, group, open, budget });
        texts.set(pointer, { value: text, group, ...tally });
      }
    } catch (error) {
      if (error instanceof OversizedTextError) return undefined;
      throw error;
    }
    return texts;
  };

  const walk = (value: unknown, state: IWalk): unknown => {
    if (value === null || typeof value !== "object") {
      spend(state, String(value).length);
      return value;
    }
    // A container costs something, so that no walk is free.
    spend(state, 1);
    if (Array.isArray(value))
      return value.map((element) => walk(element, state));

    const written = (value as Record<string, unknown>)["$ref"];
    const reference =
      typeof written === "string" ? normalized.referenceAt(written) : undefined;
    const target = reference?.target;
    const { open } = state;
    if (target === undefined || open?.has(target.pointer) === true) {
      const own = attributesOf(value, reference !== undefined, state);
      if (reference === undefined) return own;
      spend(state, reference.reference.length);
      return { $ref: reference.reference, ...own };
    }
    // The keys beside a reference are read as a part of its target.
    open?.add(target.pointer);
    const own = attributesOf(value, true, { ...state, beside: true });
    const content = contentOf(target, state);
    open?.delete(target.pointer);
    // The decoded pointer, so that every spelling of it is one contract.
    if (content === undefined) return { $ref: `#${target.pointer}`, ...own };
    if (Object.keys(own).length === 0) return content.value;
    return content.value === null || typeof content.value !== "object"
      ? own
      : { ...content.value, ...own };
  };

  /** What a target says, or nothing if its users name it. */
  const contentOf = (
    target: ITarget,
    state: IWalk,
  ): { value: unknown } | undefined => {
    if (state.group.has(target.pointer))
      return state.open === undefined
        ? undefined
        : { value: walk(target.value, state) };
    const result = settled.get(target.pointer) ?? settle(target);
    if ("digest" in result) {
      state.tally.components.add(result.digest);
      return undefined;
    }
    // Beside a reference, a target of the same group can be open already.
    const { beside, open } = state;
    if (
      beside &&
      open &&
      [...open].some((pointer) => result.group.has(pointer))
    )
      return { value: walk(target.value, { ...state, group: result.group }) };
    spend(state, result.size);
    for (const digest of result.components) state.tally.components.add(digest);
    return result;
  };

  /** The keys of an object, without its reference if it has one. */
  const attributesOf = (
    holder: object,
    referring: boolean,
    state: IWalk,
  ): Record<string, unknown> => {
    const own: Record<string, unknown> = {};
    // The converter writes the attributes a reference does not have as
    // undefined. Such a key says nothing, so it must not override the target's.
    for (const [key, element] of Object.entries(holder)) {
      if (element === undefined || (key === "$ref" && referring)) continue;
      spend(state, key.length);
      if (isData(holder, key)) {
        const data = emptyTally();
        own[key] = literalValue(element, data);
        spend(state, data.size);
      } else own[key] = walk(element, state);
    }
    return own;
  };

  return (value: unknown, tally: ITally): unknown =>
    walk(value, { tally, group: new Set(), open: new Set() });
};

const emptyTally = (): ITally => ({ size: 0, components: new Set() });

/** Ends the writing of a text that exceeds its budget. */
class OversizedTextError extends Error {}

/** Counts characters of a text, and refuses the ones beyond its budget. */
const spend = (state: IWalk, size: number): void => {
  state.tally.size += size;
  if (state.budget !== undefined && (state.budget.left -= size) < 0)
    throw new OversizedTextError();
};

/**
 * Copies data without interpreting `$ref`, refusing non-JSON object cycles.
 *
 * Each occurrence contributes its JSON value, even when YAML anchors share an
 * acyclic child. The active path is released in finally; the allocated value
 * lasts through hashing. This is not a total memory or depth bound.
 *
 * @internal
 */
export const literalValue = (
  value: unknown,
  tally?: ITally,
  open: Set<object> = new Set<object>(),
): unknown => {
  if (value === null || typeof value !== "object") {
    if (tally !== undefined) tally.size += String(value).length;
    return value;
  }
  if (open.has(value))
    throw new Error("a Swagger literal value contains an object cycle");
  open.add(value);
  try {
    return Array.isArray(value)
      ? value.map((element) => literalValue(element, tally, open))
      : Object.fromEntries(
          Object.entries(value).map(([key, element]) => {
            if (tally !== undefined) tally.size += key.length;
            return [key, literalValue(element, tally, open)];
          }),
        );
  } finally {
    open.delete(value);
  }
};
