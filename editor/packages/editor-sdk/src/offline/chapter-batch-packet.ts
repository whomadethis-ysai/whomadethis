/** Offline document groups. Each group is derived from one independently verified export entry. */
import {sha256Json} from "../hash";
import {buildBlindChapterPackets, type BlindExcerpt, type BlindPacket, type PacketSource} from "./chapter-packet";

export type BatchGroupSize = "document" | 2 | 3;
export interface BatchPacket {
  schema: "chapter-judge-batch-packet-v1";
  evidence: Omit<BlindExcerpt, "level">[];
  units: {
    unit_id: string;
    packet_sha256: string;
    chapter_text: string;
    links: Pick<BlindExcerpt, "id" | "level">[];
  }[];
  batch_sha256: string;
}

export function restoreBlindPackets(batch: BatchPacket): BlindPacket[] {
  const {batch_sha256, ...body} = batch;
  if (body.schema !== "chapter-judge-batch-packet-v1" || sha256Json(body) !== batch_sha256) throw Error("invalid batch hash");
  const evidence = new Map(body.evidence.map(item => [item.id, item]));
  const unitIds = new Set(body.units.map(unit => unit.unit_id));
  if (!unitIds.size || unitIds.size !== body.units.length || evidence.size !== body.evidence.length) throw Error("invalid batch identities");
  const documents = new Set(body.units.map(unit => /^U:([0-9a-f]{64}):C[0-9]+$/.exec(unit.unit_id)?.[1]));
  if (documents.has(undefined) || documents.size !== 1) throw Error("invalid or mixed batch document");
  const used = new Set<string>();
  const packets = body.units.map(({unit_id, packet_sha256, chapter_text, links}) => {
    const packet = {schema: "chapter-judge-packet-v1" as const, unit_id, chapter_text,
      evidence: links.map(({id, level}) => {
        const item = evidence.get(id);
        if (!item) throw Error("missing batch evidence");
        used.add(id);
        return {...item, level};
      })};
    if (sha256Json(packet) !== packet_sha256) throw Error("invalid reconstructed packet hash");
    return {...packet, packet_sha256};
  });
  if (used.size !== evidence.size) throw Error("unreferenced batch evidence");
  return packets;
}

export type BatchOrder = "manifest" | "reversed" | "rotated" | {seed: number};

export function buildBatchPackets(source: PacketSource, trustDigest: string,
  size: BatchGroupSize = "document", order: BatchOrder = "manifest"): BatchPacket[] {
  const {packets} = buildBlindChapterPackets(source, trustDigest);
  if (!packets.length) throw Error("no verified Chapter packets");
  if (order === "reversed") packets.reverse();
  if (order === "rotated" && packets.length > 1) packets.push(packets.shift()!);
  if (typeof order === "object") {
    if (!Number.isSafeInteger(order.seed)) throw Error("invalid order seed");
    // Stable shuffle rank derived from the seed and blind unit id.
    const ranked = packets.map(packet => ({packet, rank: sha256Json([order.seed, packet.unit_id])}));
    ranked.sort((a, b) => a.rank.localeCompare(b.rank));
    packets.splice(0, packets.length, ...ranked.map(({packet}) => packet));
  }
  const width = size === "document" ? packets.length : size;
  if (size !== "document" && size !== 2 && size !== 3) throw Error("invalid batch group size");
  const batches: BatchPacket[] = [];
  for (let offset = 0; offset < packets.length; offset += width) {
    const evidence = new Map<string, Omit<BlindExcerpt, "level">>();
    const units = packets.slice(offset, offset + width).map(packet => ({
      unit_id: packet.unit_id, packet_sha256: packet.packet_sha256, chapter_text: packet.chapter_text,
      links: packet.evidence.map(({level, ...excerpt}) => {
        const previous = evidence.get(excerpt.id);
        if (previous && sha256Json(previous) !== sha256Json(excerpt)) throw Error("inconsistent shared evidence");
        evidence.set(excerpt.id, excerpt);
        return {id: excerpt.id, level};
      }),
    }));
    const body = {schema: "chapter-judge-batch-packet-v1" as const, evidence: [...evidence.values()], units};
    const batch = {...body, batch_sha256: sha256Json(body)};
    restoreBlindPackets(batch);
    batches.push(batch);
  }
  return batches;
}
