import { sha256Json } from "../src/hash";
import { mockRequest } from "../src/mock";

/**
 * Submit through the mock like the SDK does: take the lease, then send client_id, the
 * session's last_seq (unless given) and the doc's sha256Json, which the mock now checks in
 * the server's order (contract/cases.json).
 */
export async function mockSubmit(url: string, doc: unknown, finalSeq?: number) {
  const client_id = "00000000-0000-4000-8000-00000000c11e";
  await mockRequest("POST", `${url}/lease`, { client_id });
  const final_seq = finalSeq ?? ((await mockRequest("GET", url, {})) as { last_seq: number }).last_seq;
  return mockRequest("POST", `${url}/submit`, { client_id, final_seq, doc, doc_sha256: sha256Json(doc), text: "글" });
}
