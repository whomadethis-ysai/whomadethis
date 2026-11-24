import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadDataset, outsideWorktree } from "./dataset.mts";
import { buildSharedSnapshot, serializeSnapshot, SHARE_KEY } from "./share.mts";
import { SHELL_FILES } from "./build-hosted.mts";

// Lead PC only: builds the aggregate snapshot teammates see on the pilot site. The raw
// export stays where it is; only the file written here is uploaded (by the lead).
const usage = "usage: publish-snapshot.mts EXPORT MANIFEST_SHA --out FILE [--coder-sheet CSV SHA256] [--git-sha SHA]";

export type PublishOptions = {
  root:string; anchor:string; out:string; coder?:{path:string; anchor:string};
  builtAt:string; gitSha:string; maxBytes?:number;
};

export function publishSnapshot({root, anchor, out, coder, builtAt, gitSha, maxBytes}: PublishOptions) {
  const target = resolve(out);
  let folder: string;
  try {
    // Same rule as the export itself: research output never lands inside a Git work tree.
    folder = outsideWorktree(dirname(target));
  } catch (error) {
    throw Error(error instanceof Error && !("code" in error)
      ? "스냅샷 출력 파일은 Git 작업 트리 밖에 두어야 합니다." : "스냅샷을 쓸 폴더가 없습니다: " + dirname(target));
  }
  const path = join(folder, basename(target));
  if (existsSync(path) && !lstatSync(path).isFile()) throw Error("스냅샷 출력 경로가 일반 파일이 아닙니다.");
  // The page shell folder is synced to the public site bucket. A snapshot written there
  // would be readable by anyone without a token, so it must live in another folder.
  if (SHELL_FILES.some(name => existsSync(join(folder, name))))
    throw Error("스냅샷을 화면 파일 폴더(build-hosted.mts 출력)에 쓸 수 없습니다. 그 폴더는 공개 사이트 버킷에 올라갑니다. 다른 폴더를 지정하세요.");
  const dataset = loadDataset(root, anchor, false, coder);
  const bytes = serializeSnapshot(buildSharedSnapshot(dataset, {builtAt, gitSha}), maxBytes);
  writeFileSync(path, bytes, {mode:0o600});
  const failed = dataset.sessions.filter(s => s.integrity === "VALIDATION_FAILED").length;
  return {path, bytes:bytes.length, sha256:createHash("sha256").update(bytes).digest("hex"),
    sessions:dataset.sessions.length, failed};
}

function revision() {
  const cwd = dirname(fileURLToPath(import.meta.url));
  const git = (...args: string[]) => execFileSync("git", args, {cwd, encoding:"utf8", stdio:["ignore","pipe","ignore"]}).trim();
  try {
    // "-dirty" marks a snapshot computed by code that differs from the commit.
    return git("rev-parse", "HEAD") + (git("status", "--porcelain", "--", ".", "../editor/packages/editor-sdk") ? "-dirty" : "");
  } catch {
    return "unknown";
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const option = (name: string, count: number) => {
    const index = args.indexOf(name);
    if (index < 0) return null;
    const values = args.splice(index, count + 1).slice(1);
    if (values.length !== count || values.some(value => value.startsWith("--"))) throw Error(usage);
    return values;
  };
  try {
    const out = option("--out", 1), coder = option("--coder-sheet", 2), sha = option("--git-sha", 1);
    if (!out || args.length !== 2 || args.some(value => value.startsWith("--"))) throw Error(usage);
    const result = publishSnapshot({root:args[0], anchor:args[1], out:out[0],
      coder:coder ? {path:coder[0], anchor:coder[1]} : undefined,
      builtAt:new Date().toISOString(), gitSha:sha?.[0] ?? revision()});
    console.log(`공유 스냅샷(집계): ${result.path}`);
    console.log(`크기 ${result.bytes}바이트 · SHA-256 ${result.sha256}`);
    console.log(`세션 ${result.sessions}건 중 검증 실패 ${result.failed}건(스냅샷에는 건수와 검증 상태만 포함)`);
    console.log(`올릴 위치: 비공개 데이터 버킷의 ${SHARE_KEY}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
