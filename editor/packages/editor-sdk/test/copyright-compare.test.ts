/**
 * seungwoo-rubric-copyright results helpers (pure): registration by range, self_pct vs range,
 * words only in my text.
 */
import { describe, expect, it } from "vitest";
import { UNIQUE_WORDS_MAX, UNIQUE_WORD_SUFFIXES, rangePercent, registrationByRange, selfVsRange, uniqueWords, wordStem } from "../src/copyright-compare";

const range = (min_ratio: number, max_ratio: number) => ({ min_ratio, max_ratio });

describe("registrationByRange", () => {
  it("none when nothing can count as human, full when everything does, else partial", () => {
    expect(registrationByRange(range(0, 0))).toBe("none");
    expect(registrationByRange(range(1, 1))).toBe("full");
    expect(registrationByRange(range(0, 1))).toBe("partial");
    expect(registrationByRange(range(0, 0.01))).toBe("partial");
    expect(registrationByRange(range(0.99, 1))).toBe("partial");
    expect(registrationByRange(null)).toBeNull();
  });
});

describe("selfVsRange", () => {
  it("compares in the shown whole percents, both ends inclusive", () => {
    const r = range(0.25, 0.5);
    expect(selfVsRange(51, r)).toBe("smaller");
    expect(selfVsRange(50, r)).toBe("similar");
    expect(selfVsRange(25, r)).toBe("similar");
    expect(selfVsRange(24, r)).toBe("larger");
    expect(selfVsRange(0, range(0, 0))).toBe("similar");
    expect(selfVsRange(100, range(1, 1))).toBe("similar");
  });

  it("rounds like the screen (1/3 shows as 33%)", () => {
    expect(rangePercent(1 / 3)).toBe(33);
    expect(selfVsRange(33, range(0, 1 / 3))).toBe("similar");
    expect(selfVsRange(34, range(0, 1 / 3))).toBe("smaller");
  });

  it("null without a range or a percent", () => {
    expect(selfVsRange(50, null)).toBeNull();
    expect(selfVsRange(null, range(0, 1))).toBeNull();
    expect(selfVsRange(undefined, range(0, 1))).toBeNull();
    expect(selfVsRange(Number.NaN, range(0, 1))).toBeNull();
  });
});

describe("wordStem", () => {
  it("removes punctuation and the longest listed suffix that leaves a character", () => {
    expect(wordStem("기억이")).toBe("기억");
    expect(wordStem("\"할머니의,")).toBe("할머니");
    expect(wordStem("학교에서도")).toBe("학교");
    expect(wordStem("날이었다")).toBe("날");
    expect(wordStem("바다를")).toBe("바다");
    expect(wordStem("바다")).toBe("바"); // documented limit
    expect(wordStem("다")).toBe("다");
    expect(wordStem("…")).toBe("");
  });

  it("the suffix list has no blanks", () => {
    for (const s of UNIQUE_WORD_SUFFIXES) expect(s.trim()).toBe(s);
    expect(UNIQUE_WORD_SUFFIXES.length).toBeGreaterThan(20);
  });
});

describe("uniqueWords", () => {
  it("keeps my stems the solo text and topic do not have, first occurrence order, no repeats", () => {
    const mine = "할머니의 부엌에서 된장찌개 냄새가 났다. 할머니는 웃었다. 비 오는 날이었다.";
    const solo = "비 오는 날, 창밖으로 냄새가 번졌다.";
    expect(uniqueWords(mine, solo, "비 오는 날")).toEqual(["할머니", "부엌", "된장찌개"]);
  });

  it("drops words in the topic and one-character stems", () => {
    expect(uniqueWords("여름 방학에 바다를 봤다", "", "여름 방학")).toEqual(["바다"]);
  });

  it("matches a stem inside a longer word of the solo text, not across two words", () => {
    expect(uniqueWords("기억을 골목길에 묻었다", "오래된 기억이 남았다", "")).toEqual(["골목길"]);
    expect(uniqueWords("가나다라", "가나 다라", "")).toEqual(["가나다라"]);
  });

  it("v2: leaves out verbs, adjectives, adverbs and common words, keeps 와/과 on the noun", () => {
    // The preview session that showed 청기 · 차려 · 주셨 · 우리 with v1.
    const mine = "여름 방학이면 청기와 지붕이 있는 외갓집에 갔다. 할머니는 마당 평상에 삼계탕을 차려 주셨고, 우리는 밤마다 찌르르르 우는 벌레 소리를 들으며 잠들었다. 다음 날 아침, 찐득한 여름 볕이 평상 위를 스쳤다. 나는 토마토를 따며 웃었다.";
    const solo = "다음 날 아침, 나는 외할머니가 부르는 목소리에 눈을 뜨고, 방문틈으로 새어 들어오는 햇살을 보았다. 마당에서는 닭이 꼬꼬댁거렸고, 부엌에서 김치찌개 냄새가 풍겼다. 어제의 지루함은 온데간데없이, 나는 이 익숙한 소리와 향기에 온몸이 편안해짐을 느꼈다. 이제 진짜 여름 방학이 시작되는구나.";
    expect(uniqueWords(mine, solo, "여름 방학의 외갓집")).toEqual(["청기와", "지붕", "평상", "삼계탕", "찌르르르", "벌레", "토마토"]);
    expect(uniqueWords("우리는 함께 조용히 빠르게 걸었다", "", "")).toEqual([]);
  });

  it("returns at most eight and nothing for an empty text", () => {
    const mine = Array.from({ length: 12 }, (_, i) => `단어${i}`).join(" ");
    expect(uniqueWords(mine, "", "")).toHaveLength(UNIQUE_WORDS_MAX);
    expect(uniqueWords("", "", "")).toEqual([]);
    expect(uniqueWords("같은 글", "같은 글", "")).toEqual([]);
  });

  it("is deterministic", () => {
    const a = uniqueWords("작은 골목의 가로등", "골목", "밤");
    expect(uniqueWords("작은 골목의 가로등", "골목", "밤")).toEqual(a);
  });
});
