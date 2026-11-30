// M6 real-size synthetic plan (B6 Judge measurement): a deterministic, seeded generator.
//
//   node --import tsx scripts/m6-real-size.mts <out.json>
//   (the committed plan is ../server/backend/scripts/m6/real-size-plan.json; cwd = <repo>/editor)
//
// The plan holds 5 sessions written as real editing: 3–5 paragraphs, 400–700 characters with the
// local mock's AI text (the SDK splits them into 3–5 Chapters), 150–300
// human_input events in typing bursts (client ts gaps below and above 3 s, a few typos deleted
// again), and 8–15 AI requests (continue with 5 candidates and selection; accepted with a chosen
// candidate, dismissed, stale, a few edited after the accept, and a last one left pending). One
// session is scaled toward the largest packet. Nothing here depends on AI response text: every
// position is computed by the replayer from its own document model, so the same plan runs through
// the local mock AI (server/backend/tests/judge_b6_sessions.make_from_plan) and through the study
// model (m6-client.mts create --profile real-size), where B6 sizes are only approximate.
//
// Every text is the fixed synthetic Korean below; no participant data. The output carries no time
// or machine value, so two runs give the same bytes.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const PLAN_SCHEMA = "m6-real-size-plan-v1";
const SEED = 20261129;

// --- fixed synthetic Korean text (no participant data) -----------------------------------------

interface SessionSpec {
  id: string;
  topic: string;
  /** Paragraphs of sentences, typed in order. Paragraph breaks are not counted (SPEC 7.1). */
  texts: string[][];
  /** AI requests (8–15); the last one is left pending when `pending_last`. */
  ai: number;
  selection: number;
  /** Probability of a typo after a typing event (typed, then deleted again). */
  typo: number;
  pending_last: boolean;
  /** Accepted continues whose AI text is partly deleted again (edited after accept). */
  edits: number;
  /** < 1 moves requests toward the end of the text (longer contexts, a larger packet). */
  late?: number;
  /** Share of continue requests accepted (default 0.5); the rest are dismissed or go stale. */
  accept?: number;
  /** Typing events per burst, inclusive (default 3–9). Shorter bursts give more timeline groups. */
  burst?: [number, number];
}

