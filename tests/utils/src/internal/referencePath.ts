import { Session } from "node:inspector";
import { types } from "node:util";

/**
 * Tell through which references one of `owners` keeps one of `targets` alive.
 *
 * Whether an object can be released follows from the references to it. When the
 * engine collects it depends on the heap and on compiled code, so a case that
 * waits for a collection can fail without a defect (samchon/ttsc#3601).
 *
 * The walk follows properties, accessors, the entries of a `Map` and a `Set`,
 * bound arguments, settled promises and every variable a function can still
 * reach. A function reaches each variable that any function of the same scope
 * captured, also one it does not name. Of its module it reaches the state: each
 * variable that holds no function. A `WeakMap` keeps the value of each key that
 * an owner reaches.
 *
 * It does not follow what keeps nothing alive or belongs to no owner:
 *
 * - Any other entry of a `WeakMap`, a `WeakSet` and the target of a `WeakRef`.
 * - Prototypes, and the built-in modules of Node.
 * - The functions of a module and its imports. To include the state of another
 *   module, name one of its functions as an owner.
 *
 * The engine does not show who waits for a pending promise or what a suspended
 * generator holds. A walk that reaches one, or a function that settles a
 * promise, throws unless it finds a target. It cannot answer that nothing is
 * held. A walk that gets an answer of a form it does not know throws too. The
 * values of a `FinalizationRegistry` and the private `#` names of a class stay
 * unseen without an error, so a case names what they hold as owners.
 *
 * Keep the targets in a variable that no function captures. Otherwise the case
 * itself is a path to them.
 *
 * @param owners What stays alive.
 * @param targets What must be free to go.
 * @returns The first path found, or `undefined` when no owner reaches a target.
 * @evidence contracts/common.md#principled-implementation Reachability decides whether the engine may release an object, and the engine's own inspector names the variables a function holds.
 * @evidence contracts/common.md#clear-and-simple-design One breadth-first walk with one list of what it leaves out.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Neither a collection nor a pause decides. A walk that grows past its limit, meets a value it cannot look into or gets an answer it cannot read throws instead of answering.
 * @evidence contracts/common.md#meaningful-documentation The prose states what is followed, what is not and how a case has to hold its targets.
 * @evidence contracts/portability.md#os-neutral-implementation The walk asks the engine only, which answers alike on every system.
 * @evidence contracts/performance.md#efficient-algorithms Each object is visited once. Only functions, promises, proxies and weak maps cost requests to the inspector.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every question concerns another moment of the program.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The inspector's handles are released after each function and the session ends with the call.
 */
export function referencePath(
  owners: readonly object[],
  targets: readonly object[],
): string | undefined {
  const wanted = new Set(targets);
  const builtins = builtinValues();
  const found = new Map<object, { by: string; from?: object }>();
  const queue: object[] = [];
  /** What weak maps in reach hold for keys that are not. */
  const waiting = new Map<unknown, { map: object; value: unknown }[]>();
  const visit = (value: unknown, by: string, from?: object): void => {
    if (value === null) return;
    if (typeof value !== "object" && typeof value !== "function") return;
    if (found.has(value) || builtins.has(value)) return;
    found.set(value, { by, from });
    queue.push(value);
    for (const entry of waiting.get(value) ?? [])
      visit(entry.value, "<weak value>", entry.map);
  };
  const visitWeakly = (map: object, entries: readonly IEntry[]): void => {
    for (const { key, value } of entries) {
      const lives =
        typeof key === "symbol" ||
        builtins.has(key) ||
        found.has(key as object);
      const held = waiting.get(key);
      if (lives) visit(value, "<weak value>", map);
      else if (held === undefined) waiting.set(key, [{ map, value }]);
      else held.push({ map, value });
    }
  };
  const describe = (value: object): string => {
    const steps: string[] = [];
    for (let at: object | undefined = value; at !== undefined; ) {
      const step: { by: string; from?: object } = found.get(at)!;
      steps.unshift(step.by);
      at = step.from;
    }
    return steps.join(" ");
  };
  owners.forEach((owner, index) => visit(owner, `owner ${index}`));
  const inspector = openInspector();
  const internalsOf = (value: object): [string, unknown][] => {
    try {
      return inspector.internalsOf(value);
    } catch (cause) {
      throw new Error(
        `The walk cannot read ${describe(value)}: ${(cause as Error).message}`,
        { cause },
      );
    }
  };
  let hidden: object | undefined;
  try {
    for (const value of queue) {
      if (wanted.has(value)) return describe(value);
      if (queue.length > LIMIT)
        throw new Error(`The walk left its owners: ${describe(value)}`);
      if (!types.isProxy(value))
        for (const [by, next] of ownReferences(value)) visit(next, by, value);
      if (types.isGeneratorObject(value) || settlesPromise(value))
        hidden ??= value;
      if (
        typeof value === "function" ||
        types.isProxy(value) ||
        types.isPromise(value) ||
        types.isWeakMap(value)
      )
        for (const [by, next] of internalsOf(value))
          if (by === PENDING) hidden ??= value;
          else if (by === ENTRIES) visitWeakly(value, next as IEntry[]);
          else visit(next, by, value);
    }
  } finally {
    inspector.close();
  }
  if (hidden !== undefined)
    throw new Error(`The walk cannot look into ${describe(hidden)}`);
  return undefined;
}

