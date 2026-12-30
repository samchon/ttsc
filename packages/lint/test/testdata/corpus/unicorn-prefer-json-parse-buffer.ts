import * as fs from "node:fs";
// expect: unicorn/prefer-json-parse-buffer error
const data = JSON.parse(fs.readFileSync("package.json", "utf8"));
void data;
