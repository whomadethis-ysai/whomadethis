import { describe, expect, it } from "vitest";
import { editorSchema } from "./schema";
import { sha256Json } from "./hash";
import { overflowDecorations } from "./overflow";

const schema = editorSchema();
const docOf = (...paragraphs: string[]) =>
  schema.nodeFromJSON({
    type: "doc",
    content: paragraphs.map((s) => ({ type: "paragraph", ...(s ? { content: [{ type: "text", text: s }] } : {}) })),
  });
const highlighted = (doc: ReturnType<typeof docOf>) =>
  overflowDecorations(doc, 200).find().map((d) => doc.textBetween(d.from, d.to));

describe("source-neutral, position-only overflow highlight", () => {
  it("leaves 200 characters unchanged and highlights only the 201st and later", () => {
    const before = docOf("가".repeat(200));
    expect(highlighted(before)).toEqual([]);
    const after = docOf("가".repeat(200) + "다홍색");
    const digest = sha256Json(after.toJSON());
    expect(highlighted(after)).toEqual(["다홍색"]);
    expect(sha256Json(after.toJSON())).toBe(digest);
  });

  it("counts across paragraphs without charging paragraph separators", () => {
    const doc = docOf("가".repeat(198), "나".repeat(5));
    expect(highlighted(doc)).toEqual(["나".repeat(3)]);
  });

  it("converts code-point counts into UTF-16 editor offsets", () => {
    const doc = docOf("가".repeat(199) + "😀" + "마");
    expect(highlighted(doc)).toEqual(["마"]);
  });

  it("is independent of AI vs human provenance marks", () => {
    const marks = (origin: "human" | "ai") => ({
      type: "prov",
      attrs: {
        origin, suggestion_id: origin === "ai" ? "example" : null, stage: origin === "ai" ? "sentence" : null,
        edited: false, after_ai: false,
      },
    });
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [{ type: "paragraph", content: [
        {type:"text", text:"가".repeat(199), marks:[marks("ai")]},
        {type:"text", text:"나마", marks:[marks("human")]},
      ]}],
    });
    expect(highlighted(doc)).toEqual(["마"]);
  });
});
