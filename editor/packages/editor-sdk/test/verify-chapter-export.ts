import {auditChapterExport} from "./chapter-export-audit";
if(!process.argv[2])throw Error("usage: tsx packages/editor-sdk/test/verify-chapter-export.ts EXPORT_ROOT");
console.log(JSON.stringify(auditChapterExport(process.argv[2])));
