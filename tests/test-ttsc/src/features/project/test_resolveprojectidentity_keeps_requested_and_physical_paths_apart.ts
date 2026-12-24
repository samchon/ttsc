import type { ITtscProjectLocatorOptions } from "../../../../../packages/ttsc/src/structures/internal/ITtscProjectLocatorOptions";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import {
  assert,
  fs,
  path,
  resolveProjectConfig,
  resolveProjectIdentity,
} from "../../internal/project-unit";

/** One request and where it leads, relative to the project. */
interface IRow {
  title: string;
  request: ITtscProjectLocatorOptions & { cwd: string };
  config: string;
  explicit?: string;
}

/**
 * Verifies a project's identity keeps the paths the caller asked for beside the
 * physical ones the compiler uses.
 *
 * A project can be reached through a symlink or a junction, and a generated
 * config can stand outside the root it serves. A discovery that resolves the
 * link first selects another config, and one that hands the link to the
 * compiler names files its Program does not hold.
 *
 * 1. Reach one physical project through a directory link.
 * 2. Select its directory, a directory with a jsconfig alone, and a config with an
 *    explicit root elsewhere, and find configs from two sources.
 * 3. Require every channel, and the physical path from resolveProjectConfig.
 * 4. Require a directory without a config to be named.
 *
 * @evidence contracts/testing.md#behavioral-verification The production resolvers run on real files and a real directory link, and each returned path is compared.
 * @evidence contracts/testing.md#independent-expectations Requested paths are joined from the request and physical ones from the native realpath of the fixture's own root.
 * @evidence contracts/testing.md#distinguishing-cases A selected directory, an ancestor's config and a nearer one are reached through the link. The explicit root differs from the config's directory, and a jsconfig stands only where no tsconfig does.
 * @evidence contracts/testing.md#execution-ownership The resolvers run in process over private temporary files. No compiler starts.
 */
export const test_resolveprojectidentity_keeps_requested_and_physical_paths_apart =
  (): void => {
    const physical = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-identity-physical-"),
    );
    const parent = TestProject.tmpdir("ttsc-identity-requested-");
    const linked = path.join(parent, "linked");
    for (const [file, text] of [
      ["tsconfig.json", "{}\n"],
      ["jsconfig.json", "{}\n"],
      ["scripts/jsconfig.json", "{}\n"],
      ["src/main.ts", "export {};\n"],
      ["src/nested/tsconfig.json", "{}\n"],
      ["src/nested/main.ts", "export {};\n"],
      ["workspace/index.ts", "export {};\n"],
    ] as const) {
      fs.mkdirSync(path.dirname(path.join(physical, file)), {
        recursive: true,
      });
      fs.writeFileSync(path.join(physical, file), text);
    }
    fs.symlinkSync(
      physical,
      linked,
      process.platform === "win32" ? "junction" : "dir",
    );

    const rows: IRow[] = [
      {
        title: "a directory",
        request: { cwd: parent, tsconfig: "linked" },
        config: "tsconfig.json",
      },
      {
        title: "a directory with a jsconfig alone",
        request: { cwd: linked, tsconfig: "scripts" },
        config: "scripts/jsconfig.json",
      },
      {
        title: "a source",
        request: { cwd: linked, file: "src/main.ts" },
        config: "tsconfig.json",
      },
      {
        title: "a source below a nearer config",
        request: { cwd: parent, file: "linked/src/nested/main.ts" },
        config: "src/nested/tsconfig.json",
      },
      {
        title: "a config with a root elsewhere",
        request: {
          cwd: linked,
          projectRoot: "workspace",
          tsconfig: "src/nested/tsconfig.json",
        },
        config: "src/nested/tsconfig.json",
        explicit: "workspace",
      },
    ];
    const ledger = new TestFailureLedger();
    for (const { title, request, config, explicit } of rows)
      ledger.row(title, () => {
        const identity = resolveProjectIdentity(request);
        assert.deepEqual(
          {
            cwd: identity.invocationCwd,
            explicit: identity.explicitProjectRoot,
            logicalConfig: identity.logicalConfigPath,
            logicalRoot: identity.logicalProjectRoot,
            physicalConfig: identity.physicalConfigPath,
            physicalRoot: identity.physicalProjectRoot,
          },
          {
            cwd: request.cwd,
            explicit:
              explicit === undefined ? undefined : path.join(linked, explicit),
            logicalConfig: path.join(linked, config),
            logicalRoot: path.dirname(path.join(linked, config)),
            physicalConfig: path.join(physical, config),
            physicalRoot: path.join(physical, explicit ?? path.dirname(config)),
          },
        );
      });
    ledger.throwIfFailed("project identities");
    assert.equal(
      resolveProjectConfig({ tsconfig: path.join(linked, "tsconfig.json") }),
      path.join(physical, "tsconfig.json"),
    );
    assert.throws(
      () => resolveProjectIdentity({ cwd: linked, tsconfig: "workspace" }),
      {
        message: `ttsc: directory has no tsconfig.json / jsconfig.json: ${path.join(linked, "workspace")}`,
      },
    );
  };
