/** Local read-only export adapter. Judge packets and private audit receipts are separate outputs. */
import {readFileSync, realpathSync} from "node:fs";
import {resolve, relative, sep, join} from "node:path";
import {createHash} from "node:crypto";
import {buildBlindChapterPackets, packetSourceDigest, type PacketSource} from "../src/offline/chapter-packet";
import type {AiRecord} from "../src/types";

/** expectedManifestHash must come from the trusted export producer, not a packet recipient. */
export function readVerifiedExport(root: string, expectedManifestHash: string) {
  const base = realpathSync(root);
  const manifestBytes = readFileSync(join(base, "manifest.json"));
  if (createHash("sha256").update(manifestBytes).digest("hex") !== expectedManifestHash) throw Error("export manifest anchor mismatch");
  const manifest = JSON.parse(manifestBytes.toString("utf8")) as {files: Record<string, string>};
  const files = new Map<string, string>();
  for (const [name, hash] of Object.entries(manifest.files)) {
    if (name.includes("\\") || name.split("/").some(part => part === "" || part === "." || part === "..")) {
      throw Error("unsafe export path");
    }
    const path = realpathSync(resolve(base, name));
    const rel = relative(base, path);
    if (rel === ".." || rel.startsWith(`..${sep}`) || resolve(base, name) !== path) throw Error("unsafe export path");
    const bytes = readFileSync(path);
    // Export files are UTF-8 JSON/JSONL; hash bytes before parsing.
    if (createHash("sha256").update(bytes).digest("hex") !== hash) throw Error(`export checksum mismatch: ${name}`);
    files.set(name, bytes.toString("utf8"));
  }
  return files;
}

export function packetsFromVerifiedFiles(files: ReadonlyMap<string, string>, expectedManifestHash: string) {
  const read = (name: string) => {
    const text = files.get(name);
    if (text === undefined) throw Error(`missing verified export input: ${name}`);
    return JSON.parse(text);
  };
  const results = [];
  for (const [path, text] of files) {
    if (!path.endsWith("/chapter_manifest.json")) continue;
    const frozen = JSON.parse(text);
    if (!frozen) continue; // Unfrozen sessions are not evaluation units.
    const dir = path.slice(0, -"chapter_manifest.json".length);
    const rows = (name: string) => {
      const value = files.get(dir + name);
      if (value === undefined) throw Error(`missing verified export input: ${dir + name}`);
      return value.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    };
    const meta = read(dir + "meta.json");
    if (meta.final_seq !== frozen.manifest.final_seq || meta.final_doc_sha256 !== frozen.manifest.final_doc_sha256) throw Error("META/manifest mismatch");
    const requests: AiRecord[] = rows("ai.jsonl").filter(r => r.SK.endsWith("#REQ")).map(r => ({
      suggestion_id: r.SK.split("#")[3], button_id: r.button_id, stage: r.stage, output: r.output ?? "replace",
      status: r.status, base_seq: Number(r.base_seq), started_at: r.started_at,
      resolved_seq: r.resolved_seq == null ? null : Number(r.resolved_seq),
      context: r.selection ? JSON.parse(r.selection)?.text ?? "" : "", model_id: r.model_id ?? null,
      suggestion: r.response ? JSON.parse(r.response) : null,
    }));
    const source: PacketSource = {events: rows("events.jsonl"), requests,
      final_document: read(`${dir}snapshots/${meta.final_seq}.json`), manifest: frozen.manifest, frozen};
    const built = buildBlindChapterPackets(source, packetSourceDigest(source));
    results.push({...built, source, audit: {...built.audit, export_manifest_sha256: expectedManifestHash, source_directory: dir}});
  }

  return results;
}

export function packetsFromExport(root: string, expectedManifestHash: string) {
  const results = packetsFromVerifiedFiles(readVerifiedExport(root, expectedManifestHash), expectedManifestHash);
  if (!results.length) throw Error("no frozen Chapter sessions");
  return results;
}
