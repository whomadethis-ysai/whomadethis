import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Influence, Prov } from "./prov";
import { sha256Json } from "./hash";

/** Initial document of every session (SPEC 7.1). */
export const INITIAL_DOC = { type: "doc", content: [{ type: "paragraph" }] };

/** Editor and replay share these extensions, so replay uses exactly the editing schema. */
export function baseExtensions() {
  return [
    StarterKit.configure({
      blockquote: false,
      bold: false,
      bulletList: false,
      code: false,
      codeBlock: false,
      heading: false,
      horizontalRule: false,
      italic: false,
      listItem: false,
      listKeymap: false,
      link: false,
      orderedList: false,
      strike: false,
      underline: false,
      trailingNode: false,
    }),
    Prov,
    Influence,
  ];
}

export function editorSchema() {
  return getSchema(baseExtensions());
}

/** Hash of the schema definition, sent as schema_version so analysis knows which schema made the steps. */
export function schemaVersion(): string {
  const schema = editorSchema();
  const nodes: Record<string, unknown> = {};
  schema.spec.nodes.forEach((name, spec) => {
    nodes[name] = { content: spec.content ?? null, group: spec.group ?? null, marks: spec.marks ?? null };
  });
  const marks: Record<string, unknown> = {};
  schema.spec.marks.forEach((name, spec) => {
    marks[name] = Object.keys(spec.attrs ?? {}).sort();
  });
  return sha256Json({ nodes, marks });
}
