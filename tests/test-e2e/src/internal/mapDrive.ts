import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { E2eProcessTrace } from "../../../utils/src/E2eProcessTrace";

/**
 * Name a local folder by a network drive, as a user of a file server would.
 *
 * TypeScript opens no path that starts with a server name, so a share needs a
 * drive letter. The drive is mapped to the administrative share of the folder's
 * own drive. It lasts beyond this process, so the caller releases it whatever
 * happens in between.
 *
 * @param root Physical path of an existing folder.
 * @returns The path of the folder on the mapped drive, or undefined when this
 *   host does not serve that share or refuses every free letter.
 * @evidence contracts/common.md#principled-implementation Windows maps the drive itself with its own command, so every later path goes through the real network redirector.
 * @evidence contracts/common.md#clear-and-simple-design One call gives the name and the way to take it back to each case that needs a share.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A letter is used only after the command reported success, and a refused removal throws. The caller decides what a host without the share means.
 * @evidence contracts/common.md#meaningful-documentation The prose says why a letter is needed, what the drive stands for and who releases it.
 * @evidence contracts/portability.md#os-neutral-implementation Only Windows has drive letters, and its callers run there. A letter that another process takes first is refused by the command, and the next one is tried.
 * @evidence contracts/performance.md#efficient-algorithms At most twenty-two letters are tried, and the first free one ends the search.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each case maps and removes its own drive, so none can depend on the state of another.
 * @evidence contracts/performance.md#bound-retention-and-release-resources release removes the only resource, and a drive that another program still uses is removed as well.
 */
export function mapDrive(
  root: string,
): { path: string; release: () => void } | undefined {
  const drive = path.parse(root).root;
  const below = path.relative(drive, root);
  const share = `\\\\localhost\\${drive[0]}$`;
  if (!fs.existsSync(path.join(share, below))) return undefined;
  for (const letter of "ZYXWVUTSRQPONMLKJIHGFE") {
    const mapped = `${letter}:`;
    if (fs.existsSync(`${mapped}\\`)) continue;
    const net = (...args: string[]) =>
      E2eProcessTrace.spawnSync("net", ["use", mapped, ...args], {
        encoding: "utf8",
        windowsHide: true,
      });
    // A letter can belong to a share that does not answer now.
    if (net(share, "/persistent:no").status !== 0) continue;
    return {
      path: path.join(`${mapped}\\`, below),
      release: () => {
        const { status, stderr } = net("/delete", "/yes");
        assert.equal(status, 0, stderr);
      },
    };
  }
  return undefined;
}
