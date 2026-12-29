// @ttsc-corpus-clean: unicorn/prefer-json-parse-buffer
import * as fs from "node:fs"; const data = JSON.parse(fs.readFileSync("package.json", "latin1")); void data;
