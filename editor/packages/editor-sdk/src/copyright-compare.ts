/**
 * Pure helpers for the rubric-copyright results v9 screen, first the seungwoo-rubric-copyright preview
 * ("내 예상과 비교", "AI 단독 초안 비교").
 * No AI call, no I/O: the same input always gives the same output. Provisional, like the range they
 * read (`copyrightAnalysis(...).range`, ratios 0–1).
 */
import type { CopyrightAnalysis } from "./copyright-analysis";
import type { RegistrationGuess } from "./types";

type Range = NonNullable<CopyrightAnalysis["range"]>;

/**
 * The registration outcome the provisional range implies, in the PRE/POST `registration_guess` codes:
 * no sentence can count as human even at the maximum (`max_ratio` 0) → `none` (불인정); every sentence
 * counts as human already at the minimum (`min_ratio` 1) → `full` (전체 인정); otherwise `partial`
 * (일부 인정). Null without a range (no sentence).
 */
export function registrationByRange(range: CopyrightAnalysis["range"]): RegistrationGuess | null {
  if (!range) return null;
  if (range.max_ratio <= 0) return "none";
  if (range.min_ratio >= 1) return "full";
  return "partial";
}

/** A ratio as the whole percent the screens show (`Math.round(ratio * 100)`). */
export const rangePercent = (ratio: number): number => Math.round(ratio * 100);

/**
 * The participant's own contribution guess (`self_pct`, 0–100) against the provisional range, compared
 * in the whole percents the screen shows (`rangePercent`): above the maximum → `smaller` ("내 생각보다
 * 내 몫이 작게 나왔어요."), between minimum and maximum inclusive → `similar` ("내 생각과 비슷하게
 * 나왔어요."), below the minimum → `larger` ("내 생각보다 내 몫이 크게 나왔어요."). Null without a
 * range or a valid percent.
 */
export function selfVsRange(selfPct: number | null | undefined, range: CopyrightAnalysis["range"]): "smaller" | "similar" | "larger" | null {
  if (!range || typeof selfPct !== "number" || !Number.isFinite(selfPct)) return null;
  const lo = rangePercent(range.min_ratio);
  const hi = rangePercent(range.max_ratio);
  if (selfPct > hi) return "smaller";
  if (selfPct < lo) return "larger";
  return "similar";
}

/**
 * Korean particles and endings `uniqueWords` takes off the end of a word (method `UNIQUE_WORDS_METHOD`).
 * A small fixed list, not a morphological analyser: the longest listed suffix that leaves at least one
 * character is removed, once ("할머니의" → "할머니", "학교에서도" → "학교", "날이었다" → "날"). Stems
 * shorter than two characters are then left out, so one-syllable verbs ("웃었다" → "웃") never show.
 * Limits: a word that happens to end like a particle loses that end ("고양이" → "고양", a bare "바다" →
 * "바", left out; "바다를" → "바다" is kept). Stems are matched as substrings of the other texts, so a
 * short stem errs towards "the AI has it too" (hidden) rather than a false difference.
 */
export const UNIQUE_WORD_SUFFIXES: readonly string[] = [
  // particles (조사), single and combined
  "은", "는", "이", "가", "을", "를", "의", "에", "도", "만", "와", "과", "로", "으로", "에서", "에게",
  "께서", "한테", "까지", "부터", "보다", "처럼", "마다", "이나", "나", "랑", "이랑", "하고", "조차",
  "마저", "밖에", "에서도", "에서는", "에게는", "으로는", "로는", "에는", "에도", "까지도", "부터는",
  "이라는", "라는", "이라고", "라고", "이다", "이었다", "였다", "이고", "이며",
  // endings (어미), common plain and polite forms
  "었다", "았다", "했다", "한다", "하다", "합니다", "했습니다", "습니다", "니다", "하는", "했던", "하던",
  "하게", "해서", "었고", "았고", "었던", "았던", "는다", "었어", "았어", "했어", "해요", "어요", "아요",
  "이에요", "예요", "다", "요", "고", "며", "서", "던", "게", "지", "면", "니까", "지만", "는데", "은데",
  "면서", "어서", "아서", "도록", "려고", "으며",
];
export const UNIQUE_WORDS_METHOD = "unique-words-suffix-v2" as const;
/**
 * v2: words that end like a verb, adjective or adverb (…다, …셨고, …하며, …한, …히 …) are left out (they
 * are actions, not things only I wrote about); 와/과 is not cut off a short list of nouns that end in it
 * (청기와, 사과, 결과 …); common words (우리, 그, 함께 …) are left out.
 */
