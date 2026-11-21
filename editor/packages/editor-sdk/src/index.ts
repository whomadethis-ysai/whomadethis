export { ApiError, NetworkError, CONTRACT_VERSION, api, getToken, listModels, onUnauthorized } from "./api";
export { MAX_CHARS, docText, useCowriteEditor } from "./editor";
export { CUSTOM_EVENT_TYPE, DOC_CHANGING, EVENT_TYPES, SUBMIT_MAX_CHARS, SUBMIT_MIN_CHARS } from "./types";
export { useResearchFlow } from "./flow";
export type { FlowView, Screen } from "./flow";
export type { AiState, CowriteEditor, LoadState } from "./editor";
export { eventContentHash, sha256Json, sha256Text } from "./hash";
export { computeMetrics, provenanceCounts } from "./metrics";
export { MOCK_MODE } from "./mock";
export { Influence, Prov } from "./prov";
export type { ProvAttrs } from "./prov";
export type { QueueStatus } from "./queue";
export { replay } from "./replay";
export { INITIAL_DOC, baseExtensions, editorSchema, schemaVersion } from "./schema";
export {
  SDK_VERSION,
  PREVIEW,
  VARIANT,
  cleanupOldQueues,
  createSession,
  getCurrentSessionId,
  login,
  logout,
  markOnce,
  restoreLogin,
  setCurrentSessionId,
  survey,
} from "./session";
export type {
  AiRecord,
  Button,
  CowriteEvent,
  Metrics,
  ModelList,
  ResultsLock,
  ModelOption,
  SessionState,
  SessionStatus,
  Stage,
  Suggestion,
  SyncState,
  VariantHooks,
  WordOrigin,
} from "./types";
export { EditorContent } from "@tiptap/react";
export { ACCEPT_SHORTCUT } from "./suggestion";
export { regionLabel } from "./models";
export {
  ModelPicker,
  PercentField,
  ProvenanceLegend,
  ProvenanceText,
  SyncStatus,
  VerificationBadge,
} from "./ui/components";
export { CowriteProviders } from "./ui/providers";
export { TEXT_REVISION, revisionHistory, textDiff, REVIEW_DIMENSIONS, REVIEW_RUBRIC, REVIEW_RUBRIC_VERSION, CHANGE_OPTIONS, isChangeAssessment } from "./review";
export type { Baseline, BaselineState, ReviewResponse, ReviewState, Revision, ReviewDimension, ChangeRating, ChangeAssessment } from "./review";

export { PROTOCOLS, RESULTS_LOCK, isChapterSession, protocolOf, reviewMode, submitRange } from "./protocols";
export { buildSubmitChecks, lengthReason, submitBlockReasonOf } from "./submit-checks";
export type { SubmitCheck, SubmitCheckId, SubmitCheckInput } from "./submit-checks";
export { ERROR_FALLBACK_KO, ERROR_MESSAGES_KO, NETWORK_ERROR_KO, errorMessage } from "./errors";
export type { ErrorMessageOptions } from "./errors";
export { revealGateOf, useRevealGate } from "./reveal";
export type { RevealGate } from "./reveal";
export type { Protocol, ProtocolId, ReviewMode, SubmitPolicy } from "./protocols";

export { SEED_QUESTION, ADOPTION_RUBRIC, ADOPTION_OPTIONS, adoptionTargets, validAdoption } from "./adoption";
export type { KeywordSeed, AdoptionState, AdoptionResponse, AdoptionRating, AdoptionDimension } from "./adoption";

// Opt-in offline analysis for document-grounded, whole-record Chapter reviews.
export { CHAPTER_POLICY, chapterManifest, chapterEvidence, chapterRequestSourceHash, requestEvidence } from "./chapter-analysis";
export { aiRecordFromExportRow } from "./ai-record";
export type { ChapterManifest, ChapterUnit, ChapterSpan, ChapterEvidence, ChapterEvidenceSchema, EvidenceEntry, EvidenceLinkLevel } from "./chapter-analysis";
export { buildChapterReplay, verifiedReplayCandidates } from "./chapter-replay";
export type { ChapterReplay, ChapterReplayTurn, ChapterReplayPart } from "./chapter-replay";
export { CHAPTER_RUBRIC, CHAPTER_OPTIONS, chapterComplete } from "./chapter-review";
export { RATING_VALUES, FOUR_LEVEL_DIMENSIONS, validRubricAnswer } from "./rubric";
export type { RatingValue, FourLevelDimension, RubricAnswer } from "./rubric";
export type { ChapterDimension, ChapterRatingValue, ChapterResponse, ChapterState } from "./chapter-review";

export { judgeScoreDifference } from "./judge-results";
export type { JudgeResults, JudgeCallView, JudgeScoreView } from "./judge-results";
