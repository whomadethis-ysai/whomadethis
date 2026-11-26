/** CLI for generating blind packets and separate private audit receipts. */
import { mkdirSync, writeFileSync, existsSync, realpathSync } from "node:fs";
import { resolve, sep, join } from "node:path";
import { pathToFileURL } from "node:url";
import { privateOutputPath } from "./private-output";
import { packetsFromExport } from "./chapter-packet-source";

export { packetsFromExport, packetsFromVerifiedFiles, readVerifiedExport } from "./chapter-packet-source";

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [root, hash, packetDir, privateDir] = process.argv.slice(2);
  if (!root || !hash || !packetDir || !privateDir) throw Error("usage: tsx chapter-packet-export.ts EXPORT MANIFEST_SHA PACKET_DIR PRIVATE_AUDIT_DIR");
  const p = privateOutputPath(packetDir), a = privateOutputPath(privateDir);
  if (p === a || p.startsWith(a + sep) || a.startsWith(p + sep)) throw Error("packet and audit output directories must be separate");
  const input = realpathSync(root);
  if ([p, a].some(dir => dir === input || dir.startsWith(input + sep) || existsSync(dir))) throw Error("output must be new and outside the source export");
  const results = packetsFromExport(root, hash);
  mkdirSync(p, {mode: 0o700}); // Exclusive: never overwrite an existing output or source directory.
  mkdirSync(a, {mode: 0o700});
  for (const [i, result] of results.entries()) {
    for (const packet of result.packets) writeFileSync(join(p, `${packet.unit_id.replaceAll(":", "-")}.json`), JSON.stringify(packet, null, 2), {flag: "wx", mode: 0o600});
    writeFileSync(join(a, `${i}.json`), JSON.stringify(result.audit, null, 2), {flag: "wx", mode: 0o600});
  }
  console.log(JSON.stringify({sessions: results.length, packets: results.reduce((n, r) => n + r.packets.length, 0), status: "PASS"}));
}
