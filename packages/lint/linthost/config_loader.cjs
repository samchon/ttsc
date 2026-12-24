"use strict";

// Plain Node reads this program from stdin to evaluate a JavaScript lint config.
// Its arguments are the config, the result file and the resolution root. The
// native host replaces the quoted placeholder with config_evaluation.cjs.

// Removing Node's stdin sentinel first leaves the user's config the
// process.argv of a script.
process.argv.splice(1, 1);
const evaluation = { exports: {} };
((module, require) => {
  "%CONFIG_EVALUATION%";
})(evaluation, require);

evaluation.exports.runLintConfigLoader(
  require("node:url").pathToFileURL(process.argv[1]).href,
  process.argv[3],
  null,
  process.argv[2],
);
