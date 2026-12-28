const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  drawCharts,
  publishCharts,
} = require("../build/graph-benchmark-svg.cjs");

test("Graph charts show what the data holds and nothing more", async (t) => {
  await t.test("a cell without a baseline claims no saving", () => {
    const charts = drawCharts(report(["zod"], { baseline: [] }));
    const grouped = charts.get("graph-common-codex-m1.svg");
    assert.match(grouped, />2k tokens</);
    assert.match(grouped, />no data</);
    assert.doesNotMatch(grouped, /% (?:saved|over)|NaN|Infinity/);
  });

  await t.test("a cell with a baseline is compared with it", () => {
    const charts = drawCharts(report(["zod"], { baseline: [8_000] }));
    assert.match(charts.get("graph-common-codex-m1.svg"), />75% saved</);
  });

  await t.test("a chart that left the data leaves both folders", () => {
    const directories = folders();
    try {
      const both = drawCharts(report(["zod", "vue"]));
      publishCharts(both, directories, rasterize);
      fs.writeFileSync(path.join(directories.png, "evidence-a.png"), "kept");
      publishCharts(drawCharts(report(["zod"])), directories, rasterize);
      assert.deepEqual(fs.readdirSync(directories.svg).sort(), [
        "graph-common-codex-m1.svg",
        "graph-zod-common-codex-m1.svg",
      ]);
      assert.deepEqual(fs.readdirSync(directories.png).sort(), [
        "evidence-a.png",
        "graph-common-codex-m1.png",
        "graph-zod-common-codex-m1.png",
      ]);
    } finally {
      fs.rmSync(directories.root, { recursive: true, force: true });
    }
  });

  await t.test("a PNG follows its SVG through a run that draws none", () => {
    const directories = folders();
    try {
      const before = drawCharts(report(["zod"]));
      const after = drawCharts(report(["zod"], { baseline: [16_000] }));
      assert.equal(publishCharts(before, directories, rasterize), 2);
      assert.equal(publishCharts(before, directories, rasterize), 0);
      assert.equal(publishCharts(after, directories), 0);
      assert.equal(publishCharts(after, directories, rasterize), 2);
      for (const [name, svg] of after)
        assert.equal(
          fs.readFileSync(
            path.join(directories.png, name.replace(".svg", ".png")),
            "utf8",
          ),
          `${svg}\n`,
        );
    } finally {
      fs.rmSync(directories.root, { recursive: true, force: true });
    }
  });
});

function folders() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-graph-charts-"));
  return { root, svg: path.join(root, "svg"), png: path.join(root, "png") };
}

/** Copies the SVG, so a PNG tells which one it was drawn from. */
function rasterize(file, { outDir }) {
  fs.copyFileSync(
    file,
    path.join(outDir, `${path.basename(file, ".svg")}.png`),
  );
}

function report(repos, { baseline = [8_000] } = {}) {
  const cell = (repo, tool, kind, tokens) => ({
    harness: "codex",
    model: "m",
    modelVersion: "m1",
    promptFamily: "common",
    repo,
    tool,
    samples: { [kind]: tokens.map((value) => ({ tokens: value })) },
  });
  return {
    agent: {
      cells: repos.flatMap((repo) => [
        cell(repo, "baseline", "baseline", baseline),
        cell(repo, "ttsc-graph", "graph", [2_000]),
      ]),
    },
  };
}
