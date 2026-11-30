/**
 * Offline helper for the B6 adapter tests (server/backend/tests/test_judge_b6_adapter.py).
 * Prints the V1 Blind Packets of one verified export as the adapter's `build` input rows:
 *
 *   node --import tsx tools/b6-v1-packets.ts <export_dir> <manifest_sha256>
 *   -> [{unit_id, packet_json, packet_sha256}]
 *
 * packet_json is the exact V1 wire (judgeRequest's canonical encoding of the sealed packet) and
 * packet_sha256 is the packet's own V1 seal. No model calls, no writes.
 */
import canonicalize from "canonicalize";
import {packetsFromVerifiedFiles, readVerifiedExport} from "./chapter-packet-source";

const [root, manifestSha] = process.argv.slice(2);
if (!root || !manifestSha) throw Error("usage: b6-v1-packets.ts <export_dir> <manifest_sha256>");
const rows = packetsFromVerifiedFiles(readVerifiedExport(root, manifestSha), manifestSha).flatMap(batch =>
  batch.packets.map(packet => {
    const packet_json = canonicalize(packet);
    if (packet_json === undefined) throw Error("non-JSON packet");
    return {unit_id: packet.unit_id, packet_json, packet_sha256: packet.packet_sha256};
  }));
process.stdout.write(JSON.stringify(rows));
