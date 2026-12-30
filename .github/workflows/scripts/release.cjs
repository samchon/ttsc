const fs = require("node:fs");
const path = require("node:path");

const {
  assertWorkspaceVersions,
  classifyReleaseTag,
} = require("../../../config/release-version.cjs");

const root = path.resolve(__dirname, "../../..");
const tag = process.env.GITHUB_REF_NAME;
const { channel, version } = classifyReleaseTag(tag, process.env.GITHUB_REF);
const manifests = assertWorkspaceVersions(root, version);
fs.appendFileSync(process.env.GITHUB_OUTPUT, `value=${channel}\n`);
console.log(
  `Publishing ${manifests.length} workspace versions as ${channel}: ${tag}`,
);
