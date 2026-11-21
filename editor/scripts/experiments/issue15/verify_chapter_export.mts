/** Chapter-only export audit. This does not assert semantic attribution validity. */
import { auditSession } from "../../../packages/editor-sdk/src/audit";
import { manifestMismatches, sessionDirs, sessionReader } from "../../export-dir.mts";

const root = process.argv[2];
if (!root) throw Error("usage: tsx verify_chapter_export.mts EXPORT_ROOT");
const bad = manifestMismatches(root);
if (bad.length) throw Error(`export file hash mismatch: ${bad.join(", ")}`);

let verified = 0;
let skipped = 0;
for (const { sid, dir } of sessionDirs(root)) {
  const read = sessionReader(dir);
  const audit = auditSession(read, JSON.parse(read("meta.json")!));
  if (audit?.status === "failed") throw Error(`${sid}: ${audit.reason}`);
  if (audit?.status === "verified") verified++;
  if (audit?.status === "skipped") skipped++;
}

if (!verified) throw Error("No frozen Chapter session was audited");
console.log(JSON.stringify({ audit: "chapter-review-export-v1", verified, skipped, status: "PASS" }));
