import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/api";
import { login } from "../src/session";

afterEach(() => vi.unstubAllGlobals());

function stubFetch() {
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    // Like the browser: a non-ISO-8859-1 header value throws before any request.
    const auth = (init?.headers as Record<string, string>)?.Authorization ?? "";
    if (/[^\x00-\xff]/.test(auth)) throw new TypeError("Failed to execute 'fetch': invalid header value");
    return new Response(JSON.stringify({ member_id: "member1" }), { status: 200 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("login token check", () => {
  it.each([["토큰"], ["dev-member1ㅇ"], ["dev member1"], ["   "], [""]])(
    "refuses %j as a wrong token (401), without a request",
    async (token) => {
      const fetch = stubFetch();
      const err = await login(token).catch((e) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(401);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("trims spaces and logs in with a valid token", async () => {
    const fetch = stubFetch();
    await expect(login("  dev-member1\n")).resolves.toEqual({ memberId: "member1" });
    const init = fetch.mock.calls[0]![1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer dev-member1");
  });
});
