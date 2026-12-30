// @ts-nocheck -- the loader must not require user-installed Node typings, and
// the evaluation text below is JavaScript.
import { createRequire } from "node:module";

// ttsx runs this file to evaluate a typed lint config. Its owner replaces each
// quoted placeholder: three inputs and the config chain with JSON literals, and
// the statement in the function with the text of config_evaluation.cjs.
const configUrl = "%CONFIG_IMPORT%";
const evaluation = { exports: {} };
((module, require) => {
  "%CONFIG_EVALUATION%";
})(evaluation, createRequire(configUrl));

// The export is for a caller that runs this file in its own process. The last
// argument tells that ttsx compiles what the config loads.
export default evaluation.exports.runLintConfigLoader(
  configUrl,
  "%CONFIG_ROOT%",
  ["%CONFIG_CHAIN%"],
  "%CONFIG_OUTPUT%",
  true,
);
