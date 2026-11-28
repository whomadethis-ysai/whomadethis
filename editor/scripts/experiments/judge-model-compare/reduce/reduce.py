"""Experimental packet reductions (#106). Deterministic, no LLM. Never invents text: every string kept is a
verbatim substring of the original evidence text, so a quote valid in the reduced packet is valid in the full one."""
import json, hashlib, sys, os
CTX = 40
def canon(o): return json.dumps(o, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
def sha(s): return hashlib.sha256(s.encode()).hexdigest()
def diff_window(a, b):
    i = 0
    while i < min(len(a), len(b)) and a[i] == b[i]: i += 1
    j = 0
    while j < min(len(a), len(b)) - i and a[-1-j] == b[-1-j]: j += 1
    s = max(0, i - CTX)
    return a[s:len(a)-j+min(CTX, j)], b[s:len(b)-j+min(CTX, j)]
def compact_steps(steps):
    out = []
    for st in steps:
        if st.get("stepType") == "replace":
            nodes = (st.get("slice") or {}).get("content") or []
            text = "".join(n.get("text", "") for n in nodes if isinstance(n, dict))
            prov = next((m.get("attrs") for n in nodes if isinstance(n, dict) for m in n.get("marks", []) if m.get("type") == "prov"), None)
            d = {"op": "replace", "from": st.get("from"), "to": st.get("to")}
            if text: d["insert"] = text
            if any(isinstance(n, dict) and n.get("type") not in (None, "text") for n in nodes): d["structure"] = True
            if prov: d.update({k: v for k, v in prov.items() if v not in (None, False)})
            out.append(d)
        else:
            out.append({k: v for k, v in st.items() if k in ("stepType", "from", "to", "mark")})
    return out
def compact_event(text):
    d = json.loads(text); src = d.get("source", {})
    o = {"event": src.get("event_id"), "type": src.get("type"), "chapter_ids": d.get("chapter_ids"),
         "inserted_survives": d.get("inserted_survives"), "reason": d.get("reason")}
    pl = dict(src.get("payload") or {})
    if "steps" in pl: pl["steps"] = compact_steps(pl["steps"])
    if pl: o["payload"] = pl
    if "text_before" in d:
        o["changed_before"], o["changed_after"] = diff_window(d["text_before"] or "", d["text_after"] or "")
    return canon(o)
def variant(p, name):
    ev = p["evidence"]
    if name in ("scope", "scope_compact"):
        ev = [e for e in ev if not (e["kind"] == "event" and e["level"] == "unattributed")]
    if name in ("compact", "scope_compact"):
        ev = [{**e, "text": compact_event(e["text"])} if e["kind"] == "event" else e for e in ev]
    ev = [{**e, "excerpt_sha256": sha(e["text"])} for e in ev]
    body = {k: v for k, v in p.items() if k != "packet_sha256"}; body["evidence"] = ev
    body["schema"] = f"chapter-judge-packet-v1+{name}"
    return {**body, "packet_sha256": sha(canon(body))}
if __name__ == "__main__":
    R = sys.argv[1]
    P = json.load(open(f"{R}/kimi3/packets.json"))["packets"]
    for name in ("scope", "compact", "scope_compact"):
        out = []
        for p in P:
            v = variant(p["packet"], name); pj = canon(v)
            out.append({"unit_id": p["unit_id"], "sid": p["sid"], "packet": v, "packet_json": pj, "packet_bytes": len(pj.encode())})
        os.makedirs(f"{R}/reduce/{name}", exist_ok=True)
        json.dump({"variant": name, "packets": out}, open(f"{R}/reduce/{name}/packets.json", "w"))
