import { mockRequest, seedMockJudgePublication } from "../../../packages/editor-sdk/src/mock";

// This worker is private to a test, leaving the SDK's default assignment intact.
const arm = process.env.COWRITE_COMPAT_MOCK_ARM;
if (arm) Math.random = () => arm === "A" ? 0.1 : 0.9;

process.on("message", async ({ id, method, path, body }: {
  id: number; method: string; path: string; body: unknown;
}) => {
  try {
    if (method === "SEED_JUDGE_FIXTURE") {
      seedMockJudgePublication(path, body as "complete" | "partial");
      process.send?.({ id, value: null });
    } else {
      process.send?.({ id, value: await mockRequest(method, path, body) });
    }
  } catch (error) {
    process.send?.({ id, error: error instanceof Error ? { message: error.message } : error });
  }
});
process.on("disconnect", () => process.exit(0));