export const UNIQUE_WORD_PREDICATE_ENDINGS: readonly string[] = [
  "었다", "았다", "했다", "였다", "셨다", "한다", "는다", "었고", "았고", "했고", "셨고", "하고",
  "었으며", "하며", "으며", "면서", "어서", "아서", "해서", "지만", "는데", "은데", "도록", "려고",
  "니까", "습니다", "니다", "어요", "아요", "해요", "었어", "았어", "했어", "셨어", "려", "러",
  "었던", "았던", "했던", "하던", "하는", "하게", "었", "았", "셨",
  // a plain sentence's last word (…스쳤다, …내렸다) and common modifier/adverb endings
  // (찐득한, 쏟아져, 피해, 조용히, 빠르게). A bare noun ending in these (바다) is left out too.
  "다", "한", "져", "해", "히", "게", "며", "고",
];
export const UNIQUE_WORD_STOPWORDS: readonly string[] = [
  "우리", "나", "너", "저", "그", "이", "그녀", "그들", "것", "수", "때", "곳", "날", "오늘", "어제",
  "정말", "너무", "아주", "매우", "다시", "또", "그리고", "하지만", "그래서", "그런데", "그러나",
  "함께", "같이", "모두", "조금", "조금씩", "많이", "갑자기", "같은", "어느", "한", "두", "그날", "이제", "지금", "언제나",
];
/** At most this many words are returned. */
export const UNIQUE_WORDS_MAX = 8;

const SUFFIXES_LONGEST_FIRST = [...new Set(UNIQUE_WORD_SUFFIXES)].sort((a, b) => Array.from(b).length - Array.from(a).length);
const length = (s: string) => Array.from(s).length;
const PREDICATE_LONGEST_FIRST = [...UNIQUE_WORD_PREDICATE_ENDINGS].sort((a, b) => Array.from(b).length - Array.from(a).length);
const STOPWORDS = new Set(UNIQUE_WORD_STOPWORDS);
/** v2: nouns that end in 와/과 themselves, so 와/과 is not cut off them (other 와/과 is a particle). */
const WAGWA_NOUNS = ["기와", "사과", "결과", "효과", "성과", "학과", "교과", "일과", "과자", "과일"];
/** NFC, lower case, only letters and digits (punctuation, quotes and symbols removed). */
const clean = (s: string) => s.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** The stem of one word: punctuation removed, then the longest listed suffix that leaves ≥ 1 character. */
export function wordStem(word: string): string {
  const w = clean(word);
  for (const suffix of SUFFIXES_LONGEST_FIRST) {
    if ((suffix === "와" || suffix === "과") && WAGWA_NOUNS.some((n) => w.endsWith(n))) continue; // v2: 청기와, 사과
    if (w.endsWith(suffix) && length(w) > length(suffix)) return w.slice(0, w.length - suffix.length);
  }
  return w;
}

/**
 * Words of my final text that the AI solo draft does not have ("내 글에만 있는 것"): split `mine` on
 * whitespace, take each word's stem (`wordStem`), keep stems of at least two characters that occur
 * neither in the solo text nor in the topic (substring match after the same cleaning, so "기억" is
 * found in "기억이"), in first-occurrence order, without repeats, at most `UNIQUE_WORDS_MAX`.
 * Empty when there is none (the screen hides the line).
 */
export function uniqueWords(mine: string, solo: string, topic: string): string[] {
  // Whitespace kept between words of the other texts so a stem cannot match across two words.
  const other = (s: string) => s.normalize("NFC").split(/\s+/u).map(clean).join(" ");
  const soloText = other(solo);
  const topicText = other(topic);
  const out: string[] = [];
  for (const word of mine.split(/\s+/u)) {
    const w = clean(word);
    const predicate = (x: string, min: number) =>
      PREDICATE_LONGEST_FIRST.some((e) => length(e) >= min && x.endsWith(e) && length(x) > length(e));
    const stem = wordStem(word);
    // Also after the particle is cut (도착해서는 → 도착해서), with the longer endings only so a noun
    // that ends like a one-letter ending keeps (바다를 → 바다).
    if (predicate(w, 1) || predicate(stem, 2)) continue;
    if (length(stem) < 2 || out.includes(stem) || STOPWORDS.has(stem) || STOPWORDS.has(w)) continue;
    if (soloText.includes(stem) || topicText.includes(stem)) continue;
    out.push(stem);
    if (out.length >= UNIQUE_WORDS_MAX) break;
  }
  return out;
}
