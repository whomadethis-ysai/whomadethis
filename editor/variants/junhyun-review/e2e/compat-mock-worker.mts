import { mockRequest } from "../../../packages/editor-sdk/src/mock";

process.on("message", async ({ id, method, path, body }: {
  id: number; method: string; path: string; body: unknown;
}) => {
  try {
    process.send?.({ id, value: await mockRequest(method, path, body) });
  } catch (error) {
    process.send?.({ id, error: error instanceof Error ? { message: error.message } : error });
  }
});
process.on("disconnect", () => process.exit(0));
