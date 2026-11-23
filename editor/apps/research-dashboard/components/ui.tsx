"use client";

import { Badge, type BadgeProps } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Card } from "@astryxdesign/core/Card";
import { Grid } from "@astryxdesign/core/Grid";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Link } from "@astryxdesign/core/Link";
import { List, ListItem } from "@astryxdesign/core/List";
import { MetadataList, MetadataListItem } from "@astryxdesign/core/MetadataList";
import { Table, proportional, type TableColumn } from "@astryxdesign/core/Table";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { createContext, useContext, type ReactNode } from "react";
import type { Mode } from "../lib/data";
import type { Report, Status } from "../lib/types";

/*
 * Pieces every view shares, mapped from the vanilla page's helpers:
 *   stats() → Stats (Grid of Cards), badge() → StatusBadge (Badge), dl() → Facts (MetadataList),
 *   list() → Bullets (List), table() → DataTable (Table), .notice → Notice (Banner),
 *   .panel → Panel (Card + Heading), p(text,"note") → Note (Text supporting).
 */

/** The current report and mode, read by the views without passing them through every level. */
export const DashContext = createContext<{ report: Report; mode: Mode } | null>(null);
export function useDash() {
  const value = useContext(DashContext);
  if (!value) throw Error("DashContext missing");
  return value;
}

type BadgeVariant = NonNullable<BadgeProps["variant"]>;
const STATE_VARIANT: Partial<Record<Status, BadgeVariant>> = {
  AVAILABLE: "green",
  PARTIAL: "orange",
  DESIGN_PENDING: "orange",
  APPROVAL_PENDING: "orange",
  INSUFFICIENT_SAMPLE: "orange",
  VALIDATION_FAILED: "red",
};

/** Status badge: the registry label (or `text`), coloured by state like the vanilla badges. */
export function StatusBadge({ status, text }: { status: Status | string; text?: string }) {
  const { report } = useDash();
  return (
    <Badge
      data-state={status}
      variant={STATE_VARIANT[status as Status] ?? "neutral"}
      label={text ?? report.labels[status] ?? status}
    />
  );
}

export function Badges({ children }: { children: ReactNode }) {
  return (
    <HStack gap={1} wrap="wrap" align="center">
      {children}
    </HStack>
  );
}

/** Research area id (R01, T1) shown before an area's name. */
export function AreaId({ id }: { id: string }) {
  return <Badge variant="teal" label={id} />;
}

export function Note({ children }: { children: ReactNode }) {
  return (
    <Text as="p" type="supporting" color="secondary">
      {children}
    </Text>
  );
}

export function Para({ children, weight }: { children: ReactNode; weight?: "semibold" }) {
  return (
    <Text as="p" weight={weight}>
      {children}
    </Text>
  );
}

/** KPI tiles: a big number over its label. */
export function Stats({ entries }: { entries: [string, number | string][] }) {
  return (
    <Grid columns={{ minWidth: 130, repeat: "fit" }} gap={3} role="list" aria-label="요약 수치">
      {entries.map(([label, value]) => (
        <Card key={label} padding={3} role="listitem">
          <VStack gap={0.5}>
            <Text size="3xl" weight="bold" hasTabularNumbers>
              {String(value)}
            </Text>
            <Text type="supporting" color="secondary">
              {label}
            </Text>
          </VStack>
        </Card>
      ))}
    </Grid>
  );
}

/** Key–value facts (the vanilla <dl class="compact">). */
export function Facts({ entries }: { entries: [string, ReactNode][] }) {
  return (
    // The label column narrows with the card (about 90px on a phone, 150px on a wide card).
    <MetadataList label={{ position: "start", width: "clamp(72px, 28%, 150px)" }}>
      {entries.map(([label, value]) => (
        <MetadataListItem key={label} label={label}>
          {value === null || value === undefined || value === "" ? "—" : value}
        </MetadataListItem>
      ))}
    </MetadataList>
  );
}

