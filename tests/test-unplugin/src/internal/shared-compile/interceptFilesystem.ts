import fs from "node:fs";

/** The operations of the filesystem, each passed through `around`. */
export function interceptFilesystem(
  around: (
    method: string,
    args: unknown[],
    call: () => Promise<unknown>,
  ) => Promise<unknown>,
): typeof fs.promises {
  return new Proxy(fs.promises, {
    get: (target, property) => {
      const member = Reflect.get(target, property);
      return typeof member === "function"
        ? (...args: unknown[]) =>
            around(String(property), args, () =>
              Reflect.apply(member, target, args),
            )
        : member;
    },
  });
}
