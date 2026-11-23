import type { Page } from "@playwright/test";

export function watchBrowserErrors(page: Page) {
  const errors: string[] = [];
  const injected = new Map<string, number>();
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() !== "error") return;
    const url = message.location().url;
    const text = message.text();
    const http = /^Failed to load resource: the server responded with a status of (\d{3})\b/.exec(text)?.[1];
    if (http === "404" && /\/favicon\.ico(?:\?.*)?$/.test(url)) return;
    const key = `${url} ${http}`;
    const expected = injected.get(key) ?? 0;
    if (expected > 0) {
      injected.set(key, expected - 1);
      return;
    }
    errors.push(`${url} ${text}`);
  });
  return {
    errors,
    expectInjectedError(url: string, status: 409 | 503) {
      const key = `${url} ${status}`;
      injected.set(key, (injected.get(key) ?? 0) + 1);
    },
  };
}
