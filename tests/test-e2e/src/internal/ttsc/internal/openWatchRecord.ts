import { runtimeTraceDirectory } from "../../../batch/runtimeTraceDirectory";
import { fs, path } from "./toolchain";

/**
 * Opens the file that keeps what one watch session saw, beside the other
 * observations of the run. Returns the writer of one entry, or undefined
 * without `TTSC_E2E_TRACE`.
 *
 * The file holds one JSON object per line and starts with the label of the
 * session. Each line has the time at which it was written, and is on the disk
 * before the writer returns, so it outlives a killed process.
 */
export function openWatchRecord(
  label: string,
): ((entry: object) => void) | undefined {
  const root = process.env.TTSC_E2E_TRACE;
  if (root === undefined) return undefined;
  const file = path.join(
    runtimeTraceDirectory(root, "watch-session"),
    "session.jsonl",
  );
  const record = (entry: object): void =>
    fs.appendFileSync(
      file,
      JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n",
    );
  record({ session: label });
  return record;
}
