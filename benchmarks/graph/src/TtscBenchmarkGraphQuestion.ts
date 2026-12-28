import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkConstant } from "./TtscBenchmarkConstant.ts";
import { TtscBenchmarkObject } from "./TtscBenchmarkObject.ts";
import type { ITtscBenchmarkGraphPrompt } from "./structures/ITtscBenchmarkGraphPrompt.ts";

/**
 * Reads the questions of the graph benchmark.
 *
 * The manifest is JSON that a person can edit. A wrong field could measure
 * another program or another question, so every entry is checked.
 */
export namespace TtscBenchmarkGraphQuestion {
  /** Options that choose one question of the manifest. */
  export interface IOptions {
    /** Id of the prompt, which wins over the family. */
    "prompt-id"?: string;

    /** Family of the prompt; the first one of the repository is taken. */
    "prompt-family"?: string;

    /** Repository of the prompt; it narrows a family, and an id must fit it. */
    repo?: string;
  }

  /**
   * Lists the prompts of the manifest.
   *
   * @param directory Directory that holds the manifest and the questions.
   */
  export function list(
    directory: string = TtscBenchmarkConstant.QUESTIONS_ROOT,
  ): ITtscBenchmarkGraphPrompt[] {
    const file: string = path.join(directory, "manifest.json");
    const manifest: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (
      !TtscBenchmarkObject.isRecord(manifest) ||
      manifest.schemaVersion !== 1 ||
      !Array.isArray(manifest.prompts) ||
      !manifest.prompts.every(isPrompt)
    )
      throw new Error(`invalid graph benchmark prompt manifest: ${file}`);
    return manifest.prompts;
  }

  /**
   * Chooses a prompt and reads its question.
   *
   * @param directory Directory that holds the manifest and the questions.
   * @returns The question, or undefined if the options name no prompt.
   */
  export function select(
    options: Readonly<IOptions>,
    directory: string = TtscBenchmarkConstant.QUESTIONS_ROOT,
  ): ITtscBenchmarkGraphPrompt.IResolved | undefined {
    const { "prompt-id": id, "prompt-family": family, repo } = options;
    if (!id && !family) return undefined;
    const prompts: ITtscBenchmarkGraphPrompt[] = list(directory);
    const entry: ITtscBenchmarkGraphPrompt | undefined = prompts.find(
      (prompt) =>
        id
          ? prompt.id === id
          : prompt.family === family && (!repo || prompt.repo === repo),
    );
    if (entry === undefined)
      throw new Error(
        id
          ? `unknown --prompt-id ${id}; manifest has ${prompts.map((prompt) => prompt.id).join(", ")}`
          : `no manifest prompt for --prompt-family ${family}${repo ? ` repo ${repo}` : ""}`,
      );
    if (repo && entry.repo !== repo)
      throw new Error(
        `--prompt-id ${id} asks about ${entry.repo}, and --repo names ${repo}`,
      );
    return { entry, ...read(entry, directory) };
  }

  /**
   * Reads the question of a prompt.
   *
   * The file must lie in the directory, also behind a link, and hold the bytes
   * that the manifest names. Otherwise the report would name a question that
   * nobody asked.
   */
  function read(
    prompt: ITtscBenchmarkGraphPrompt,
    directory: string,
  ): Pick<ITtscBenchmarkGraphPrompt.IResolved, "questionSha256" | "text"> {
    const file: string = path.resolve(directory, prompt.file);
    const inside: boolean =
      contains(path.resolve(directory), file) &&
      contains(fs.realpathSync(directory), fs.realpathSync(file));
    if (!inside)
      throw new Error(
        `graph benchmark question escapes its root: ${prompt.file}`,
      );
    const bytes: Buffer = fs.readFileSync(file);
    const questionSha256: string = crypto
      .createHash("sha256")
      .update(bytes)
      .digest("hex");
    if (questionSha256 !== prompt.questionSha256)
      throw new Error(
        `graph benchmark question hash mismatch for ${prompt.file}: expected ${prompt.questionSha256}, received ${questionSha256}`,
      );
    return { questionSha256, text: bytes.toString("utf8").trim() };
  }

  function contains(root: string, file: string): boolean {
    const relative: string = path.relative(root, file);
    return (
      relative !== "" &&
      relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative)
    );
  }

  function isPrompt(input: unknown): input is ITtscBenchmarkGraphPrompt {
    return (
      TtscBenchmarkObject.isRecord(input) &&
      ["file", "id", "repo", "tsconfig"].every(
        (key) => typeof input[key] === "string",
      ) &&
      (input.family === "common" || input.family === "dedicated") &&
      (input.fixtureBranch === undefined || input.fixtureBranch === "graph") &&
      typeof input.questionSha256 === "string" &&
      /^[0-9a-f]{64}$/.test(input.questionSha256)
    );
  }
}
