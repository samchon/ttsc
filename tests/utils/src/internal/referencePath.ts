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
 * captured, also one it does not name.
 *
 * It does not follow what keeps nothing alive or belongs to no owner:
 *
 * - The entries of a `WeakMap` or a `WeakSet`, and the target of a `WeakRef`.
 * - Prototypes, the variables of a module, and the built-in modules of Node.
 * - The reactions of a pending promise, which the engine does not show.
 *
 * Keep the targets in a variable that no function captures. Otherwise the case
 * itself is a path to them.
 *
 * @param owners What stays alive.
 * @param targets What must be free to go.
 * @returns The first path found, or `undefined` when no owner reaches a target.
 * @evidence contracts/common.md#principled-implementation Reachability decides whether the engine may release an object, and the engine's own inspector names the variables a function holds.
 * @evidence contracts/common.md#clear-and-simple-design One breadth-first walk with one list of what it leaves out.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Neither a collection nor a pause decides. A walk that grows past its limit throws instead of answering.
 * @evidence contracts/common.md#meaningful-documentation The prose states what is followed, what is not and how a case has to hold its targets.
 * @evidence contracts/portability.md#os-neutral-implementation The walk asks the engine only, which answers alike on every system.
 * @evidence contracts/performance.md#efficient-algorithms Each object is visited once. Only functions, promises and proxies cost requests to the inspector.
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
  const visit = (value: unknown, by: string, from?: object): void => {
    if (value === null) return;
    if (typeof value !== "object" && typeof value !== "function") return;
    if (found.has(value) || builtins.has(value)) return;
    found.set(value, { by, from });
    queue.push(value);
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
  try {
    for (const value of queue) {
      if (wanted.has(value)) return describe(value);
      if (queue.length > LIMIT)
        throw new Error(`The walk left its owners: ${describe(value)}`);
      if (!types.isProxy(value))
        for (const [by, next] of ownReferences(value)) visit(next, by, value);
      if (
        typeof value === "function" ||
        types.isProxy(value) ||
        types.isPromise(value)
      )
        for (const [by, next] of inspector.internalsOf(value))
          visit(next, by, value);
    }
  } finally {
    inspector.close();
  }
  return undefined;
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
    const reply: { error?: Error | null; result?: object } = {};
    // A session of the same thread answers before `post` returns.
    session.post(method, params, (error: Error | null, result?: object) => {
      reply.error = error;
      reply.result = result;
    });
    if (reply.error) throw reply.error;
    if (reply.result === undefined)
      throw new Error(`The inspector did not answer ${method}`);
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
      try {
        const id = call("function () { return this.value; }")!;
        for (const internal of propertiesOf(id).internalProperties ?? []) {
          const objectId = internal.value?.objectId;
          if (objectId === undefined) continue;
          if (internal.name === "[[Scopes]]") {
            for (const scope of propertiesOf(objectId).result) {
              if (scope.value?.objectId === undefined) continue;
              // The outermost scopes are the module and the global object.
              if (/^(?:Global|Module|Script)\b/.test(scope.value.description!))
                break;
              const variables = propertiesOf(scope.value.objectId).result;
              if (variables.some(({ name }) => MODULE_VARIABLE.test(name)))
                break;
              for (const variable of variables)
                if (variable.value?.objectId !== undefined)
                  held.push([`(${variable.name})`, variable.value.objectId]);
            }
          } else if (INTERNALS.has(internal.name))
            held.push([internal.name, objectId]);
        }
        call(
          "function (...values) { this.values = values; }",
          held.map(([, objectId]) => objectId),
        );
        return port.values.map((next, index) => [held[index]![0], next]);
      } finally {
        port.value = undefined;
        port.values = [];
        post("Runtime.releaseObjectGroup", { objectGroup: GROUP });
      }
    },
  };
}

interface IProperty {
  name: string;
  value?: { description?: string; objectId?: string };
}

const INTERNALS = new Set([
  "[[BoundArgs]]",
  "[[BoundThis]]",
  "[[Handler]]",
  "[[PromiseResult]]",
  "[[Target]]",
  "[[TargetFunction]]",
]);

/**
 * A variable that only the scope of a whole CommonJS module has: an import as
 * TypeScript names it, or a primordial of Node's own modules.
 */
const MODULE_VARIABLE =
  /^\w+_\d+$|^(?:internalBinding|primordials)$|^(?:Array|Function|Map|Object|Promise|Reflect|RegExp|Set|String|Symbol)Prototype[A-Z]/;

const GROUP = "referencePath";

/** More objects than any owner of a unit case holds. */
const LIMIT = 200_000;
