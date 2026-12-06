import fs from "node:fs";
import path from "node:path";

/**
 * Copies the fixture's selected library so it owns the revoked loaders.
 *
 * Revocation requires a fixture-owned package tree. Detach the library link
 * before copying the exact bytes selected by this consumer.
 */
export const privatizeLibrary = (directory: string): string => {
  const modules = path.join(directory, "node_modules");
  const linked = path.join(modules, "@ttsc", "evidence", "lib");
  if (fs.lstatSync(modules).isSymbolicLink())
    throw new Error(`${modules} belongs to a borrowed package tree.`);
  const relative = path.relative(
    fs.realpathSync.native(directory),
    fs.realpathSync.native(path.dirname(linked)),
  );
  if (
    relative === ".." ||
    relative.startsWith(".." + path.sep) ||
    path.isAbsolute(relative)
  )
    throw new Error(`${linked} belongs to a borrowed package tree.`);
  if (!fs.lstatSync(linked).isSymbolicLink())
    throw new Error(
      `${linked} must be the junction createProject created; refusing to remove a real directory.`,
    );
  const source = fs.realpathSync.native(linked);
  try {
    fs.unlinkSync(linked);
  } catch {
    fs.rmdirSync(linked);
  }
  fs.cpSync(source, linked, { recursive: true });
  return linked;
};
