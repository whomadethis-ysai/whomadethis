import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/** Check canonical parents for both normal checkouts and linked worktrees. */
export function privateOutputPath(path: string): string {
  const absolute = resolve(path);
  const out = join(realpathSync(dirname(absolute)), basename(absolute));
  for (let directory = out; ; directory = dirname(directory)) {
    if (existsSync(join(directory, ".git"))) {
      throw Error("research output must be outside the Git checkout");
    }
    if (dirname(directory) === directory) break;
  }
  return out;
}