const SESSIONS: SessionSpec[] = [
  {
    id: "R1", topic: "M6 실제 크기 합성 1: 자전거를 처음 배운 날", ai: 9, selection: 2, typo: 0.14, pending_last: false, edits: 1,
    texts: [
      [
        "초등학교 삼 학년 여름에 나는 처음으로 두발자전거를 배웠다.",
        "아버지는 뒤에서 안장을 잡아 주겠다고 약속하고 골목 끝까지 함께 달렸다.",
        "나는 넘어질까 봐 핸들만 꽉 쥐고 앞을 제대로 보지 못했다.",
        "바퀴가 흔들릴 때마다 나는 뒤를 돌아보며 아버지를 불렀다.",
      ],
      [
        "몇 번이나 화단에 부딪히고 무릎에 상처가 났지만 이상하게 그만두고 싶지는 않았다.",
        "해가 질 무렵 돌아보니 아버지는 이미 저만치 뒤에 서서 손을 흔들고 있었다.",
        "혼자 달리고 있었다는 사실을 알았을 때 나는 놀라서 그만 페달을 멈추었다.",
        "아버지의 손이 떨어진 줄도 모르고 나는 골목을 두 바퀴나 더 돌았던 것이다.",
      ],
      [
        "그날 이후 나는 무언가를 배울 때 누군가 뒤에 있다고 믿는 힘을 떠올린다.",
        "지금은 내가 조카의 자전거 안장을 잡아 주며 같은 약속을 한다.",
      ],
    ],
  },
  {
    id: "R2", topic: "M6 실제 크기 합성 2: 할머니 댁 마당의 감나무", ai: 11, selection: 3, typo: 0.11, pending_last: true, edits: 1,
    texts: [
      [
        "할머니 댁 마당 한가운데에는 나보다 나이가 많은 감나무가 서 있었다.",
        "가을이 되면 가지마다 주황색 감이 매달려 마당 전체가 환해졌다.",
        "나는 방학마다 그 나무 아래 평상에서 낮잠을 자곤 했다.",
      ],
      [
        "할머니는 긴 장대 끝에 망을 달아 높은 가지의 감을 하나씩 따셨다.",
        "까치가 먹을 감 몇 개는 꼭 남겨 두어야 한다고 늘 말씀하셨다.",
        "어린 나는 그 이유를 몰라 아까운 감을 왜 남기느냐고 투덜거렸다.",
      ],
      [
        "겨울이 오면 처마 밑에 곶감이 줄지어 걸려 바람에 천천히 말라 갔다.",
        "할머니는 손주들이 올 날짜를 세며 곶감을 하나씩 뒤집어 놓으셨다.",
        "그 곶감은 지금까지 먹어 본 어떤 간식보다 달았다.",
      ],
      [
        "몇 해 전 할머니 댁이 팔리면서 감나무도 다른 사람의 것이 되었다.",
        "그래도 가을 하늘을 보면 까치밥으로 남겨 둔 감 몇 개가 먼저 떠오른다.",
        "이제는 나눌 것을 남겨 두라던 할머니의 말을 조금은 이해하게 되었다.",
      ],
    ],
  },
  {
    id: "R3", topic: "M6 실제 크기 합성 3: 첫 아르바이트를 한 빵집", ai: 9, selection: 2, typo: 0.08, pending_last: false, edits: 2,
    texts: [
      [
        "대학교 일 학년 겨울 방학에 나는 동네 빵집에서 처음으로 아르바이트를 했다.",
        "새벽 여섯 시에 가게 문을 열면 오븐에서 나온 빵 냄새가 골목까지 퍼졌다.",
        "사장님은 첫날 내게 진열대를 닦는 일부터 천천히 가르쳐 주셨다.",
      ],
      [
        "손님이 몰리는 아침에는 계산대 앞 줄이 문밖까지 길게 늘어섰다.",
        "나는 거스름돈을 틀릴까 봐 동전을 몇 번씩 다시 세곤 했다.",
        "어느 날은 단골 할아버지가 천천히 해도 된다며 웃어 주셨다.",
      ],
      [
        "가게 문을 닫을 무렵 남은 빵은 근처 보육원에 가져다주었다.",
        "상자를 들고 언덕을 오르는 길은 힘들었지만 마음은 가벼웠다.",
        "아이들이 좋아하는 빵을 기억해 두었다가 따로 챙기기도 했다.",
      ],
      [
        "방학이 끝나고 그만두는 날 사장님은 작은 케이크를 구워 주셨다.",
        "지금도 새벽 빵 냄새를 맡으면 그 겨울의 부지런한 아침이 떠오른다.",
      ],
    ],
  },
  {
    id: "R4", topic: "M6 실제 크기 합성 4: 비 오는 날의 버스 정류장", ai: 12, selection: 3, typo: 0.12, pending_last: true, edits: 1, late: 1.6, burst: [4, 12],
    texts: [
      [
        "고등학교 시절 우리 집 앞 버스 정류장에는 지붕이 반쯤 깨진 쉼터가 있었다.",
        "비가 오는 날이면 사람들은 좁은 지붕 아래에 어깨를 붙이고 서 있었다.",
        "나는 늘 맨 끝자리에 서서 빗방울이 떨어지는 소리를 들었다.",
      ],
      [
        "어느 장마철 아침 처음 보는 아주머니가 내게 우산 한쪽을 내밀었다.",
        "버스가 올 때까지 우리는 아무 말 없이 같은 우산을 함께 썼다.",
        "버스에 오르며 고맙다고 말하자 아주머니는 그저 고개를 끄덕였다.",
      ],
      [
        "그 뒤로 나는 비 오는 날마다 그 아주머니를 다시 찾아보았다.",
        "끝내 다시 만나지는 못했지만 그 우산의 무게는 오래 기억에 남았다.",
        "작은 친절이 하루를 바꿀 수 있다는 것을 그때 처음 알았다.",
      ],
      [
        "대학에 가서도 나는 가방에 접이식 우산을 하나 더 넣고 다녔다.",
        "정류장에서 비를 맞는 사람을 보면 망설이다가도 우산을 건넸다.",
        "작은 우산 하나가 누군가의 하루를 지킬 수 있다고 믿었기 때문이다.",
      ],
      [
        "지금 그 정류장에는 새 쉼터가 생겨 아무도 비를 맞지 않는다.",
        "그래도 나는 비가 오면 우산 한쪽을 비워 두는 버릇을 버리지 못했다.",
      ],
    ],
  },
  {
    // Scaled toward the largest packet: the most text, events and AI requests.
    id: "R5", topic: "M6 실제 크기 합성 5: 동아리에서 만든 작은 연극", ai: 15, selection: 4, typo: 0.11, pending_last: true, edits: 2, late: 0.6, accept: 0.3, burst: [1, 3],
    texts: [
      [
        "대학 이 학년 봄에 나는 친구의 권유로 연극 동아리에 들어갔다.",
        "무대에 서 본 적이 한 번도 없어서 첫 연습 날에는 목소리가 떨렸다.",
        "선배는 대사를 외우기보다 상대의 말을 먼저 들어 보라고 했다.",
      ],
      [
        "우리는 학교 근처 시장 사람들의 이야기를 모아 짧은 연극을 만들기로 했다.",
        "주말마다 시장에 나가 상인들에게 가게를 연 이유와 힘든 날을 물었다.",
        "처음에는 귀찮아하던 분들도 몇 번 찾아가자 차를 내어 주셨다.",
      ],
      [
        "대본은 열 번도 넘게 고쳐 쓰였고 결말은 공연 일주일 전에야 정해졌다.",
        "나는 생선 가게 사장님 역할을 맡아 앞치마를 두르고 연습했다.",
        "말투를 흉내 내려고 녹음한 인터뷰를 밤마다 다시 들었다.",
      ],
      [
        "공연 날 객석 맨 앞줄에 실제 상인 몇 분이 나란히 앉아 계셨다.",
        "내 대사에 생선 가게 사장님이 크게 웃으시는 소리가 들렸다.",
        "그 웃음 덕분에 나는 마지막 장면까지 떨지 않고 연기할 수 있었다.",
      ],
      [
        "공연이 끝난 뒤 사장님은 무대 뒤로 와서 고생했다며 손을 잡아 주셨다.",
        "그 손의 온기 덕분에 나는 다음 공연에도 꼭 서겠다고 약속했다.",
        "그날 나는 이야기를 듣는 일이 곧 무대를 만드는 일이라는 것을 배웠다.",
      ],
    ],
  },
];

