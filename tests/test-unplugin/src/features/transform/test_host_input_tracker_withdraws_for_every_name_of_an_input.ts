import assert from "node:assert/strict";

import { createHostInputMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createHostInputMutationTracker";
import {
  type IAliasingVolumeProps,
  createAliasingVolume,
} from "../../internal/createAliasingVolume";

/** One input, one event and what the tracker must make of it. */
interface IRow {
  /** Files that exist when the tracker opens. */
  before?: string[];

  /** Files that are written afterwards. */
  after?: string[];
  event: string;
  expected: "kept" | "mutation" | "withdrawn";
  input: string;
  refuse?: string;
  title: string;
  volume: IAliasingVolumeProps;
}

/** Names that differ only in case, with the folded name of a missing input. */
const CASE = ["Config.json", "CONFIG.json", "config.json"];

/** A long name and the short name that a volume generates for it. */
const SHORT = ["LongConfig.json", "LONGCO~1.JSO", "longco~1.jso"];

const ROWS: IRow[] = [
  // An input that was missing keeps the spelling it was asked by.
  ...(["asked", "stored"] as const).flatMap((realpath): IRow[] => [
    {
      title: `a missing input is created in another case, realpath=${realpath}`,
      volume: { aliases: [CASE], caseSensitive: false, realpath },
      input: "Config.json",
      after: ["CONFIG.json"],
      event: "CONFIG.json",
      expected: "withdrawn",
    },
    {
      title: `a missing Kelvin sign is created as K, realpath=${realpath}`,
      volume: { aliases: [["\u212a.json", "K.json"]], realpath },
      input: "\u212a.json",
      after: ["K.json"],
      event: "K.json",
      expected: "withdrawn",
    },
    {
      title: `a missing short name is created as the long one, realpath=${realpath}`,
      volume: { aliases: [SHORT], caseSensitive: false, realpath },
      input: "LONGCO~1.JSO",
      after: ["LongConfig.json"],
      event: "LongConfig.json",
      expected: "withdrawn",
    },
  ]),

  // A volume that returns the asked name hides that the names are one.
  ...(
    [
      ["Config.json", "CONFIG.json", CASE],
      ["\u212a.json", "K.json", ["\u212a.json", "K.json"]],
      ["cla\u017fs.json", "class.json", ["cla\u017fs.json", "class.json"]],
      [
        "stra\u00dfe.json",
        "strasse.json",
        ["stra\u00dfe.json", "strasse.json"],
      ],
      ["LongConfig.json", "LONGCO~1.JSO", SHORT],
      ["설정.json", "5C2B~1.JSO", ["설정.json", "5C2B~1.JSO"]],
      ["Settings/a.json", "SETTINGS/a.json", ["Settings", "SETTINGS"]],
    ] as const
  ).flatMap(([input, event, names]): IRow[] => [
    {
      title: `${event} may be ${input}`,
      volume: { aliases: [names], caseSensitive: false, realpath: "asked" },
      input,
      before: [input],
      event,
      expected: "withdrawn",
    },
    {
      title: `${event} is ${input}`,
      volume: { aliases: [names], caseSensitive: false, realpath: "stored" },
      input,
      before: [input],
      event,
      expected: "mutation",
    },
  ]),

  // Two objects are no aliases, however similar their names are.
  ...(
    [
      ["Config.json", "CONFIG.json"],
      ["\u212a.json", "K.json"],
      ["LongConfig.json", "LONGCO~1.JSO"],
      ["Settings/a.json", "SETTINGS/a.json"],
      ["설정/a.json", "asset.txt"],
    ] as const
  ).map(
    ([input, event]): IRow => ({
      title: `${event} is no ${input}`,
      volume: { realpath: "stored" },
      input,
      before: [input, event],
      event,
      expected: "kept",
    }),
  ),

  // A volume that cannot tell them apart leaves the question open.
  {
    title: "no file ids",
    volume: { ids: false, realpath: "asked" },
    input: "Config.json",
    before: ["Config.json", "CONFIG.json"],
    event: "CONFIG.json",
    expected: "withdrawn",
  },
  {
    title: "no file ids, but a name that is like no input",
    volume: { ids: false, realpath: "asked" },
    input: "Config.json",
    before: ["Config.json", "asset.txt"],
    event: "asset.txt",
    expected: "kept",
  },
  {
    title: "an input that cannot be read",
    volume: { realpath: "asked" },
    input: "Config.json",
    before: ["Config.json", "CONFIG.json"],
    refuse: "Config.json",
    event: "CONFIG.json",
    expected: "withdrawn",
  },
];

/**
 * Verifies that a change told under any name of an input is never dropped, and
 * that a different object with a similar name keeps the authority.
 *
 * A tracker compares the identity key of an event with the keys of its inputs.
 * Two names of one file can have different keys: a missing input keeps the
 * spelling it was asked by, and a file system can return the asked spelling as
 * the real path. The file existed, so its event passed for an unrelated one,
 * and the next delivery served the old result.
 *
 * 1. Open a tracker for one input on a volume whose aliases are listed.
 * 2. Create, refuse or keep files, and tell one name to the watch.
 * 3. Assert that the event is a mutation, withdraws the authority or leaves it.
 *
 * @evidence contracts/testing.md#behavioral-verification The real tracker classifies each event that arrives through its watch operation.
 * @evidence contracts/testing.md#independent-expectations The listed names say which spellings are one file. No case table or normalization of the product takes part in the expectation.
 * @evidence contracts/testing.md#distinguishing-cases Case, Unicode folding, full folding, short names and an aliased folder each stand for a missing and a present input, for both real path styles, and beside a distinct object with the same two names.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a volume in memory, since no single system offers every kind of alias. No native watcher starts.
 */
export async function test_host_input_tracker_withdraws_for_every_name_of_an_input(): Promise<void> {
  const failures: Error[] = [];
  for (const row of ROWS)
    try {
      await assertRow(row);
    } catch (cause) {
      failures.push(new Error(row.title, { cause }));
    }
  if (failures.length !== 0)
    throw new AggregateError(
      failures,
      `an input changed under another name: ${failures.map((failure) => failure.message).join("; ")}`,
    );
}

/** Each row owns a volume and a tracker. */
async function assertRow(row: IRow): Promise<void> {
  const volume = createAliasingVolume(row.volume);
  const input = `/project/${row.input}`;
  volume.write("/project/tsconfig.json");
  for (const file of row.before ?? []) volume.write(`/project/${file}`);
  const tracker = await createHostInputMutationTracker(
    [input],
    volume.filesystem,
    new Set([input]),
    "all",
    "/project",
  );
  try {
    assert.equal(tracker.failed, false);
    assert.equal(tracker.unverified, undefined);
    for (const file of row.after ?? []) volume.write(`/project/${file}`);
    if (row.refuse !== undefined) volume.refuse(`/project/${row.refuse}`);
    volume.hear("rename", row.event);
    assert.deepEqual(
      {
        changes: [...tracker.changes],
        membershipChanged: tracker.membershipChanged,
        unverified: tracker.unverified,
      },
      {
        changes: row.expected === "mutation" ? [`/project/${row.event}`] : [],
        membershipChanged: row.expected === "mutation",
        unverified: row.expected === "withdrawn" ? true : undefined,
      },
    );
  } finally {
    tracker.close();
  }
}
