/*
 * Hash routing, same scheme as the vanilla page: #<target>?<query>. The page is one static
 * file, so a reload never asks the server for an unknown path.
 */
import { PAGES, type Target } from "./labels";

export interface Location {
  target: Target;
  query: URLSearchParams;
}

export function parseHash(hash: string): Location {
  const [target, search = ""] = hash.replace(/^#/, "").split("?");
  const known = Object.hasOwn(PAGES, target) || target === "area" || target === "detail";
  return { target: known ? (target as Target) : "coverage", query: new URLSearchParams(search) };
}

export const currentLocation = () => parseHash(typeof window === "undefined" ? "" : window.location.hash);

export function route(target: string, query: URLSearchParams = currentLocation().query) {
  return "#" + target + (query.size ? "?" + query.toString() : "");
}

export function refRoute(key: string) {
  const query = currentLocation().query;
  query.set("key", key);
  return route("detail", query);
}

export function areaRoute(id: string) {
  const query = currentLocation().query;
  query.set("area", id);
  return route("area", query);
}

/** Sidebar links keep the filters but drop the session and area picks. */
export function navRoute(target: string, query: URLSearchParams) {
  return route(target, new URLSearchParams([...query].filter(([name]) => name !== "key" && name !== "area")));
}
