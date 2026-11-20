/**
 * SDK side of the version check (server tests/test_spec_sync.py): an editor-only change to
 * CONTRACT_VERSION must also change the server's config.py and the root AGENTS.md.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CONTRACT_VERSION } from "../src/api";

const read = (rel: string) => readFileSync(new URL(`../../../../${rel}`, import.meta.url), "utf8");

describe("CONTRACT_VERSION sync", () => {
  it("matches server/backend/app/config.py and the root AGENTS.md", () => {
    expect(CONTRACT_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    const server = [...read("server/backend/app/config.py").matchAll(/^CONTRACT_VERSION = "([^"]+)"$/gm)];
    expect(server.map((m) => m[1])).toEqual([CONTRACT_VERSION]);
    const agents = [...read("AGENTS.md").matchAll(/계약 버전 (\S+)\(`CONTRACT_VERSION`\)/g)];
    expect(agents.map((m) => m[1])).toEqual([CONTRACT_VERSION]);
  });
});
