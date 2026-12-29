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

/**
 * Cached resolution of one acyclic container whose value did not depend on
 * `open`.
 */
interface IMemoizedNode {
  value: unknown;
  size: number;
  components: string[];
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

  /** Active container objects on the current stack, refusing YAML object cycles. */
  openObjects: Set<object>;

  /** Shared acyclic container results within one group/open context. */
  memo: Map<object, IMemoizedNode>;

  /** Characters that the text may still take. */
  budget?: { left: number };

  /** Marks whether this walk hit an open `$ref` boundary. */
  hitOpen?: boolean;
}

/** A target written into its users. */
type IWrittenTarget = { value: unknown } & ITally;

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
 * says. They are no part of the target. A reference to it below such a key
 * names the target without the overrides, so it is written out there.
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

  /** The distinct targets that a value refers to, outside of what they hold. */
  const targetsOf = (
    value: unknown,
    targets: ITarget[] = [],
    seen: WeakSet<object> = new WeakSet<object>(),
    seenPointers: Set<string> = new Set<string>(),
  ): ITarget[] => {
    if (value === null || typeof value !== "object" || seen.has(value))
      return targets;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const element of value)
        targetsOf(element, targets, seen, seenPointers);
      return targets;
    }
    for (const [key, element] of Object.entries(value))
      if (key === "$ref" && typeof element === "string") {
        const target = normalized.referenceAt(element).target;
        if (target !== undefined && !seenPointers.has(target.pointer)) {
          seenPointers.add(target.pointer);
          targets.push(target);
        }
      } else if (!isData(value, key))
        targetsOf(element, targets, seen, seenPointers);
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
    let named: { members: Record<string, unknown>; tally: ITally } | undefined;
    if (targets.length > 1) {
      // The text of each target holds every other one at least once, nested in
      // the worst case. Compute the named form once and reuse it if expansion
      // exceeds the inline size budget.
      const tally = emptyTally();
      const members = nameEachOther(targets, {
        tally,
        group,
        openObjects: new Set(),
        memo: new Map(),
      });
      named = { members, tally };
    }
    const texts =
      named !== undefined && named.tally.size * targets.length > MAX_INLINE_SIZE
        ? undefined
        : writeOut(targets, group);
    if (texts !== undefined) {
      for (const [pointer, text] of texts) settled.set(pointer, text);
      return;
    }
    if (named === undefined) {
      const tally = emptyTally();
      const members = nameEachOther(targets, {
        tally,
        group,
        openObjects: new Set(),
        memo: new Map(),
      });
      named = { members, tally };
    }
    const digest = canonicalDigest({
      components: [...named.tally.components].sort(),
      members: named.members,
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
    const texts = new Map<string, IWrittenTarget>();
    const budget = { left: MAX_INLINE_SIZE };
    const memo = new Map<object, IMemoizedNode>();
    try {
      for (const { pointer, value } of targets) {
        const tally = emptyTally();
        const open = new Set([pointer]);
        const text = walk(value, {
          tally,
          group,
          open,
          openObjects: new Set(),
          memo,
          budget,
        });
        texts.set(pointer, { value: text, ...tally });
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
    if (state.openObjects.has(value))
      throw new Error("a Swagger schema contains an object cycle");
    const cached = state.memo.get(value);
    if (cached !== undefined) {
      spend(state, cached.size);
      for (const digest of cached.components)
        state.tally.components.add(digest);
      return cached.value;
    }
    state.openObjects.add(value);
    const sub: IWalk = {
      tally: emptyTally(),
      group: state.group,
      open: state.open,
      openObjects: state.openObjects,
      memo: state.memo,
      budget: state.budget,
      hitOpen: false,
    };
    try {
      // A container costs something, so that no walk is free.
      spend(sub, 1);
      let result: unknown;
      if (Array.isArray(value))
        result = value.map((element) => walk(element, sub));
      else {
        const written = (value as Record<string, unknown>)["$ref"];
        const reference =
          typeof written === "string"
            ? normalized.referenceAt(written)
            : undefined;
        const target = reference?.target;
        const { open } = sub;
        if (target === undefined || open?.has(target.pointer) === true) {
          if (target !== undefined) sub.hitOpen = true;
          const own = attributesOf(value, reference !== undefined, sub);
          if (reference === undefined) result = own;
          else {
            spend(sub, reference.reference.length);
            result = { $ref: reference.reference, ...own };
          }
        } else {
          const own = attributesOf(value, true, sub);
          open?.add(target.pointer);
          const content = contentOf(target, sub);
          open?.delete(target.pointer);
          // The decoded pointer, so that every spelling of it is one contract.
          if (content === undefined)
            result = { $ref: `#${target.pointer}`, ...own };
          else if (Object.keys(own).length === 0) result = content.value;
          else
            result =
              content.value === null || typeof content.value !== "object"
                ? own
                : { ...content.value, ...own };
        }
      }
      state.tally.size += sub.tally.size;
      for (const digest of sub.tally.components)
        state.tally.components.add(digest);
      if (sub.hitOpen) state.hitOpen = true;
      else
        state.memo.set(value, {
          value: result,
          size: sub.tally.size,
          components: [...sub.tally.components],
        });
      return result;
    } finally {
      state.openObjects.delete(value);
    }
  };

  /** What a target says, or nothing if its users name it. */
  const contentOf = (
    target: ITarget,
    state: IWalk,
  ): { value: unknown } | undefined => {
    if (state.group.has(target.pointer)) {
      state.hitOpen = true;
      return state.open === undefined
        ? undefined
        : { value: walk(target.value, state) };
    }
    const result = settled.get(target.pointer) ?? settle(target);
    if ("digest" in result) {
      state.tally.components.add(result.digest);
      return undefined;
    }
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
    // Entries, because an assignment to `__proto__` would make no key.
    const own: Array<[string, unknown]> = [];
    // The converter writes the attributes a reference does not have as
    // undefined. Such a key says nothing, so it must not override the target's.
    for (const [key, element] of Object.entries(holder)) {
      if (element === undefined || (key === "$ref" && referring)) continue;
      spend(state, key.length);
      if (isData(holder, key))
        own.push([
          key,
          literalValue(element, undefined, undefined, (size) =>
            spend(state, size),
          ),
        ]);
      else own.push([key, walk(element, state)]);
    }
    return Object.fromEntries(own);
  };

  return (value: unknown, tally: ITally): unknown =>
    walk(value, {
      tally,
      group: new Set(),
      openObjects: new Set(),
      memo: new Map(),
    });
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
  onSpend?: (size: number) => void,
): unknown => {
  const charge = (size: number): void => {
    if (onSpend !== undefined) onSpend(size);
    else if (tally !== undefined) tally.size += size;
  };
  if (value === null || typeof value !== "object") {
    charge(String(value).length);
    return value;
  }
  if (open.has(value))
    throw new Error("a Swagger literal value contains an object cycle");
  open.add(value);
  try {
    return Array.isArray(value)
      ? value.map((element) => literalValue(element, tally, open, onSpend))
      : Object.fromEntries(
          Object.entries(value).map(([key, element]) => {
            charge(key.length);
            return [key, literalValue(element, tally, open, onSpend)];
          }),
        );
  } finally {
    open.delete(value);
  }
};
