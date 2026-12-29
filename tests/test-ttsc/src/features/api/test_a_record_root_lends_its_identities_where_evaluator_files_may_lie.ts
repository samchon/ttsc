import { captureProcessOutput } from "../../../../../packages/ttsc/src/compiler/internal/captureProcessOutput";
import { selectedRecordIdentityTempParent } from "../../../../../packages/ttsc/src/plugin/internal/source/selectedRecordIdentityTempParent";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { assert, fs, path } from "../../internal/script-unit";

/**
 * Verifies the evaluator of a plugin writes into the record root only outside
 * the project or in its managed cache, and never in a directory that only looks
 * like the record root.
 *
 * 1. Select the folder of the records outside a project and in its managed cache,
 *    and refuse it anywhere else inside the project.
 * 2. On Linux, name a record root whose path is no UTF-8 text beside the directory
 *    its lossy decoding would name. Only the second one is selected by its own
 *    name, and a capture for the first leaves both empty.
 *
 * @evidence contracts/testing.md#behavioral-verification The production selector answers for real directories, and the capture of a descriptor load that uses it opens its real files.
 * @evidence contracts/testing.md#independent-expectations The authored place of each record root decides the answer. The folder of the decoded name stays empty, so nobody wrote there.
 * @evidence contracts/testing.md#distinguishing-cases The same project holds a refused root and a managed one. The raw root and its lookalike differ in one byte sequence that decodes to the same text.
 * @evidence contracts/testing.md#execution-ownership A unit over one private folder that starts no process. It disposes the capture and removes the raw names itself.
 */
export function test_a_record_root_lends_its_identities_where_evaluator_files_may_lie(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-records-"));
  const project = path.join(root, "project");
  fs.mkdirSync(project);
  const ledger = new TestFailureLedger();
  for (const [name, records, selected] of [
    ["outside", path.join(root, "records"), true],
    ["inside", path.join(project, "records"), false],
    ["managed", path.join(project, "node_modules", ".cache", "ttsc"), true],
  ] as const)
    ledger.row(name, () => {
      const identities = path.join(records, "identities");
      fs.mkdirSync(identities, { recursive: true });
      assert.equal(
        selectedRecordIdentityTempParent(records, [project]),
        selected ? identities : undefined,
      );
    });
  if (process.platform === "linux")
    ledger.row("a root without a UTF-8 name", () =>
      refusesRawRoot(root, project),
    );
  ledger.throwIfFailed("evaluator files were sent to a wrong place");
}

function refusesRawRoot(root: string, project: string): void {
  const raw = Buffer.concat([
    Buffer.from(`${root}/native-`),
    Buffer.from([0xff]),
  ]);
  const rawIdentities = Buffer.concat([raw, Buffer.from("/identities")]);
  const lookalike = path.join(root, "native-\ufffd");
  const lookalikeIdentities = path.join(lookalike, "identities");
  const alias = path.join(root, "raw-alias");
  fs.mkdirSync(raw);
  try {
    fs.mkdirSync(rawIdentities);
    fs.mkdirSync(lookalikeIdentities, { recursive: true });
    fs.symlinkSync(raw, alias);
    assert.equal(selectedRecordIdentityTempParent(alias, [project]), undefined);
    assert.equal(
      selectedRecordIdentityTempParent(lookalike, [alias, project]),
      lookalikeIdentities,
    );
    const capture = captureProcessOutput(
      { TTSC_PLUGIN_DESCRIPTOR_LOAD: "1", TTSC_PLUGIN_RECORD_ROOT: alias },
      undefined,
      project,
    );
    try {
      assert.notEqual(
        path.dirname(path.dirname(capture.stdoutPath)),
        lookalikeIdentities,
      );
      assert.deepEqual(fs.readdirSync(lookalikeIdentities), []);
      assert.deepEqual(fs.readdirSync(rawIdentities), []);
    } finally {
      capture.dispose();
    }
  } finally {
    if (fs.existsSync(rawIdentities)) fs.rmdirSync(rawIdentities);
    fs.rmdirSync(raw);
  }
}
