// Temporary experiment. Whether an edit of the automovie watch takes longer than
// in 0.41.2 once the collections of the host are taken out (#2903). Reads the
// lines that the mode `collided` of automovie.ts wrote.
import fs from "node:fs";

const LINE =
  /^(\d+) (release|candidate) (\d+) (\w+): started (\d+), answered (\d+), reported (\d+), collections (\d+), collecting (\d+), assisting (\d+), working (\d+), allocated (\d+)/;

const edits = fs
  .readFileSync(process.argv[2], "utf8")
  .split("\n")
  .flatMap((line) => {
    const match = LINE.exec(line);
    if (match === null) return [];
    const [started, answered, reported, collections, collecting] = match
      .slice(5, 10)
      .map(Number);
    return [
      {
        turn: Number(match[1]),
        variant: match[2],
        round: Number(match[3]),
        kind: match[4],
        collections,
        values: {
          "whole edit": reported,
          "until the build starts": started,
          "until the host answers": answered - started,
          "until the report": reported - answered,
          "processor time of the collections": collecting,
        },
      },
    ];
  })
  // The benchmark counts the first edit by itself.
  .filter((edit) => edit.round !== 0 || edit.kind !== "entry");
if (edits.length === 0) throw new Error("the log has no edit");

const mean = (values) =>
  values.reduce((total, value) => total + value, 0) / values.length;
const error = (values) => {
  const middle = mean(values);
  return Math.sqrt(
    values.reduce((total, value) => total + (value - middle) ** 2, 0) /
      (values.length - 1) /
      values.length,
  );
};
const turns = [...new Set(edits.map((edit) => edit.turn))];
const KINDS = ["entry", "type", "error", "repaired"];
const say = (text) => process.stdout.write(`${text}\n`);

/** The difference of the two sessions of each turn. */
function paired(measure, keep) {
  const sessions = (variant) =>
    turns.map((turn) =>
      mean(
        edits
          .filter(
            (edit) =>
              edit.turn === turn && edit.variant === variant && keep(edit),
          )
          .map((edit) => edit.values[measure]),
      ),
    );
  const before = sessions("release");
  const after = sessions("candidate");
  const differences = after.map((value, index) => value - before[index]);
  return `${mean(before).toFixed(1)} | ${mean(after).toFixed(1)} | ${mean(differences).toFixed(1)} (${error(differences).toFixed(1)})`;
}

const system = `${process.platform}, ${turns.length} sessions each`;
say(`### Each edit, mean of the sessions, ${system}\n`);
say("| Edits | Part | 0.41.2, ms | now, ms | difference (SE) |");
say("| --- | --- | --- | --- | --- |");
for (const measure of Object.keys(edits[0].values))
  for (const kind of ["all", ...KINDS])
    say(
      `| ${kind} | ${measure} | ${paired(measure, (edit) => kind === "all" || edit.kind === kind)} |`,
    );

say(`\n### Whole edits by the collections that fell on them, ${system}\n`);
say(
  "| Edits | with one, 0.41.2 | with one, now | without, difference (SE) | with, difference (SE) | at equal shares (SE) |",
);
say("| --- | --- | --- | --- | --- | --- |");
for (const kind of ["all", ...KINDS]) {
  const of = (variant, collected) =>
    edits
      .filter(
        (edit) =>
          edit.variant === variant &&
          (kind === "all" || edit.kind === kind) &&
          edit.collections > 0 === collected,
      )
      .map((edit) => edit.values["whole edit"]);
  const groups = [false, true].map((collected) => {
    const before = of("release", collected);
    const after = of("candidate", collected);
    return {
      after,
      before,
      difference: mean(after) - mean(before),
      error: Math.hypot(error(after), error(before)),
    };
  });
  const [without, with_] = groups;
  const share = (name) =>
    `${with_[name].length} of ${with_[name].length + without[name].length}`;
  say(
    `| ${kind} | ${share("before")} | ${share("after")} | ${groups
      .map(
        (group) => `${group.difference.toFixed(1)} (${group.error.toFixed(1)})`,
      )
      .join(
        " | ",
      )} | ${((without.difference + with_.difference) / 2).toFixed(1)} (${(Math.hypot(without.error, with_.error) / 2).toFixed(1)}) |`,
  );
}
