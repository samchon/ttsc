import assert from "node:assert/strict";
import path from "node:path";

import { createConfigLoaderTempDirectory } from "../../../../../packages/lint/src/internal/createConfigLoaderTempDirectory";
import { AuthoredVolumes } from "../../internal/AuthoredVolumes";

/**
 * Verifies the scratch of a lint config evaluator stays on the drive the config
 * path names. TypeScript-Go refuses a program whose loader and config are on
 * different Windows drives (TS6059), and a junction hides the drive a path
 * really leads to.
 *
 * 1. Author two drives with a project on one, a junction to the other drive's
 *    temp, and the project itself through a junction on the other drive.
 * 2. Allocate with each temp, record root and account, and require the one parent
 *    on the drive of the config's spelling, or an error that names that drive.
 * 3. Offer places above and inside the config, its project and the identity store,
 *    and an installation that is a link or holds one. No marker excludes them.
 * 4. Refuse the first place with each code of an unusable directory and require
 *    the next one, then with a broken disk and require its error.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the allocator over two authored drives and reads the parent of each directory it creates, and that nothing else was created.
 * @evidence contracts/testing.md#independent-expectations The authored roots and the drive each stands on fix the only acceptable parent of every row.
 * @evidence contracts/testing.md#distinguishing-cases A junctioned temp on the wrong physical drive, a config whose spelling and physical project differ in drive or case, a share, an identity store and an account temp on the right drive, no owner there, and refused writes separate the config's lexical drive from every physical one.
 * @evidence contracts/testing.md#execution-ownership The drives exist in memory under Windows path rules, so every system decides them in process.
 */