export function Bullets({ items }: { items: ReactNode[] }) {
  return (
    <List listStyle="disc" density="compact">
      {items.map((item, i) => (
        // A string label is cut to one line; a node label wraps, like the vanilla <li>.
        <ListItem key={i} label={<Text>{item}</Text>} />
      ))}
    </List>
  );
}

interface Row extends Record<string, unknown> {
  id: string;
  cells: ReactNode[];
}

/** Free text (reasons, evidence, observations): a large floor, so a phone scrolls sideways instead of squeezing it. */
export const WIDE = 240;
/** A status badge such as "일부 분석 가능" fits without being cut. */
export const BADGE = 124;

// Header cells never wrap (Astryx truncates them), so a column is at least as wide as its header:
// Hangul about 13.5px a glyph and other characters about 7.5px at the compact size, plus padding.
const headerWidth = (header: string) =>
  Math.ceil([...header].reduce((sum, ch) => sum + (/[\u3131-\uD79D]/.test(ch) ? 13.5 : 7.5), 0) + 24);

/**
 * Plain data table; it scrolls sideways inside its box on narrow screens. `cols` gives a column
 * (by index) a floor in px; any column is at least as wide as its header. Astryx sizes
 * proportional columns as shares of the table and grows the table until every share meets its
 * floor, so each column's share is its floor: the narrowest table is exactly the sum of the
 * floors, and spare width goes mostly to the wide (free-text) columns.
 */
export function DataTable({
  label,
  headers,
  rows,
  cols = {},
}: {
  label: string;
  headers: string[];
  rows: ReactNode[][];
  cols?: Partial<Record<number, number>>;
}) {
  const columns = headers.map((header, i): TableColumn<Row> => {
    const floor = Math.max(72, headerWidth(header), cols[i] ?? 0);
    return {
      key: "c" + i,
      header,
      width: proportional(floor, { minWidth: floor }),
      renderCell: (row) => {
        const cell = row.cells[i];
        return cell === null || cell === undefined ? "" : cell;
      },
    };
  });
  const data: Row[] = rows.map((cells, i) => ({ id: String(i), cells }));
  return (
    <div className="dash-table">
      <Table<Row> aria-label={label} columns={columns} data={data} idKey="id" density="compact" verticalAlign="top" />
    </div>
  );
}

type NoticeKind = "info" | "bad" | "demo" | "share";
const NOTICE_STATUS = { info: "info", bad: "error", demo: "warning", share: "success" } as const;

/** Notice strip (the vanilla .notice, .notice.bad, .notice.demo, .notice.share). */
export function Notice({
  kind = "info",
  title,
  description,
  isAlert,
  children,
}: {
  kind?: NoticeKind;
  title: ReactNode;
  description?: ReactNode;
  isAlert?: boolean;
  children?: ReactNode;
}) {
  return (
    <div role={isAlert ? "alert" : undefined} data-notice={kind}>
      <Banner status={NOTICE_STATUS[kind]} title={title} description={description} collapsible={false}>
        {children}
      </Banner>
    </div>
  );
}

/** A titled white box (the vanilla .panel). */
export function Panel({
  title,
  level = 2,
  children,
  ...rest
}: {
  title: ReactNode;
  level?: 2 | 3;
  children?: ReactNode;
  [data: `data-${string}`]: string | undefined;
}) {
  return (
    <Card padding={5} {...rest}>
      <VStack gap={3} as="section">
        <Heading level={level}>{title}</Heading>
        {children}
      </VStack>
    </Card>
  );
}

/** In-page link inside text, tables and charts: underlined, since the theme's link colour is close to body text. */
export function InlineLink({ href, type, children }: { href: string; type?: "supporting"; children: ReactNode }) {
  return (
    <Link href={href} type={type} hasUnderline>
      {children}
    </Link>
  );
}

/** External evidence link (GitHub). */
export function SourceLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} isExternalLink target="_blank" rel="noreferrer noopener">
      {children}
    </Link>
  );
}
