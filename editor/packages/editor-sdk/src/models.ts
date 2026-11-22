/**
 * Pilot-only model picker (contract 2.6.0; cost mark 2.7.0). The server lists the models a request may name
 * (GET /models); with an empty list the picker is off and AI requests are exactly as before.
 * The choice is a per-browser convenience (localStorage "cowrite.model"); what was actually
 * used is recorded by the server per request.
 */
import { api } from "./api";
import type { ModelList, ModelOption } from "./types";

export const MODEL_KEY = "cowrite.model";
export const MODELS_OFF: ModelList = { models: [], default: null };

const isOption = (m: unknown): m is ModelOption =>
  !!m &&
  typeof m === "object" &&
  ["id", "label", "provider", "region"].every((k) => typeof (m as Record<string, unknown>)[k] === "string");

/** The server's model list; any failure (old server, network, odd shape) means "off". */
export async function loadModels(): Promise<ModelList> {
  try {
    const list = await api.listModels();
    const models = Array.isArray(list?.models)
      ? list.models.filter(isOption).map((m) => ({ ...m, expensive: m.expensive === true }))
      : [];
    if (!models.length) return MODELS_OFF;
    const def = typeof list.default === "string" && models.some((m) => m.id === list.default) ? list.default : null;
    return { models, default: def };
  } catch {
    return MODELS_OFF;
  }
}

export function storedModel(): string | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage.getItem(MODEL_KEY);
  } catch {
    return null;
  }
}

export function storeModel(id: string): void {
  try {
    if (typeof window !== "undefined") window.localStorage.setItem(MODEL_KEY, id);
  } catch {
    /* private mode or full storage: the choice just is not remembered */
  }
}

/** The stored choice if the server still offers it, else the server default, else the first model. */
export function initialModel(list: ModelList, stored: string | null): string | null {
  const has = (id: string | null): id is string => id !== null && list.models.some((m) => m.id === id);
  if (has(stored)) return stored;
  if (has(list.default)) return list.default;
  return list.models[0]?.id ?? null;
}

/** The model after `current` in list order, wrapping around (the first one if `current` is unknown). */
export function nextModelId(models: ModelOption[], current: string | null): string | null {
  if (!models.length) return null;
  const i = models.findIndex((m) => m.id === current);
  return models[(i + 1) % models.length]!.id;
}

/** Adds `model` to an AI request body only when the picker is on (models offered and one chosen). */
export function withModel<T extends object>(body: T, models: ModelOption[], model: string | null): T & { model?: string } {
  return models.length && model !== null ? { ...body, model } : body;
}

/** "서울" / "미국 동부" for the regions in the catalog, the region code otherwise. */
export function regionLabel(region: string): string {
  return region === "ap-northeast-2" ? "서울" : region === "us-east-1" ? "미국 동부" : region;
}

/**
 * The model this session's writer chose, for a request made after writing (a `phase: review`
 * button such as rubric-copyright's AI solo draft): the model of the last writing-phase AI request
 * of the session if the server still offers it, else the picker's current choice in this browser
 * (`initialModel`). null when the picker is off (no model is named, the server default answers,
 * exactly as before). What was used is recorded by the server per request (`model_choice`).
 */
export async function sessionModel(sid: string): Promise<string | null> {
  const list = await loadModels();
  if (!list.models.length) return null;
  const offered = (id: string | null | undefined): id is string => !!id && list.models.some((m) => m.id === id);
  let records: Awaited<ReturnType<typeof api.listAI>> = [];
  try {
    records = await api.listAI(sid);
  } catch {
    /* no history: the picker's choice */
  }
  const used = records.filter((r) => r.phase !== "review" && offered(r.model_id)).at(-1)?.model_id;
  return offered(used) ? used : initialModel(list, storedModel());
}
