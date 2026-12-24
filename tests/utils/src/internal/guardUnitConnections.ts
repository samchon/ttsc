import type dgram from "node:dgram";
import type dns from "node:dns";
import net from "node:net";

/**
 * Refuse every connection, datagram and name lookup that leaves this machine.
 *
 * A case that asks a registry or a site passes or fails with the network. Named
 * pipes and the loopback interface stay open, because a case may serve itself
 * there.
 *
 * @param target Module objects whose sockets and lookups are guarded.
 * @param refuse Records the refused deed and throws.
 * @evidence contracts/common.md#principled-implementation fetch, http, https and tls all connect through net.Socket.prototype.connect, and every datagram leaves through dgram.Socket.prototype.send, so the check sits before a name is resolved. A lookup of its own passes one of the functions of dns.
 * @evidence contracts/common.md#clear-and-simple-design One question, whether a host is this machine, serves all three modules; each function only reads the argument forms Node documents.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only a loopback host, an address without a name or a path passes; another name for this machine is refused rather than resolved. A resolver asks a server even for localhost, so it is always refused.
 * @evidence contracts/common.md#meaningful-documentation States why the network is refused and what stays open.
 * @evidence contracts/portability.md#os-neutral-implementation The loopback hosts and Node's argument forms are the same on every system.
 * @evidence contracts/performance.md#efficient-algorithms Each connection, datagram and lookup costs a few comparisons.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every connection is judged by its own arguments.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The replacements hold no state and open nothing.
 */
export function guardUnitConnections(
  target: { dgram: typeof dgram; dns: typeof dns; net: typeof net },
  refuse: (deed: string) => never,
): void {
  const socket = target.net.Socket.prototype;
  const { connect } = socket;
  socket.connect = function (this: net.Socket, ...args: unknown[]) {
    // net.connect() passes the arguments it already normalized as one array.
    const [first, second] = Array.isArray(args[0]) ? args[0] : args;
    const { path, host, port } =
      typeof first === "object" && first !== null
        ? (first as { path?: string; host?: string; port?: unknown })
        : typeof first === "string" && !/^\d+$/.test(first)
          ? { path: first, host: undefined, port: undefined }
          : {
              path: undefined,
              host: typeof second === "string" ? second : undefined,
              port: first,
            };
    if (!path && leaves(host)) refuse(`connect to ${host}:${port}`);
    return Reflect.apply(connect, this, args);
  } as typeof connect;

  const datagrams = target.dgram.Socket.prototype as unknown as Functions;
  const { connect: associate, send } = datagrams;
  datagrams.connect = function (this: unknown, ...args) {
    const [port, address] = args;
    if (leaves(address)) refuse(`connect to ${address}:${port}`);
    return Reflect.apply(associate!, this, args);
  };
  datagrams.send = function (this: unknown, ...args) {
    // The message alone comes first, or with its offset and length.
    const [port, address] =
      args[4] || (args[3] && typeof args[3] !== "function")
        ? args.slice(3)
        : args.slice(1);
    if (leaves(address)) refuse(`send to ${address}:${port}`);
    return Reflect.apply(send!, this, args);
  };

  const { dns } = target;
  const ask = (owner: object, rejects: boolean): void => {
    const functions = owner as Functions;
    for (const name of Object.getOwnPropertyNames(owner)) {
      const isLookup = name === "lookup";
      if (!isLookup && !/^(resolve|reverse$|lookupService$)/.test(name))
        continue;
      const original = functions[name]!;
      const check = ([asked]: unknown[]): void => {
        if (!isLookup || (leaves(asked) && net.isIP(String(asked)) === 0))
          refuse(`look up ${asked}`);
      };
      functions[name] = rejects
        ? async function (this: unknown, ...args) {
            check(args);
            return Reflect.apply(original, this, args);
          }
        : function (this: unknown, ...args) {
            check(args);
            return Reflect.apply(original, this, args);
          };
    }
  };
  ask(dns, false);
  ask(dns.Resolver.prototype, false);
  ask(dns.promises, true);
  ask(dns.promises.Resolver.prototype, true);
}

/** Whether this names a host that is not this machine. */
function leaves(host: unknown): boolean {
  return typeof host === "string" && host !== "" && !LOOPBACK.has(host);
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

type Functions = Record<string, (this: unknown, ...args: unknown[]) => unknown>;
