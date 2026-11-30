export { ApiError, NetworkError, CONTRACT_VERSION, api, getToken, listModels, onUnauthorized } from "./api";
export { INSTRUCTION_MAX_CHARS, MAX_CHARS, docText, useCowriteEditor, validInstruction } from "./editor";
export { INSTRUCTION_REFUSAL, answerPartRanges, isInstructionRefusal, splitAnswerParts } from "./answer-parts";
export { CUSTOM_EVENT_TYPE, DISPLAY_KINDS, DISPLAY_SUMMARY_MAX_BYTES, DOC_CHANGING, EVENT_TYPES, ONBOARDING_VARIANTS, REASON_OTHER_MAX_CHARS, REASON_TAGS, SUBMIT_MAX_CHARS, SUBMIT_MIN_CHARS, trimReasonOther } from "./types";
export { useResearchFlow } from "./flow";
export { APPROVED_CONSENTS, CONSENT_DRAFT_MARKER, isApprovedConsentHash, parseStudyConsent } from "./consent";
export type { FlowView, Screen } from "./flow";
export type { AiRequestOptions, AiState, CowriteEditor, LoadState } from "./editor";
export { canonicalBytes, eventContentHash, sha256Json, sha256Text } from "./hash";
// Server-recorded displays (contract 2.27.0): results / POST / comparison first shown, and the export-side exposure rule.
export { displaySummary, recordDisplay, useRecordDisplay } from "./display";
export type { DisplayInput } from "./display";
export { EXPOSURE_UNCERTAIN_SECONDS, displayRecordsFromExport, exposureTiming } from "./exposure";
export type { DisplayExportRecord, ExposureTiming } from "./exposure";
export { computeMetrics, provenanceCounts } from "./metrics";
export { MOCK_MODE } from "./mock";
export { Influence, Prov } from "./prov";
export type { ProvAttrs } from "./prov";
export type { QueueStatus } from "./queue";
export { replay } from "./replay";
export { INITIAL_DOC, baseExtensions, editorSchema, schemaVersion } from "./schema";
export {
  BUILD_GIT_SHA,
  SDK_VERSION,
  PREVIEW,
  VARIANT_TREE_SHA256,
  VARIANT,
  cleanupOldQueues,
  createSession,
  getCurrentSessionId,
  login,
  logout,
  markOnce,
  restoreLogin,
  studyOnboardingRecovery,
  studySessionInProgress,
  studyOnboardingPath,
  PUBLIC_VARIANT_PATHS,
  STUDY_ONBOARDING_PATH,
  setCurrentSessionId,
  reviewAI,
  survey,
} from "./session";
export type { ReasonValues, StudyVersions } from "./session";
export type {
  AiRecord,
  Button,
  ConsentRecord,
  ConsentRequest,
  CowriteEvent,
  DisplayKind,
  DisplayRecord,
  DisplayRequest,
  Metrics,
  ModelList,
  OnboardingRecord,
  OnboardingRequest,
  OnboardingVariant,
  ParticipantConsentState,
  ResultsLock,
  ModelOption,
  ReasonItems,
  ReasonTag,
  RegistrationGuess,
  SelfQuadrant,
  SessionState,
  SessionStatus,
  StoredPostSurvey,
  StoredPreSurvey,
  Stage,
  Suggestion,
  SyncState,
  VariantHooks,
  WordOrigin,
} from "./types";
export { EditorContent } from "@tiptap/react";
export { ACCEPT_SHORTCUT } from "./suggestion";
export { regionLabel, sessionModel } from "./models";
export {
  ModelPicker,
  PercentField,
  ProvenanceLegend,
  ProvenanceText,
  SyncStatus,
  VerificationBadge,
} from "./ui/components";
export { StepProgress } from "./ui/step-progress";
export { CowriteProviders } from "./ui/providers";
export { TEXT_REVISION, revisionHistory, textDiff, REVIEW_DIMENSIONS, REVIEW_RUBRIC, REVIEW_RUBRIC_VERSION, CHANGE_OPTIONS, isChangeAssessment } from "./review";
export type { Baseline, BaselineState, ReviewResponse, ReviewState, Revision, ReviewDimension, ChangeRating, ChangeAssessment } from "./review";

