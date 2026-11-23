import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { COPYRIGHT_GUIDE, COPYRIGHT_SHEET_COLUMNS } from "../editor/packages/editor-sdk/src/copyright-analysis.ts";
import { isCopyrightVariant } from "../editor/packages/editor-sdk/src/protocols.ts";
import { coderSheets } from "./copyright.mts";
import type { Session } from "./dataset.mts";

type Judgment = { sentence: number; coder1: string | null; coder2: string | null };
const codeColumns = [COPYRIGHT_SHEET_COLUMNS.indexOf("coder1_code"), COPYRIGHT_SHEET_COLUMNS.indexOf("coder2_code")];
const codes = new Set<string>(COPYRIGHT_GUIDE.map(row=>row.code));

function csv(text:string): string[][] {
  const output: string[][] = [];
  let cells: string[] = [], field = "", quoted = false, closed = false;
  const push = () => { cells.push(field); field = ""; closed = false; };
  for (let i=0;i<text.length;i++) {
    const char=text[i];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[i+1] === '"') { field += char; i++; }
      else { quoted = false; closed = true; }
    } else if (char === "," || char === "\r" || char === "\n") {
      push();
      if (char !== ",") {
        if (char === "\r" && text[i+1] === "\n") i++;
        output.push(cells); cells=[];
      }
    } else if (char === '"' && !closed && !field) quoted=true;
    else if (closed || char === '"') throw Error("코더 CSV 형식 불일치");
    else field+=char;
  }
  if (quoted) throw Error("코더 CSV 따옴표 불일치");
  if (field || cells.length || closed) { push(); output.push(cells); }
  return output;
}

export function verifyCoderSheet(text:string, sessions:readonly Session[]) {
  const [readme, header, ...rows] = csv(text.replace(/^\ufeff/,""));
  if (!readme?.[0].startsWith("README:") || JSON.stringify(header) !== JSON.stringify(COPYRIGHT_SHEET_COLUMNS))
    throw Error("공식 코더 시트 헤더 불일치");
  const expected = new Map<string,string[]>();
  const excluded = new Map<string,{member:string; session:string; reason:string; rows:number}>();
  const coverage = new Map<string,{expected:number; supplied:number; unfilled:number; sentenceIndices:number[]}>();
  for (const s of sessions) {
    if (!isCopyrightVariant(s.variant)) continue;
    const key = JSON.stringify([s.member,s.sid]);
    if (s.integrity === "VALIDATION_FAILED" || s.copyrightError) {
      excluded.set(key,{member:s.member,session:s.sid,reason:s.copyrightError || s.reason,rows:0});
      continue;
    }
    if (!s.copyright || s.integrity !== "AVAILABLE") continue;
    const baseline = csv(coderSheets(s.copyright).sentences.replace(/^\ufeff/,"")).slice(2);
    coverage.set(key,{expected:baseline.length,supplied:0,unfilled:0,sentenceIndices:[]});
    for (const row of baseline) expected.set(JSON.stringify(row.slice(0,3)),row);
  }
  const seen = new Set<string>();
  const matches = new Map<string, Judgment[]>();
  for (const row of rows) {
    if (row.length !== header.length || !row[0] || !row[1] || !/^(0|[1-9][0-9]*)$/.test(row[2]))
      throw Error("코더 시트 행 형식 불일치");
    const key = JSON.stringify(row.slice(0,3));
    if (seen.has(key)) throw Error("코더 시트 행 중복");
    seen.add(key);
    const [coder1,coder2] = codeColumns.map(i=>row[i].trim() || null);
    if ((coder1 && !codes.has(coder1)) || (coder2 && !codes.has(coder2))) throw Error("지원하지 않는 코더 판정");
    const session = JSON.stringify(row.slice(0,2));
    const rejected = excluded.get(session);
    if (rejected) { rejected.rows++; continue; }
    const original = expected.get(key);
    if (!original || row.some((cell,i) => !codeColumns.includes(i) && cell !== original[i]))
      throw Error("코더 시트의 검증된 공식 문장 근거 불일치");
    const sessionCoverage = coverage.get(session)!;
    sessionCoverage.supplied++;
    sessionCoverage.sentenceIndices.push(Number(row[2]));
    if (!coder1 && !coder2) { sessionCoverage.unfilled++; continue; }
    const matchesForSession = matches.get(session) ?? [];
    matchesForSession.push({sentence:Number(row[2]),coder1,coder2});
    matches.set(session,matchesForSession);
  }
  return {matches,coverage,excluded:[...excluded.values()].filter(entry=>entry.rows>0)};
}

export function readCoderSheet(path:string, anchor:string, sessions:readonly Session[]) {
  const data=readFileSync(path);
  if (!/^[0-9a-f]{64}$/.test(anchor) || createHash("sha256").update(data).digest("hex") !== anchor)
    throw Error("코더 시트 SHA-256 불일치");
  return verifyCoderSheet(data.toString("utf8"),sessions);
}
