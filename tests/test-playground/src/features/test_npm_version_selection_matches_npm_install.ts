import assert from "node:assert/strict";

import { selectVersion } from "../../../../packages/playground/src/npm/internal/npmRegistry";

type Metadata = Parameters<typeof selectVersion>[0];

/**
 * Verifies version selection answers every request as `npm install` does.
 *
 * Declarations and runtime code from another version than the reader's own
 * install give different types and results. npm prefers the version tagged
 * `latest`, avoids deprecated ones, and admits a prerelease only when a range,
 * a tag or an exact version asks for it.
 *
 * 1. Offer one release with two prereleases, and select it by wildcard, tag,
 *    exact version, prerelease range and combinations of them.
 * 2. Offer a `latest` that is behind the highest version, one that is deprecated
 *    beside a withdrawn notice, and a package that has only prereleases.
 * 3. Require disjoint combinations and an unknown tag to throw.
 *
 * @evidence contracts/testing.md#behavioral-verification selectVersion is called on four authored packuments; each row must return its literal version or throw. Failures from every row are collected and rethrown together.
 * @evidence contracts/testing.md#independent-expectations The expected versions are hand-written from semver precedence and from npm's documented preference for the latest tag and against deprecated versions, not computed from selectVersion.
 * @evidence contracts/testing.md#distinguishing-cases The latest tag inside against outside the range, deprecated against withdrawn against the only choice left, and a wildcard alone against one beside a tag, an exact prerelease and a caret range; an implementation that takes the highest version, ignores the notice or rejects prereleases under a wildcard fails a different row.
 * @evidence contracts/testing.md#execution-ownership Unit-layer entry exported from src/features that calls only the pure selectVersion helper on in-memory packuments; no installer, network or host runs.
 */
export function test_npm_version_selection_matches_npm_install(): void {
  /** A packument whose versions map to their deprecation notice, if any. */
  const packument = (
    tags: Record<string, string>,
    versions: Record<string, string | undefined>,
  ): Metadata => ({
    name: "fixture",
    "dist-tags": tags,
    versions: Object.fromEntries(
      Object.entries(versions).map(([version, deprecated]) => [
        version,
        { name: "fixture", version, deprecated },
      ]),
    ),
  });
  const tables: {
    name: string;
    metadata: Metadata;
    rows: { ranges: string[]; expected: string | null }[];
  }[] = [
    {
      name: "prereleases above the release",
      metadata: packument(
        { latest: "1.0.0", next: "2.0.0-beta.1", same: "1.0.0" },
        {
          "1.0.0": undefined,
          "2.0.0-beta.1": undefined,
          "2.0.0-beta.2": undefined,
        },
      ),
      rows: [
        { ranges: ["*"], expected: "1.0.0" },
        { ranges: ["latest"], expected: "1.0.0" },
        { ranges: ["same"], expected: "1.0.0" },
        { ranges: ["next"], expected: "2.0.0-beta.1" },
        { ranges: ["2.0.0-beta.1"], expected: "2.0.0-beta.1" },
        { ranges: [">=2.0.0-beta.1 <2.0.0"], expected: "2.0.0-beta.2" },
        { ranges: ["next", ">=2.0.0-beta.1"], expected: "2.0.0-beta.1" },
        { ranges: ["*", "next"], expected: "2.0.0-beta.1" },
        { ranges: ["*", "2.0.0-beta.2"], expected: "2.0.0-beta.2" },
        { ranges: ["latest", "next"], expected: null },
        { ranges: ["missing"], expected: null },
        { ranges: ["next", "^1"], expected: null },
      ],
    },
    {
      name: "latest behind the highest version",
      metadata: packument(
        { latest: "1.1.0" },
        {
          "1.0.0": undefined,
          "1.1.0": undefined,
          "1.2.0": undefined,
          "2.0.0": undefined,
        },
      ),
      rows: [
        { ranges: ["*"], expected: "1.1.0" },
        { ranges: ["^1"], expected: "1.1.0" },
        { ranges: ["*", "^1.0.0"], expected: "1.1.0" },
        { ranges: ["~1.0.0"], expected: "1.0.0" },
        { ranges: [">=1.2.0"], expected: "2.0.0" },
        { ranges: ["^1.2.0"], expected: "1.2.0" },
      ],
    },
    {
      name: "deprecated versions",
      metadata: packument(
        { latest: "1.1.0" },
        {
          "1.0.0": undefined,
          "1.1.0": "broken build",
          // An empty notice is how npm records a withdrawn deprecation.
          "1.2.0": "",
          "1.3.0": "published by mistake",
        },
      ),
      rows: [
        { ranges: ["*"], expected: "1.2.0" },
        { ranges: ["<1.2.0"], expected: "1.0.0" },
        { ranges: [">=1.3.0"], expected: "1.3.0" },
        { ranges: ["latest"], expected: "1.1.0" },
      ],
    },
    {
      name: "prereleases only",
      metadata: packument(
        { latest: "1.0.0-beta.2", next: "1.0.0-beta.3" },
        {
          "1.0.0-beta.1": undefined,
          "1.0.0-beta.2": undefined,
          "1.0.0-beta.3": undefined,
        },
      ),
      rows: [
        { ranges: ["*"], expected: "1.0.0-beta.2" },
        { ranges: [""], expected: "1.0.0-beta.2" },
        { ranges: ["*", "next"], expected: "1.0.0-beta.3" },
        { ranges: ["*", "1.0.0-beta.1"], expected: "1.0.0-beta.1" },
        { ranges: ["^1"], expected: null },
      ],
    },
  ];
  const failures: unknown[] = [];
  for (const { name, metadata, rows } of tables)
    for (const { ranges, expected } of rows)
      try {
        const label = `${name}: ${JSON.stringify(ranges)}`;
        if (expected === null)
          assert.throws(() => selectVersion(metadata, ranges), Error, label);
        else assert.equal(selectVersion(metadata, ranges), expected, label);
      } catch (error) {
        failures.push(error);
      }
  if (failures.length)
    throw new AggregateError(failures, "Registry constraint matrix failed");
}
