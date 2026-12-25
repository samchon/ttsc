// Bundle the standalone 3D viewer (three + three-forcegraph + the viewer code)
// into a single self-contained IIFE so `ttsc-graph view` can serve it with no
// runtime npm dependency. three / three-forcegraph are devDependencies: only
// this built artifact ships in the package.
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "lib", "viewer");
fs.mkdirSync(outDir, { recursive: true });

const { metafile } = await build({
  absWorkingDir: root,
  entryPoints: [path.join(root, "src", "viewer", "main.ts")],
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2020",
  // The notices file beside the bundle carries the licenses in full.
  legalComments: "none",
  metafile: true,
  outfile: path.join(outDir, "viewer.js"),
});
fs.copyFileSync(
  path.join(root, "src", "viewer", "index.html"),
  path.join(outDir, "index.html"),
);

// The licenses of the bundled packages require their text beside every copy.
const directories = new Set(
  Object.keys(metafile.inputs).flatMap(
    (input) =>
      /^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/.exec(input) ?? [],
  ),
);
const notices = [...directories].map((directory) => {
  const folder = path.resolve(root, directory);
  const manifest = JSON.parse(
    fs.readFileSync(path.join(folder, "package.json"), "utf8"),
  );
  const license = fs
    .readdirSync(folder)
    .find((name) => /^licen[cs]e(?:\.|$)/i.test(name));
  if (license === undefined)
    throw new Error(`${manifest.name} is bundled but has no license file`);
  const text = fs.readFileSync(path.join(folder, license), "utf8").trim();
  return `${manifest.name} ${manifest.version}\n\n${text}\n`;
});
fs.writeFileSync(
  path.join(outDir, "THIRD_PARTY_NOTICES.txt"),
  `viewer.js contains code of these packages.\n\n${notices.sort().join(`\n${"-".repeat(72)}\n\n`)}`,
);

const bytes = fs.statSync(path.join(outDir, "viewer.js")).size;
console.log(
  `bundled viewer: ${(bytes / 1024).toFixed(0)} KB, ${notices.length} packages`,
);
