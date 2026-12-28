import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { FilesystemWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/FilesystemWatch";
import { createFilesystemWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/createFilesystemWatch";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a Windows watch ends once when its directory is removed or moved
 * away.
 *
 * Node 22 and later repeat the removal without end, as a `rename` with the full
 * path of the watched directory, until the watch is closed (nodejs/node#61398),
 * and Node 20 lets the watch fail. No version tells a move: the watch stays
 * with the moved directory, and only a watch on the parent hears it. A watch
 * that ended unnoticed stayed deaf after another directory took the place
 * (samchon/ttsc#2996).
 *
 * 1. Watch a directory the way Windows does and name an entry, an entry with the
 *    directory's own name, and lost names. All of them are heard.
 * 2. Name the directory by its full path three times: the native watch is closed
 *    once, one error is told and nothing is heard. Let the watch of another
 *    directory fail: its own error is told.
 * 3. Watch two neighbours. Their parent is watched once, without what lies deeper.
 *    A change of an entry, another name, another case of the name and lost
 *    names end nothing. The other case is told to its directory's watch alone.
 * 4. Move one away, and replace the other by a move. Each watch ends once, and the
 *    parent's closes with the last. Watch a file and move its directory away:
 *    its watch ends too.
 * 5. Remove the parent, and let one fail: each watch below ends once. Refuse the
 *    parent: the watch still opens. Refuse the watch itself: its parent is
 *    released. Close a watch: nothing reaches its owner any more.
 *
 * @evidence contracts/testing.md#behavioral-verification The production watch and adapter run over directories that are really moved, with an authored native watch that only delivers what Node sent on Windows.
 * @evidence contracts/testing.md#independent-expectations The events are those Node 20, 22, 24 and 26 printed on windows-2025, and one directory that leaves its place is one end.
 * @evidence contracts/testing.md#distinguishing-cases The directory's full path against its bare name, a moved directory against one only named, a replaced one, a file, a removed, a failed and a refused parent, and an owner that closed. Without the parent's watch no move ends anything.
 * @evidence contracts/testing.md#execution-ownership Authored callbacks in process on every platform over a test-owned tree; no native watch opens.
 */
export function test_windows_watch_ends_once_when_its_directory_is_removed(): void {
  const natives: INative[] = [];
  let refused: string | undefined;
  const watch = createFilesystemWatch("win32", ((
    location: string,
    options: { recursive?: boolean },
    listener: INative["deliver"],
  ) => {
    if (location === refused) throw new Error("EPERM");
    const native: INative = {
      closed: 0,
      deliver: listener,
      fail: () => assert.fail("nobody listens"),
      location,
      recursive: options.recursive === true,
    };
    natives.push(native);
    return {
      close: () => {
        native.closed += 1;
      },
      on: (_event: "error", report: INative["fail"]) => {
        native.fail = report;
      },
    };
  }) as unknown as FilesystemWatch);
  const heard: (string | null)[] = [];
  const errors: string[] = [];
  const open = (location: string) => {
    const watcher = watchDirectoryThroughFsWatch(
      location,
      true,
      (_event, name) => heard.push(name),
      watch,
    );
    watcher.on("error", (error) =>
      errors.push(
        `${path.basename(location)}: ${(error as NodeJS.ErrnoException).code ?? error.message}`,
      ),
    );
    return watcher;
  };
  /** The one open native watch of a location. */
  const at = (location: string): INative => {
    const found = active().filter((native) => native.location === location);
    assert.equal(found.length, 1, `${location} is watched once`);
    return found[0]!;
  };
  const active = (): INative[] => natives.filter(({ closed }) => closed === 0);
  /** Require that everything was released once, and begin anew. */
  const released = (): void => {
    assert.ok(natives.splice(0).every(({ closed }) => closed === 1));
    assert.deepEqual(heard.splice(0), []);
  };

  // 1.
  open("C:\\sibling\\lib");
  const library = at("C:\\sibling\\lib");
  for (const name of ["index.d.ts", "lib", null])
    library.deliver("rename", name);
  assert.deepEqual(heard.splice(0), ["index.d.ts", "lib", null]);
  assert.equal(library.closed, 0);

  // 2.
  for (let i = 0; i < 3; ++i)
    library.deliver("rename", "\\\\?\\C:\\sibling\\lib");
  assert.equal(errors.length, 1);
  assert.match(errors.pop()!, /ENOENT$/);
  open("C:\\sibling\\src");
  at("C:\\sibling\\src").fail(new Error("EPERM"));
  assert.equal(errors.length, 1);
  assert.match(errors.pop()!, /EPERM$/);
  released();

  // 3.
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-windows-watch-ends-"),
  );
  const parent = path.join(base, "packages");
  const lib = path.join(parent, "lib");
  const src = path.join(parent, "src");
  const other = path.join(base, "other");
  for (const directory of [lib, src, other])
    fs.mkdirSync(directory, { recursive: true });
  open(lib);
  open(src);
  const holder = at(parent);
  assert.deepEqual(
    natives.map(({ location, recursive }) => [location, recursive]),
    [
      [parent, false],
      [lib, true],
      [src, true],
    ],
  );
  holder.deliver("change", "lib");
  for (const name of ["other", "LIB", null]) holder.deliver("rename", name);
  assert.equal(active().length, 3);
  assert.deepEqual(errors, []);
  assert.deepEqual(heard.splice(0), ["LIB"]);

  // 4.
  const former = [at(lib), at(src)];
  fs.renameSync(lib, `${lib}-moved`);
  for (const name of ["lib", "lib-moved", "lib"])
    holder.deliver("rename", name);
  assert.deepEqual(errors.splice(0), ["lib: ENOENT"]);
  assert.deepEqual(active(), [holder, former[1]]);
  fs.renameSync(src, `${src}-moved`);
  fs.renameSync(other, src);
  for (const name of ["src", "src-moved", "src"])
    holder.deliver("rename", name);
  for (const native of former) native.deliver("change", "index.ts");
  assert.deepEqual(errors.splice(0), ["src: ENOENT"]);
  released();

  const file = path.join(src, "value.d.ts");
  fs.writeFileSync(file, "export {};\n", "utf8");
  open(file);
  fs.renameSync(src, other);
  at(parent).deliver("rename", "src");
  assert.deepEqual(errors.splice(0), ["value.d.ts: ENOENT"]);
  released();

  // 5.
  fs.renameSync(other, src);
  fs.mkdirSync(lib);
  for (const [end, code] of [
    [
      (native: INative) => {
        for (let i = 0; i < 3; ++i)
          native.deliver("rename", path.win32.toNamespacedPath(parent));
      },
      "ENOENT",
    ],
    [(native: INative) => native.fail(new Error("failed")), "failed"],
  ] as const) {
    open(lib);
    open(src);
    end(at(parent));
    assert.deepEqual(errors.splice(0), [`lib: ${code}`, `src: ${code}`]);
    released();
  }

  refused = parent;
  const alone = open(lib);
  at(lib).deliver("change", "index.ts");
  assert.deepEqual(heard.splice(0), ["index.ts"]);
  alone.close();
  released();

  refused = lib;
  assert.throws(() => open(lib), /EPERM/);
  released();

  refused = undefined;
  const closing = open(lib);
  const [above, own] = [at(parent), at(lib)];
  closing.close();
  closing.close();
  fs.rmSync(lib, { recursive: true });
  above.deliver("rename", "lib");
  own.deliver("rename", path.win32.toNamespacedPath(lib));
  own.fail(new Error("late"));
  assert.deepEqual(errors, []);
  released();
}

/** A native watch whose events and failure the test authors. */
interface INative {
  closed: number;
  deliver: (event: string, name: string | null) => void;
  fail: (error: Error) => void;
  location: string;
  recursive: boolean;
}