/**
 * Whether a value is one of the two functions that settle a promise. Like every
 * unnamed function of the engine it holds what no request shows.
 */
function settlesPromise(value: object): boolean {
  return (
    typeof value === "function" &&
    !types.isProxy(value) &&
    Reflect.getOwnPropertyDescriptor(value, "name")?.value === "" &&
    Function.prototype.toString.call(value) === "function () { [native code] }"
  );
}

/**
 * The internal properties of which V8 lists one for every value of these kinds.
 * An answer without it says nothing about what the value holds.
 */
function expectedInternals(value: object): readonly string[] {
  if (types.isProxy(value)) return ["[[Target]]"];
  if (types.isPromise(value)) return [PENDING];
  if (types.isWeakMap(value)) return [ENTRIES];
  return ["[[Scopes]]", "[[TargetFunction]]"];
}

/**
 * The entries of a weak map. V8 lists them in an array without a prototype, so
 * it is read by its indices, and each entry has a `key` and a `value`
 * (`V8Debugger::collectionsEntries`).
 */
function readEntries(answer: unknown): IEntry[] {
  if (!Array.isArray(answer)) throw new Error(`${ENTRIES} is no array`);
  return Array.from(answer as ArrayLike<unknown>, (entry) => {
    if (
      typeof entry !== "object" ||
      entry === null ||
      !("key" in entry && "value" in entry)
    )
      throw new Error(`${ENTRIES} lists an entry without a key and a value`);
    return { key: entry.key, value: entry.value };
  });
}

/** What a value refers to by its properties and entries. */
function* ownReferences(value: object): Iterable<[string, unknown]> {
  if (types.isAnyArrayBuffer(value) || ArrayBuffer.isView(value)) return;
  if (types.isMap(value)) {
    const entries: [unknown, unknown][] = [];
    Map.prototype.forEach.call(value, (entry, key) =>
      entries.push([key, entry]),
    );
    for (const [key, entry] of entries) {
      yield ["<key>", key];
      yield [typeof key === "string" ? `<${key}>` : "<value>", entry];
    }
  } else if (types.isSet(value)) {
    const entries: unknown[] = [];
    Set.prototype.forEach.call(value, (entry) => entries.push(entry));
    for (const entry of entries) yield ["<member>", entry];
  }
  for (const name of isTimer(value) ? TIMER_FIELDS : Reflect.ownKeys(value)) {
    // The methods of a class belong to its module.
    if (typeof value === "function" && name === "prototype") continue;
    const property = Reflect.getOwnPropertyDescriptor(value, name);
    if (property === undefined) continue;
    yield [`.${String(name)}`, property.value];
    yield [`.get ${String(name)}`, property.get];
    yield [`.set ${String(name)}`, property.set];
  }
}

/** Node links every timer of a thread, so only what one runs belongs to it. */
function isTimer(value: object): boolean {
  const name: unknown = Object.getPrototypeOf(value)?.constructor?.name;
  return name === "Timeout" || name === "Immediate";
}

const TIMER_FIELDS = ["_onTimeout", "_timerArgs", "_onImmediate", "_argv"];

/** The global object, the common built-in modules and what they export. */
function builtinValues(): Set<unknown> {
  const values = new Set<unknown>([globalThis, process]);
  const owners: object[] = [globalThis];
  for (const name of BUILTIN_MODULES) {
    const module = process.getBuiltinModule(name);
    if (module !== undefined) owners.push(module);
  }
  for (const owner of owners) {
    values.add(owner);
    for (const property of Object.values<PropertyDescriptor>(
      Object.getOwnPropertyDescriptors(owner),
    ))
      if (
        typeof property.value === "object" ||
        typeof property.value === "function"
      )
        values.add(property.value);
  }
  return values;
}

const BUILTIN_MODULES = [
  "assert",
  "async_hooks",
  "buffer",
  "child_process",
  "crypto",
  "events",
  "fs",
  "fs/promises",
  "inspector",
  "module",
  "os",
  "path",
  "perf_hooks",
  "process",
  "readline",
  "stream",
  "stream/promises",
  "timers",
  "timers/promises",
  "url",
  "util",
  "v8",
  "vm",
  "worker_threads",
];