export { COPYRIGHT_VARIANTS, PROTOCOLS, RESULTS_LOCK, isChapterSession, isCopyrightVariant, protocolOf, reviewMode, submitRange } from "./protocols";
export { buildSubmitChecks, lengthReason, submitBlockReasonOf } from "./submit-checks";
export type { SubmitCheck, SubmitCheckId, SubmitCheckInput } from "./submit-checks";
export { ERROR_FALLBACK_KO, ERROR_MESSAGES_KO, NETWORK_ERROR_KO, errorMessage } from "./errors";
export type { ErrorMessageOptions } from "./errors";
export { revealGateOf, useRevealGate } from "./reveal";
export type { RevealGate } from "./reveal";
export type { CopyrightVariant, Protocol, ProtocolId, ReviewMode, SubmitPolicy } from "./protocols";

export { SEED_QUESTION, ADOPTION_RUBRIC, ADOPTION_OPTIONS, adoptionTargets, validAdoption } from "./adoption";
export type { KeywordSeed, AdoptionState, AdoptionResponse, AdoptionRating, AdoptionDimension } from "./adoption";

// Opt-in offline analysis for document-grounded, whole-record Chapter reviews.
export { CHAPTER_POLICY, chapterManifest, chapterEvidence, chapterRequestSourceHash, requestEvidence } from "./chapter-analysis";
export { aiRecordFromExportRow } from "./ai-record";
export type { ChapterManifest, ChapterUnit, ChapterSpan, ChapterEvidence, ChapterEvidenceSchema, EvidenceEntry, EvidenceLinkLevel } from "./chapter-analysis";
export { buildChapterReplay, verifiedReplayCandidates } from "./chapter-replay";
export type { ChapterReplay, ChapterReplayTurn, ChapterReplayPart } from "./chapter-replay";
export { CHAPTER_RUBRIC, CHAPTER_OPTIONS, chapterComplete, MAIN_REPLAY_UI_VERSION, MAIN_JUDGE_UI_VERSION, DEFAULTED_POST_UI_VERSION, AB_JUDGE_UI_VERSION, INDEPENDENT_POST_UI_VERSION, INDEPENDENT_JUDGE_UI_VERSION, INDEPENDENT_JUDGE_UI_VERSION_V7, usesJudgeWait, usesIndependentSurveys, usesServerComputedChange, INVERSE_OWNERSHIP_RUBRIC, chapterRubricVersion, storedChapterRubric, usesPilotChapterUI } from "./chapter-review";
export { RATING_VALUES, FOUR_LEVEL_DIMENSIONS, validRubricAnswer } from "./rubric";
export type { RatingValue, FourLevelDimension, RubricAnswer } from "./rubric";
export type { ChapterDimension, ChapterRatingValue, ChapterResponse, ChapterState } from "./chapter-review";

export { judgeScoreDifference, judgeProgressPercent } from "./judge-results";
export type { JudgeResults, JudgeCallView, JudgeScoreView, JudgePreparation } from "./judge-results";

// Copyright-rubric analysis (COPYRIGHT_VARIANTS): provisional, coders decide.
export {
  COPYRIGHT_ANALYSIS_SCHEMA,
  COPYRIGHT_ANALYSIS_VERSION,
  COPYRIGHT_CATEGORIES,
  COPYRIGHT_CATEGORY_LABELS_KO,
  COPYRIGHT_DISCLAIMER_KO,
  COPYRIGHT_EDITS,
  COPYRIGHT_GUIDE,
  COPYRIGHT_GUIDE_PAGES_CHECKED,
  COPYRIGHT_GUIDE_SOURCE_KO,
  COPYRIGHT_RUBRIC_VERSION,
  COPYRIGHT_STUDY_VERSIONS,
  COPYRIGHT_TASK,
  GUIDE_HIGH_MIDPOINT,
  OWNERSHIP_HIGH_MIN,
  POLISH_CLAIM_MIN_LCS,
  POLISH_KEEP_LCS,
  POLISH_KEEP_SHARE3,
  POLISH_MIN_PIECE_LETTERS,
  POLISH_RETENTION_METHOD,
  TEXT_OVERLAP_METHOD,
  copyrightAnalysis,
  ownershipCell,
  OWNERSHIP_CELLS,
  soloDraftOf,
  textOverlap,
} from "./copyright-analysis";
// rubric-copyright results v9 (first the seungwoo-rubric-copyright preview) results screen: pure comparisons (no AI call).
export {
  UNIQUE_WORDS_MAX,
  UNIQUE_WORDS_METHOD,
  UNIQUE_WORD_SUFFIXES,
  rangePercent,
  registrationByRange,
  selfVsRange,
  uniqueWords,
  wordStem,
} from "./copyright-compare";
export type { CopyrightAnalysis, CopyrightCategory, CopyrightCode, CopyrightEdit, CopyrightPromptStats, CopyrightSentence, K4Answer, K4Hint, OwnershipCell, PolishRetention, SoloComparison, TextOverlap } from "./copyright-analysis";
