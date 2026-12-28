import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { MemberLinkWatch } from "../../../../packages/ttsc/src/launcher/internal/watch/MemberLinkWatch";
import { TestProject } from "../../../utils/src/TestProject";
import { authorDirectoryWatches } from "./authorDirectoryWatches";
import { waitPastFileTimeSlack } from "./waitPastFileTimeSlack";

/**
 * Create a workspace whose project `app` uses the package `dep` through a link
 * into a virtual store, and watch the links of its members.
 *
 * The project has a `node_modules` of its own, which is nearer to its sources
 * and holds nothing yet. Every file is aged when this answers.
 */
export async function authorMemberLinks() {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-member-links-"),
  );
  const at = (...parts: string[]): string => path.join(base, ...parts);
  const create = (location: string): string => {
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, "export {};\n", "utf8");
    return location;
  };
  /** The package's own directory in the store, by its version. */
  const store = (version: number): string =>
    at("node_modules", ".store", `dep@${version}`, "node_modules", "dep");
  const link = at("node_modules", "dep");
  /** Make a location a link to another directory, whatever it led to. */
  const point = (location: string, target: string): void => {
    if (fs.existsSync(location))
      if (process.platform === "win32") fs.rmdirSync(location);
      else fs.unlinkSync(location);
    fs.symlinkSync(
      target,
      location,
      process.platform === "win32" ? "junction" : "dir",
    );
  };
  const nearer = at("app", "node_modules");
  /** The members; a case adds the sources it needs. */
  const files = [
    create(at("app", "src", "main.ts")),
    create(path.join(store(1), "dist", "index.d.ts")),
  ];
  create(path.join(store(2), "dist", "index.d.ts"));
  fs.mkdirSync(nearer);
  point(link, store(1));
  /** Let everything written so far lie before whatever is read from now on. */
  const age = (): Promise<void> => waitPastFileTimeSlack(base);
  await age();
  const turn = (): Promise<void> =>
    new Promise((resolve) => setImmediate(resolve));

  /**
   * Open one watch, whose topology hears every directory or none.
   *
   * @param listing Runs before a directory is listed. A throw refuses it.
   */
  const open = (heard: boolean, listing?: (location: string) => void) => {
    const backend = authorDirectoryWatches();
    /** What was resolved although nothing stands there. */
    const absent: string[] = [];
    const arrived: string[] = [];
    const errors: unknown[] = [];
    const listed: string[] = [];
    const moved: string[][] = [];
    const stood: string[][] = [];
    const watch = new MemberLinkWatch(
      {
        hears: () => () => heard,
        onArrived: (location) => arrived.push(location),
        onError: (error) => errors.push(error),
        onMoved: (links) => moved.push([...links]),
        onStanding: (directories) => stood.push([...directories]),
        openDirectoryWatch: backend.open,
      },
      ((location: string, options: { withFileTypes: true }) => {
        // What lies above the workspace is this system's own.
        if (location.startsWith(base)) listed.push(location);
        listing?.(location);
        return fs.readdirSync(location, options);
      }) as typeof fs.readdirSync,
      (location) => {
        if (!fs.existsSync(location)) absent.push(location);
        return fs.realpathSync.native(location);
      },
    );
    return {
      absent,
      /** What arrived since the last question. */
      arrivals: () => arrived.splice(0),
      errors,
      /** Which directories were listed since the last question. */
      listings: () => listed.splice(0).sort(),
      /** Which links moved, once an event without a name was decided. */
      moves: async (): Promise<string[][]> => {
        assert.equal(watch.hear(), false, "no name names no link");
        await turn();
        return moved.splice(0);
      },
      /** The packages handed over to be heard inside. */
      stood,
      watch,
      watches: backend.watches,
    };
  };

  return {
    age,
    at,
    create,
    files,
    link,
    /** The members as a build reports them, in a new map every time. */
    members: (): Map<string, string> =>
      new Map(files.map((file) => [file, file])),
    nearer,
    open,
    point,
    store,
    turn,
  };
}