/** What the language does not show of a value, asked of the engine. */
function openInspector(): {
  close(): void;
  internalsOf(value: object): [string, unknown][];
} {
  const session = new Session();
  const post = <T extends object>(method: string, params: object): T => {
    const reply: {
      error?: Error | null;
      result?: { exceptionDetails?: { text: string } };
    } = {};
    // A session of the same thread answers before `post` returns.
    session.post(method, params, (error: Error | null, result?: object) => {
      reply.error = error;
      reply.result = result;
    });
    if (reply.error) throw reply.error;
    if (reply.result === undefined)
      throw new Error(`The inspector did not answer ${method}`);
    if (reply.result.exceptionDetails !== undefined)
      throw new Error(
        `The inspector failed at ${method}: ${reply.result.exceptionDetails.text}`,
      );
    return reply.result as T;
  };
  const propertiesOf = (objectId: string) =>
    post<{ internalProperties?: IProperty[]; result: IProperty[] }>(
      "Runtime.getProperties",
      { objectId, ownProperties: true },
    );
  // Values pass between the program and the inspector through this object.
  const port: { value?: unknown; values: unknown[] } = { values: [] };
  const name = Symbol.for("ttsc.referencePath");
  const call = (declaration: string, values: readonly string[] = []) =>
    post<{ result: { objectId?: string } }>("Runtime.callFunctionOn", {
      arguments: values.map((objectId) => ({ objectId })),
      functionDeclaration: declaration,
      objectGroup: GROUP,
      objectId: portId,
    }).result.objectId;

  session.connect();
  let portId = "";
  try {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      value: port,
    });
    portId = post<{ result: { objectId: string } }>("Runtime.evaluate", {
      expression: `globalThis[Symbol.for("${name.description}")]`,
    }).result.objectId;
  } catch (error) {
    session.disconnect();
    throw error;
  } finally {
    Reflect.deleteProperty(globalThis, name);
  }
  return {
    close: () => session.disconnect(),
    internalsOf: (value) => {
      port.value = value;
      const held: [string, string][] = [];
      let pending = false;
      try {
        const id = call("function () { return this.value; }")!;
        const internals = propertiesOf(id).internalProperties ?? [];
        const expected = expectedInternals(value);
        if (!internals.some(({ name }) => expected.includes(name)))
          throw new Error(
            `the inspector did not list ${expected.join(" or ")}`,
          );
        for (const internal of internals) {
          const objectId = internal.value?.objectId;
          if (internal.name === PENDING)
            pending = internal.value?.value === "pending";
          if (objectId === undefined) continue;
          if (internal.name === "[[Scopes]]") {
            for (const scope of propertiesOf(objectId).result) {
              if (scope.value?.objectId === undefined) continue;
              // The outermost scopes are the module and the global object.
              const { description } = scope.value;
              if (/^(?:Global|Script)\b/.test(description!)) break;
              const variables = propertiesOf(scope.value.objectId).result;
              if (variables.some(({ name }) => NODE_VARIABLE.test(name))) break;
              const module =
                /^Module\b/.test(description!) ||
                variables.some(({ name }) => IMPORT_VARIABLE.test(name));
              for (const variable of variables)
                if (
                  variable.value?.objectId !== undefined &&
                  !(module && isOfModule(variable))
                )
                  held.push([`(${variable.name})`, variable.value.objectId]);
              if (module) break;
            }
          } else if (INTERNALS.has(internal.name))
            held.push([internal.name, objectId]);
        }
        call(
          "function (...values) { this.values = values; }",
          held.map(([, objectId]) => objectId),
        );
        if (port.values.length !== held.length)
          throw new Error("the inspector did not hand over every value");
        return [
          ...port.values.map((next, index): [string, unknown] => [
            held[index]![0],
            held[index]![0] === ENTRIES ? readEntries(next) : next,
          ]),
          ...(pending ? [[PENDING, undefined] as [string, unknown]] : []),
        ];
      } finally {
        port.value = undefined;
        port.values = [];
        post("Runtime.releaseObjectGroup", { objectGroup: GROUP });
      }
    },
  };
}

/** Whether a variable of a module is a function, an import or its frame. */
function isOfModule({ name, value }: IProperty): boolean {
  return (
    value!.type === "function" ||
    IMPORT_VARIABLE.test(name) ||
    name === "exports" ||
    name === "module"
  );
}

interface IProperty {
  name: string;
  value?: {
    description?: string;
    objectId?: string;
    type?: string;
    value?: unknown;
  };
}

/** An entry of a weak map as the inspector lists it. */
interface IEntry {
  key: unknown;
  value: unknown;
}

const PENDING = "[[PromiseState]]";

const ENTRIES = "[[Entries]]";

const INTERNALS = new Set([
  ENTRIES,
  "[[BoundArgs]]",
  "[[BoundThis]]",
  "[[Handler]]",
  "[[PromiseResult]]",
  "[[Target]]",
  "[[TargetFunction]]",
]);

/**
 * An import as TypeScript names it, which only the scope of a whole CommonJS
 * module has.
 */
const IMPORT_VARIABLE = /^\w+_\d+$/;

/** A primordial, which only the scope of Node's own modules has. */
const NODE_VARIABLE =
  /^(?:internalBinding|primordials)$|^(?:Array|Function|Map|Object|Promise|Reflect|RegExp|Set|String|Symbol)Prototype[A-Z]/;

const GROUP = "referencePath";

/** More objects than any owner of a unit case holds. */
const LIMIT = 200_000;
