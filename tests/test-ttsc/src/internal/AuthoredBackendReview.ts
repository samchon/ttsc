import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { EvidenceBenchmarkReviewLedger } from "../../../../benchmarks/evidence/src/EvidenceBenchmarkReviewLedger.ts";
import type { EvidenceBenchmarkReviewProcess } from "../../../../benchmarks/evidence/src/EvidenceBenchmarkReviewProcess.ts";
import type { ITtscEvidenceBenchmarkGoalRecord } from "../../../../benchmarks/evidence/src/structures/ITtscEvidenceBenchmarkGoalRecord.ts";
import type { ITtscEvidenceBenchmarkReviewLedger } from "../../../../benchmarks/evidence/src/structures/ITtscEvidenceBenchmarkReviewLedger.ts";
import type { ITtscEvidenceBenchmarkRunState } from "../../../../benchmarks/evidence/src/structures/ITtscEvidenceBenchmarkRunState.ts";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * One backend review of the Evidence benchmark, on a workspace that holds the
 * smallest set of files the review covers.
 */
export class AuthoredBackendReview {
  /** The files of the review, in the order that a round reads them. */
  public static readonly FILES: readonly string[] = [
    "docs/analysis/price.md",
    "packages/backend/prisma/schema/price.prisma",
    "packages/api/src/structures/IPrice.ts",
    "packages/backend/src/controllers/Price.ts",
    "packages/backend/test/price.ts",
    ".node-version",
    "config/lint.config.ts",
    "config/package.json",
    "config/tsconfig.json",
    "package.json",
    "packages/api/lint.config.ts",
    "packages/api/package.json",
    "packages/api/tsconfig.json",
    "packages/backend/.env.example",
    "packages/backend/lint.config.ts",
    "packages/backend/nestia.config.ts",
    "packages/backend/package.json",
    "packages/backend/prisma.config.ts",
    "packages/backend/tsconfig.json",
    "pnpm-workspace.yaml",
  ];

  /** The controller, which the cases edit. */
  public static readonly SOURCE = "packages/backend/src/controllers/Price.ts";

  /** The content that every file starts with. */
  public static readonly TEXT = "before\nOLD\nafter\n";

  public readonly cwd = TestProject.tmpdir("review-");
  public readonly state = {} as ITtscEvidenceBenchmarkRunState;
  public readonly goal: ITtscEvidenceBenchmarkGoalRecord;

  /** What the runner does when the ledger asks it to save the run. */
  public onChange?: () => Promise<void>;

  /** What starts and ends the commands. A case that runs one must supply it. */
  public host?: EvidenceBenchmarkReviewProcess.IHost;

  /** Ends the running command together with the run. */
  public signal?: AbortSignal;

  /** @param name Name of the Goal that sends the requests. */
  public constructor(name: string = "backend-review") {
    this.goal = { index: 0, name } as ITtscEvidenceBenchmarkGoalRecord;
    for (const file of AuthoredBackendReview.FILES)
      this.write(file, AuthoredBackendReview.TEXT);
  }

  /** The ledger of the Goal, which its first accepted request opens. */
  public get ledger(): Required<ITtscEvidenceBenchmarkReviewLedger> {
    return this.state
      .reviewLedgers![0] as Required<ITtscEvidenceBenchmarkReviewLedger>;
  }

  public write(file: string, text: string): void {
    const location = path.join(this.cwd, file);
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, text);
  }

  public read(file: string): string {
    return fs.readFileSync(path.join(this.cwd, file), "utf8");
  }

  /** The digest that an edit of `file` names as the text it saw. */
  public digest(file: string): string {
    return crypto.createHash("sha256").update(this.read(file)).digest("hex");
  }

  /** Sends one tool call of the measured agent. */
  public async send(
    tool: string,
    input: object,
  ): Promise<{ success: boolean; texts: string[] }> {
    const { success, contentItems } =
      await EvidenceBenchmarkReviewLedger.handle({
        cwd: this.cwd,
        state: this.state,
        goal: this.goal,
        call: { tool, arguments: input, callId: "call", turnId: "turn" },
        onChange: () => this.onChange?.() ?? Promise.resolve(),
        host: this.host,
        signal: this.signal,
      });
    return { success, texts: contentItems.map(({ text }) => text) };
  }

  /** Sends one tool call that the case needs to be accepted. */
  public async pass(tool: string, input: object): Promise<void> {
    const { success, texts } = await this.send(tool, input);
    if (!success) throw new Error(`${tool} was refused: ${texts[0]}`);
  }

  /** Starts a round and reads the whole of it. */
  public async readRound(): Promise<void> {
    await this.pass("review_start_round", {});
    for (const file of AuthoredBackendReview.FILES)
      await this.pass("review_read_file", { path: file });
  }

  /** Performs one whole round, and seals it with `findings` or as clean. */
  public async finishRound(...findings: string[]): Promise<void> {
    await this.readRound();
    await this.pass("review_finish_round", {
      result: findings.length === 0 ? "clean" : "findings",
      findings,
    });
  }

  /**
   * Performs a whole round that is sealed as dry.
   *
   * The two commands that prove a calibration are processes, so the calibration
   * is authored as the ledger retains it after both.
   */
  public async finishDryRound(): Promise<void> {
    await this.readRound();
    this.ledger.calibrations.push({
      index: 1,
      startedAt: "2000-01-01T00:00:00.000Z",
      baselineManifestSha256: this.ledger.rounds.at(-1)!.manifestSha256,
      status: "passed",
      failureCommandIndex: 1,
      passCommandIndex: 2,
    });
    await this.pass("review_finish_round", { result: "dry", findings: [] });
  }
}