// Syllables a fast typist hits by mistake (typed, then deleted in the next event).
const TYPOS = ["ㅇ", "는", "가", "을", "ㄱ", "에", "고", "한"];

// --- seeded generator --------------------------------------------------------------------------

/** mulberry32: small, fast and the same in every JS engine. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Action =
  | { op: "type"; text: string; gap: number; para?: true; typo?: true }
  | { op: "delete"; n: number; gap: number }
  | {
      op: "ai";
      kind: "continue" | "selection";
      /** What the writer does with the answer. pending: nothing (only the session's last request). */
      then: "accept" | "reject" | "stale" | "pending";
      gap: number;
      /** continue + accept: the chosen candidate (clipped to the candidates returned). */
      candidate?: number;
      /** continue + accept: AI characters deleted again right after the accept (edited). */
      edit?: number;
      /** selection: the characters selected at the end of the paragraph (clipped to it). */
      chars?: number;
    };

export interface PlanSession {
  id: string;
  topic: string;
  paragraphs: number;
  human_chars: number;
  events: number;
  ai_requests: number;
  actions: Action[];
}

const round1 = (n: number) => Math.round(n * 10) / 10;

function generate(spec: SessionSpec, index: number): PlanSession {
  const random = rng(SEED + index * 7919);
  const between = (lo: number, hi: number) => lo + (hi - lo) * random();
  const pick = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)];

  // Sentence boundaries where an AI request goes (several may share one boundary).
  const sentences = spec.texts.flatMap((para, p) => para.map((_, s) => ({ p, s })));
  const requests = spec.ai - (spec.pending_last ? 1 : 0);
  const slots = new Map<number, number>();
  for (let i = 0; i < requests; i++) {
    const at = 1 + Math.floor(random() ** (spec.late ?? 1) * (sentences.length - 1)); // never before the first sentence
    slots.set(at, (slots.get(at) ?? 0) + 1);
  }
  // Which requests are selection, which accepts get edited.
  const order = Array.from({ length: requests }, (_, i) => i);
  const shuffled = [...order].sort(() => random() - 0.5);
  const selections = new Set(shuffled.slice(0, spec.selection));

  const actions: Action[] = [];
  let burst = 0;
  const [burstMin, burstMax] = spec.burst ?? [3, 9];
  const nextBurst = () => burstMin + Math.floor(random() * (burstMax - burstMin + 1));
  let burstLength = nextBurst();
  let humanChars = 0;
  let requestIndex = 0;
  let editsLeft = spec.edits;
  let lastSentenceChars = 0;
  const typing = (text: string, para: boolean, typo = false) => {
    let gap: number;
    if (para) gap = between(15, 40);
    else if (burst >= burstLength) {
      gap = between(3.5, 14);
      burst = 0;
      burstLength = nextBurst();
    } else gap = between(0.3, 2.4);
    burst++;
    actions.push({ op: "type", text, gap: round1(gap), ...(para ? { para: true as const } : {}), ...(typo ? { typo: true as const } : {}) });
  };
  const ask = (selection: boolean) => {
    const gap = round1(between(4, 12));
    burst = 0;
    if (selection) {
      actions.push({ op: "ai", kind: "selection", then: random() < 0.6 ? "accept" : "reject", gap, chars: lastSentenceChars });
      return;
    }
    const roll = random();
    const accept = spec.accept ?? 0.5;
    if (roll < accept) {
      const edit = editsLeft > 0 && random() < 0.6 ? 2 + Math.floor(random() * 5) : 0;
      if (edit) editsLeft--;
      actions.push({ op: "ai", kind: "continue", then: "accept", gap, candidate: Math.floor(random() * 5), ...(edit ? { edit } : {}) });
    } else if (roll < accept + (1 - accept) * 0.7) actions.push({ op: "ai", kind: "continue", then: "reject", gap });
    else actions.push({ op: "ai", kind: "continue", then: "stale", gap });
  };

  sentences.forEach(({ p, s }, at) => {
    for (let k = 0; k < (slots.get(at) ?? 0); k++) ask(selections.has(requestIndex++));
    const sentence = (s === 0 ? "" : " ") + spec.texts[p][s];
    const chars = [...sentence];
    let i = 0;
    while (i < chars.length) {
      const size = pick([1, 2, 2, 2, 3, 3, 3, 4]);
      const piece = chars.slice(i, i + size).join("");
      typing(piece, p > 0 && s === 0 && i === 0);
      i += size;
      if (i < chars.length && random() < spec.typo) {
        const typo = pick(TYPOS);
        typing(typo, false, true);
        actions.push({ op: "delete", n: [...typo].length, gap: round1(between(0.3, 1.2)) });
        burst++;
      }
    }
    humanChars += chars.length;
    lastSentenceChars = [...spec.texts[p][s]].length;
  });
  // Leftover edits go to the last accepted continue without one.
  for (let i = actions.length - 1; i >= 0 && editsLeft > 0; i--) {
    const a = actions[i];
    if (a.op === "ai" && a.kind === "continue" && a.then === "accept" && !a.edit) {
      a.edit = 3;
      editsLeft--;
    }
  }
  if (spec.pending_last) actions.push({ op: "ai", kind: "continue", then: "pending", gap: round1(between(4, 12)) });

  const events = actions.filter(a => a.op !== "ai").length;
  const ai = actions.filter(a => a.op === "ai").length;
  return { id: spec.id, topic: spec.topic, paragraphs: spec.texts.length, human_chars: humanChars, events, ai_requests: ai, actions };
}

