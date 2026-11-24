"use client";

import { Button } from "@astryxdesign/core/Button";
import type { ISODateString } from "@astryxdesign/core/Calendar";
import { Card } from "@astryxdesign/core/Card";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { DateInput } from "@astryxdesign/core/DateInput";
import { Grid } from "@astryxdesign/core/Grid";
import { HStack } from "@astryxdesign/core/HStack";
import { Selector } from "@astryxdesign/core/Selector";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { useState, type FormEvent } from "react";
import { FIELDS, formatCohort, scores, type FieldKey, type Target } from "../lib/labels";
import { route } from "../lib/route";
import { Note, useDash } from "./ui";

// "All" / "automatic" as a selectable value; the query leaves the key out instead.
const ANY = "*";
const isoDate = (value: string) => (/^\d{4}-\d{2}-\d{2}$/.test(value) ? (value as ISODateString) : undefined);
// Once a filter was applied the panel stays open on the next page, like the vanilla page.
let keepOpen = false;

/** Filters and comparison cohort (the vanilla <details class="filters"> form). */
export function Filters({ target, query }: { target: Target; query: URLSearchParams }) {
  const { report, mode } = useDash();
  const keys: FieldKey[] = mode === "hosted" ? ["stratum", "area"] : (Object.keys(FIELDS) as FieldKey[]);
  const choicesFor = (key: FieldKey) => report.options[key] ?? (key === "stratum" ? report.strata : []);
  // The form submits exactly what it shows, like the vanilla <select>s: the auto-chosen cohort
  // is pinned on Apply, and a query value that is not among the choices (or a malformed date)
  // starts empty instead of staying hidden behind "전체".
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      keys.map((key) => {
        if (key === "from" || key === "through") return [key, isoDate(query.get(key) ?? "") ?? ""];
        const wanted = query.get(key) || (key === "stratum" ? (report.chosen ?? "") : "");
        return [key, choicesFor(key).includes(wanted) ? wanted : ""];
      }),
    ),
  );
  const [open, setOpen] = useState(keepOpen);
  const set = (key: string, value: string | null | undefined) =>
    setValues((old) => ({ ...old, [key]: !value || value === ANY ? "" : value }));

  const apply = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const next = new URLSearchParams();
    for (const key of keys) if (values[key]) next.set(key, values[key]);
    if (target === "detail") next.set("key", query.get("key") ?? "");
    keepOpen = true;
    const destination = target === "area" && !next.get("area") ? "coverage" : target;
    const hash = route(destination, next);
    if (window.location.hash !== hash) window.location.hash = hash;
  };

  const fields = keys.map((key) => {
    const label = FIELDS[key];
    if (key === "from" || key === "through")
      return (
        <DateInput
          key={key}
          label={label}
          value={isoDate(values[key])}
          onChange={(value) => set(key, value)}
          hasClear
          format="date"
          width="100%"
          placeholder="YYYY-MM-DD"
        />
      );
    const choices = choicesFor(key);
    const shown = (value: string) =>
      key === "stratum" ? formatCohort(value) : key === "validation" ? (report.labels[value] ?? value) : key === "mode" ? scores(value) : value;
    const current = values[key] || ANY;
    return (
      <Selector
        key={key}
        label={label}
        width="100%"
        value={choices.includes(current) ? current : ANY}
        onChange={(value) => set(key, value)}
        options={[
          { value: ANY, label: key === "stratum" ? "자동 선택" : "전체" },
          ...choices.map((value) => ({ value, label: shown(value) })),
        ]}
      />
    );
  });

  return (
    <div className="dash-no-print">
      <Card padding={3}>
        <Collapsible
          isOpen={open}
          onOpenChange={setOpen}
          trigger={<Text weight="semibold">필터와 비교 코호트</Text>}
        >
          <form onSubmit={apply} aria-label="필터와 비교 코호트">
            <VStack gap={3} paddingBlockStart={2}>
              <Grid columns={{ minWidth: 160, repeat: "fit" }} gap={3}>
                {fields}
              </Grid>
              <HStack gap={2} wrap="wrap">
                <Button type="submit" variant="primary" label="적용" />
                <Button
                  label="초기화"
                  href={route(target === "area" ? "coverage" : target, new URLSearchParams())}
                />
              </HStack>
              {mode === "hosted" ? (
                <Note>
                  공유 스냅샷에서는 비교 코호트와 연구 영역만 바꿀 수 있습니다. 다른 필터는 팀장 PC의 로컬 대시보드에서 씁니다.
                </Note>
              ) : null}
            </VStack>
          </form>
        </Collapsible>
      </Card>
    </div>
  );
}
