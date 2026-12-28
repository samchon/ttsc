import fs from "node:fs";
import path from "node:path";

/** The files at any depth of `directory` whose bytes contain `text`. */
export function filesHolding(directory: string, text: string): string[] {
  return (fs.readdirSync(directory, { recursive: true }) as string[])
    .filter((name) => {
      const file = path.join(directory, name);
      return fs.statSync(file).isFile() && fs.readFileSync(file).includes(text);
    })
    .sort();
}
