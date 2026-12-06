import { TestProject } from "@ttsc/testing";
import fs from "node:fs";
import path from "node:path";

/** Prepare one editable lint producer for the real watch and LSP fixtures. */
export function prepareNativeWatchProject(
  root: string,
  consumer = path.join(root, "tools/native-watch"),
): string {
  const producer = path.join(root, "tools/mutable-lint-producer");
  const owningLint = path.join(TestProject.WORKSPACE_ROOT, "packages/lint");
  fs.mkdirSync(producer, { recursive: true });
  for (const entry of [
    "package.json",
    "go.mod",
    "go.sum",
    "internal",
    "lib",
    "linthost",
    "plugin",
    "rule",
    "src",
  ]) {
    const from = path.join(owningLint, entry);
    if (fs.existsSync(from))
      fs.cpSync(from, path.join(producer, entry), { recursive: true });
  }
  const copiedModules = path.join(producer, "node_modules");
  const owningModules = path.join(owningLint, "node_modules");
  const linkType = process.platform === "win32" ? "junction" : "dir";
  fs.mkdirSync(copiedModules, { recursive: true });
  for (const name of fs.readdirSync(owningModules)) {
    if (!fs.statSync(path.join(owningModules, name)).isDirectory()) continue;
    if (name.startsWith("@")) {
      fs.mkdirSync(path.join(copiedModules, name));
      for (const dependency of fs.readdirSync(path.join(owningModules, name)))
        fs.symlinkSync(
          path.join(owningModules, name, dependency),
          path.join(copiedModules, name, dependency),
          linkType,
        );
    } else
      fs.symlinkSync(
        path.join(owningModules, name),
        path.join(copiedModules, name),
        linkType,
      );
  }
  const modules = path.join(consumer, "node_modules/@ttsc");
  fs.mkdirSync(modules, { recursive: true });
  fs.symlinkSync(producer, path.join(modules, "lint"), linkType);
  return producer;
}
