import { fork } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { publicButtonsJson } from "@whomade/editor-sdk/build";
import { SEED_QUESTION } from "../../../packages/editor-sdk/src/adoption";

/** The fetch client uses the SDK Mock in an isolated process, so page reloads keep the same sessions. */
export async function startCompatMock(judgeArm?: "A" | "B") {
  // The SDK loads ESM dependencies. Run it through the workspace's tsx loader, outside Playwright's transform.
  const worker = fork(join(__dirname, "compat-mock-worker.mts"), {
    execArgv: ["--import", "tsx"],
    env: { ...process.env, NEXT_PUBLIC_BUTTONS: publicButtonsJson(),
      ...(judgeArm ? { COWRITE_COMPAT_MOCK_ARM: judgeArm, NEXT_PUBLIC_JUDGE_DISCLOSURE: "1" } : {}) },
  });
  await once(worker, "spawn");
  let nextId = 0;
  function mockRequest(method: string, path: string, body: unknown): Promise<unknown> {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      function cleanup() {
        worker.off("message", receive);
        worker.off("exit", exited);
      }
      function receive(message: {id?: number; value?: unknown; error?: unknown}) {
        if (message.id !== id) return;
        cleanup();
        if (message.error) reject(message.error);
        else resolve(message.value);
      }
      function exited(code: number | null, signal: NodeJS.Signals | null) {
        cleanup();
        reject(new Error(`The test Mock process exited before responding (code ${code}, signal ${signal}).`));
      }
      worker.on("message", receive);
      worker.once("exit", exited);
      worker.send({id, method, path, body}, error => {
        if (!error) return;
        cleanup();
        reject(error);
      });
    });
  }
  return {
    request: mockRequest,
    seedJudgePublication(sessionId: string, outcome: "complete" | "partial") {
      return mockRequest("SEED_JUDGE_FIXTURE", sessionId, outcome);
    },
    async close() {
      if (!worker.connected) return;
      const exited = once(worker, "exit");
      worker.disconnect();
      await exited;
    },
  };
}

export async function installCompatMock(
  page: Page,
  mock: Awaited<ReturnType<typeof startCompatMock>>,
  expectFailure?: (url: string, status: 503) => void,
) {
  const prefix = "/__e2e/api/v1";
  let nextFailure: string | undefined;
  let creation: Record<string, unknown> | undefined;
  await page.route(`http://localhost:{3003,3004}${prefix}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.slice(prefix.length);
    const method = req.method();
    try {
      if (method === "POST" && nextFailure && path.endsWith(nextFailure)) {
        nextFailure = undefined;
        expectFailure?.(url.href, 503);
        await route.fulfill({ status: 503, json: { error: { code: "retry_later" } } });
        return;
      }
      const body = req.postDataJSON();
      if (method === "POST" && path === "/sessions") creation = body;
      const json = await mock.request(method, path + url.search, body);
      await route.fulfill({ json });
    } catch (error) {
      const response = error as {status?: number; code?: string; details?: unknown};
      if (response.status === undefined) throw error;
      await route.fulfill({ status: response.status, json: { error: response } });
    }
  });
  return {
    failNext(path: string) { nextFailure = path; },
    get creation() { return creation; },
    async seed(protocol?: "keyword-adoption-v1" | "keyword-adoption-v2") {
      const result = await mock.request("POST", "/sessions", {
        variant: "junhyun-review",
        topic: protocol ?? "이전 인간 초안",
        review_enabled: true,
        ...(protocol ? {
          keyword_seed: { protocol, question: SEED_QUESTION, keywords: ["바다"], intent: "여행을 돌아봅니다." },
          ...(protocol === "keyword-adoption-v2" ? { submit_min_chars: 180 } : {}),
        } : {}),
      }) as { session_id: string };
      return result.session_id;
    },
  };
}
