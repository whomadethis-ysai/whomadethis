import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import canonicalize from "canonicalize";
import type { CowriteEvent } from "./types";

/** SHA-256 hex of a string's UTF-8 bytes, no Unicode normalization (SPEC 7.1). */
export function sha256Text(text: string): string {
  return bytesToHex(sha256(utf8ToBytes(text)));
}

/** SHA-256 hex of the RFC 8785 canonical JSON (SPEC 7.1). Values must not contain floats. */
export function sha256Json(value: unknown): string {
  const json = canonicalize(value);
  if (json === undefined) throw new Error("value cannot be canonicalized");
  return sha256Text(json);
}

/** UTF-8 bytes of the RFC 8785 canonical JSON of a value (e.g. the display summary limit, contract 2.27.0). */
export function canonicalBytes(value: unknown): number {
  const json = canonicalize(value);
  if (json === undefined) throw new Error("value cannot be canonicalized");
  return utf8ToBytes(json).length;
}

export function eventContentHash(event: Omit<CowriteEvent, "content_sha256">): string {
  const { event_id, session_id, seq, ts, type, payload } = event;
  return sha256Json({ event_id, session_id, seq, ts, type, payload });
}