export function test_lint_config_scratch_keeps_the_drive_of_the_config(): void {
  const project = "C:\\work\\project";
  const alias = "D:\\far\\project-alias";
  const share = "\\\\server\\share\\project";
  const rows: {
    name: string;
    owner: string;
    project?: string;
    temp: string;
    record?: string;
    environment?: NodeJS.ProcessEnv;
    refused?: [directory: string, code: string];
    parent: string | RegExp;
  }[] = [
    // The temp is spelled on the config's drive but leads to the other one.
    {
      name: "identity store",
      owner: project,
      temp: "C:\\work\\temp-alias",
      record: "C:\\work",
      parent: "C:\\work\\identities",
    },
    {
      name: "account temp",
      owner: project,
      temp: "C:\\work\\temp-alias",
      environment: { TEMP: "C:\\work\\temp-alias", LOCALAPPDATA: "C:\\work" },
      parent: "C:\\work\\Temp",
    },
    {
      name: "nothing on the config's drive",
      owner: project,
      temp: "C:\\work\\temp-alias",
      record: "D:\\far",
      environment: { LOCALAPPDATA: "D:\\far" },
      parent: /no writable temporary directory on C:\\ for config/,
    },
    // The config is spelled on the other drive than its project stands on.
    {
      name: "temp beside the alias",
      owner: alias,
      temp: "D:\\far\\Temp",
      record: "C:\\work",
      parent: "D:\\far\\Temp",
    },
    {
      name: "identity store beside the alias",
      owner: alias,
      temp: "C:\\work\\Temp",
      record: "D:\\far",
      parent: "D:\\far\\identities",
    },
    {
      name: "account temp beside the alias",
      owner: alias,
      temp: "C:\\work\\Temp",
      environment: { LOCALAPPDATA: "D:\\far" },
      parent: "D:\\far\\Temp",
    },
    {
      name: "nothing beside the alias",
      owner: alias,
      temp: "C:\\work\\Temp",
      record: "C:\\work",
      environment: { LOCALAPPDATA: "C:\\work" },
      parent: /no writable temporary directory on D:\\ for config/,
    },
    // A drive letter names one drive in either case, and a share is a drive.
    {
      name: "lower-case drive",
      owner: "c:\\work\\project",
      temp: "C:\\work\\Temp",
      parent: "C:\\work\\Temp",
    },
    {
      name: "share",
      owner: share,
      temp: "C:\\work\\Temp",
      environment: { TEMP: "\\\\server\\share\\Temp" },
      parent: "\\\\server\\share\\Temp",
    },
    // No marker decides below: only the config, its project and the store do.
    {
      name: "ambient temp above the config",
      owner: project,
      temp: "C:\\work\\temp-alias",
      environment: { TEMP: "C:\\work" },
      parent: /no writable temporary directory on C:\\ for config/,
    },
    {
      name: "ambient temp inside the config directory alone",
      owner: project,
      project: "D:\\far",
      temp: "C:\\work\\temp-alias",
      environment: { TMP: `${project}\\tmp` },
      parent: /no writable temporary directory on C:\\ for config/,
    },
    {
      name: "ambient temp inside the project alone",
      owner: `${project}\\app`,
      project,
      temp: "C:\\work\\temp-alias",
      environment: { TMPDIR: `${project}\\tmp` },
      parent: /no writable temporary directory on C:\\ for config/,
    },
    {
      name: "config inside the identity store",
      owner: "C:\\work\\identities\\held",
      temp: "C:\\work\\temp-alias",
      record: "C:\\work",
      parent: /no writable temporary directory on C:\\ for config/,
    },
    {
      name: "installation linked to another name",
      owner: "C:\\linked\\store",
      temp: "C:\\work\\temp-alias",
      parent: /no writable temporary directory on C:\\ for config/,
    },
    {
      name: "installation linked to another installation",
      owner: "C:\\linked\\shared",
      temp: "C:\\work\\temp-alias",
      parent: "C:\\shared\\node_modules\\.cache\\ttsc\\temp",
    },
    {
      name: "installation whose private directory is linked away",
      owner: "C:\\diverted",
      temp: "C:\\work\\temp-alias",
      parent: /no writable temporary directory on C:\\ for config/,
    },
    {
      name: "installation whose private directory has another spelling",
      owner: "C:\\misnamed",
      temp: "C:\\work\\temp-alias",
      parent: /no writable temporary directory on C:\\ for config/,
    },
    // A place that cannot be written gives way, a broken disk does not.
    ...["EACCES", "EPERM", "ENOENT", "ENOTDIR", "EROFS"].map((code) => ({
      name: code,
      owner: project,
      temp: "C:\\work\\Temp",
      record: "C:\\work",
      refused: ["C:\\work\\Temp", code] as [string, string],
      parent: "C:\\work\\identities",
    })),
    {
      name: "EIO",
      owner: project,
      temp: "C:\\work\\Temp",
      record: "C:\\work",
      refused: ["C:\\work\\Temp", "EIO"],
      parent: /EIO/,
    },
  ];
  for (const row of rows) {
    const volumes = new AuthoredVolumes(path.win32, {
      directories: [
        "C:\\work\\identities",
        "C:\\work\\Temp",
        "D:\\far\\identities",
        "D:\\far\\Temp",
        "\\\\server\\share\\Temp",
        share,
        `${project}\\app`,
        `${project}\\tmp`,
        "C:\\work\\identities\\held",
        "C:\\linked\\store",
        "C:\\linked\\shared",
        "C:\\store",
        "C:\\shared\\node_modules\\.cache\\ttsc\\temp",
        "C:\\diverted\\node_modules\\.cache",
        "C:\\misnamed\\node_modules\\.Cache",
      ],
      // The nearest installation is blocked, so it cannot hide a wrong choice.
      files: [`${project}\\node_modules\\.cache`],
      links: {
        "C:\\work\\temp-alias": "D:\\far\\Temp",
        [alias]: project,
        "C:\\linked\\store\\node_modules": "C:\\store",
        "C:\\linked\\shared\\node_modules": "C:\\shared\\node_modules",
        "C:\\diverted\\node_modules\\.cache\\ttsc": "C:\\store",
      },
    });
    if (row.refused !== undefined) volumes.refuse(...row.refused);
    const before = volumes.list();
    const allocate = () =>
      createConfigLoaderTempDirectory(
        `${row.owner}\\lint.config.ts`,
        row.temp,
        row.record ?? "",
        row.project ?? row.owner,
        row.environment ?? {},
        Object.assign(volumes, { outsideProjectTrees: () => true }),
      );
    if (row.parent instanceof RegExp) {
      assert.throws(allocate, row.parent, row.name);
      assert.deepEqual(volumes.list(), before, row.name);
    } else {
      const scratch = allocate();
      assert.equal(path.win32.dirname(scratch), row.parent, row.name);
      assert.deepEqual(volumes.list(), [...before, scratch], row.name);
    }
  }
}
