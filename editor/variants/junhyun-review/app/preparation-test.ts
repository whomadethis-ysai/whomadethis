import type { PreparationAdapter } from "./JudgePreparation";

export function judgePreparationTestAdapter(): PreparationAdapter | undefined {
  if (typeof window === "undefined") return;
  return (window as Window & { __cowriteJudgePreparationTest?: PreparationAdapter }).__cowriteJudgePreparationTest;
}
