import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/** Check canonical parents for both normal checkouts and linked worktrees. */
export function privateOutputPath(path: string): string {
  const absolute = resolve(path);
  const out = join(realpathSync(dirname(absolute)), basename(absolute));
  for (let directory = out; ; directory = dirname(directory)) {
    const marker = join(directory, ".git");
    const git = statSync(marker, { throwIfNoEntry: false });
    if (git?.isFile() || git?.isDirectory() && existsSync(join(marker, "HEAD"))) {
      throw Error("research output must be outside the Git checkout");
    }
    if (dirname(directory) === directory) break;
  }
  return out;
}
