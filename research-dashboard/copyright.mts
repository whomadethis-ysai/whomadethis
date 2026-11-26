import { aiRecordFromExportRow } from "../editor/packages/editor-sdk/src/ai-record.ts";
import {
  copyrightAnalysis, copyrightSheetRows, copyrightSummaryRows, copyrightSurveyCells,
  formProbeFromExportRow, soloInstructionsFromExportRow, type CopyrightSheetSession,
} from "../editor/packages/editor-sdk/src/copyright-analysis.ts";
import { registrationByRange, selfVsRange, uniqueWords, UNIQUE_WORDS_METHOD } from "../editor/packages/editor-sdk/src/copyright-compare.ts";
import type { CowriteEvent } from "../editor/packages/editor-sdk/src/types.ts";

export function copyrightSession(
  member: string, session: string, meta: Record<string, unknown>, doc: unknown, final: string,
  events: readonly CowriteEvent[], requests: readonly Record<string, unknown>[], surveys: CopyrightSheetSession["surveys"],
  display?: CopyrightSheetSession["display"],
) {
  const records = requests.map(aiRecordFromExportRow);
  const audits = <T,>(audit: (row: Record<string, unknown>) => T | null) => Object.fromEntries(
    records.flatMap((record, i) => {
      const value = audit(requests[i]);
      return value ? [[record.suggestion_id, value] as const] : [];
    }),
  );
  const analysis = copyrightAnalysis(doc, events, records);
  if (analysis.replay_error) throw Error("공식 저작권 분석 Replay 실패");
  const sheet = {
    member, session, meta, records, analysis, surveys, display,
    instructionGuards: requests.flatMap(row => typeof row.instruction_guard === "string" ? [row.instruction_guard] : []),
    formProbes: audits(formProbeFromExportRow), soloInstructions: audits(soloInstructionsFromExportRow),
  };
  const selfPre = surveys?.pre?.self_pct, selfPost = surveys?.post?.new_pct;
  return {
    analysis, sheet, cells: copyrightSurveyCells(sheet),
    comparison: {
      registration: registrationByRange(analysis.range),
      pre: selfVsRange(typeof selfPre === "number" ? selfPre : null, analysis.range),
      post: selfVsRange(typeof selfPost === "number" ? selfPost : null, analysis.range),
      uniqueWordsMethod: UNIQUE_WORDS_METHOD,
      uniqueWords: analysis.solo ? uniqueWords(final, analysis.solo.text, typeof meta.topic === "string" ? meta.topic : "") : null,
    },
  };
}

export function coderSheets(copyright: ReturnType<typeof copyrightSession>) {
  const csv = (rows: string[]) => "\ufeff" + rows.join("\r\n") + "\r\n";
  return {
    sentences: csv(copyrightSheetRows([copyright.sheet])),
    sessions: csv(copyrightSummaryRows([copyright.sheet])),
  };
}
