import type net from "node:net";

/**
 * Refuse every connection that leaves this machine.
 *
 * A case that asks a registry or a site passes or fails with the network. Named
 * pipes and the loopback interface stay open, because a case may serve itself
 * there.
 *
 * @param target Module object whose sockets are guarded.
 * @param refuse Records the refused deed and throws.
 * @evidence contracts/common.md#principled-implementation fetch, http, https and tls all connect through net.Socket.prototype.connect, so the check sits where a TCP connection begins and before its name is resolved.
 * @evidence contracts/common.md#clear-and-simple-design One replaced method reads the three argument forms Node documents.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only a literal loopback host or a path passes; another name for this machine is refused rather than resolved.
 * @evidence contracts/common.md#meaningful-documentation States why the network is refused and what stays open.
 * @evidence contracts/portability.md#os-neutral-implementation The loopback hosts and Node's argument forms are the same on every system.
 * @evidence contracts/performance.md#efficient-algorithms Each connection costs a few comparisons.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every connection is judged by its own arguments.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The replacement holds no state and opens nothing.
 */
export function guardUnitConnections(
  target: typeof net,
  refuse: (deed: string) => never,
): void {
  const { prototype } = target.Socket;
  const { connect } = prototype;
  prototype.connect = function (this: net.Socket, ...args: unknown[]) {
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
    if (!path && host && !LOOPBACK.has(host))
      refuse(`connect to ${host}:${port}`);
    return Reflect.apply(connect, this, args);
  } as typeof connect;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