export function makePlan() {
  return {
    schema: PLAN_SCHEMA,
    generator: "editor/scripts/m6-real-size.mts",
    seed: SEED,
    note: "합성 측정용 글입니다. 실제 참가자의 글이 아닙니다.",
    sessions: SESSIONS.map(generate),
  };
}

/** One action per line, so a diff of the plan stays readable. */
export function encodePlan(plan: ReturnType<typeof makePlan>): string {
  const head = { ...plan, sessions: undefined };
  const lines = [
    "{",
    ...Object.entries(head).filter(([, v]) => v !== undefined).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`),
    '  "sessions": [',
    plan.sessions.map(s => {
      const { actions, ...rest } = s;
      return [
        "    {",
        ...Object.entries(rest).map(([k, v]) => `      ${JSON.stringify(k)}: ${JSON.stringify(v)},`),
        '      "actions": [',
        actions.map(a => `        ${JSON.stringify(a)}`).join(",\n"),
        "      ]",
        "    }",
      ].join("\n");
    }).join(",\n"),
    "  ]",
    "}",
  ];
  return lines.join("\n") + "\n";
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = process.argv[2];
  if (!out) {
    console.error("usage: node --import tsx scripts/m6-real-size.mts <out.json>");
    process.exit(2);
  }
  const plan = makePlan();
  for (const s of plan.sessions) {
    if (s.events < 150 || s.events > 300) throw Error(`${s.id}: ${s.events} typing events is outside 150–300`);
    if (s.ai_requests < 8 || s.ai_requests > 15) throw Error(`${s.id}: ${s.ai_requests} AI requests is outside 8–15`);
    if (s.paragraphs < 3 || s.paragraphs > 5) throw Error(`${s.id}: ${s.paragraphs} paragraphs is outside 3–5`);
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, encodePlan(plan));
  for (const s of plan.sessions) {
    console.log(`${s.id}  paragraphs=${s.paragraphs}  human_chars=${s.human_chars}  events=${s.events}  ai=${s.ai_requests}`);
  }
}
