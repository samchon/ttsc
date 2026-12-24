declare const require: (name: string) => {
  readFileSync(file: string, encoding: string): string;
};

const message: string = require("node:fs").readFileSync("linked.txt", "utf8");
console.log(message);
