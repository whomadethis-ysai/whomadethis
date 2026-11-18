"use client";

/**
 * Decision bar for an AI suggestion under review (SPEC 5.6 step 4), drawn with Astryx.
 * The editor's decoration only makes an empty `span.cw-review` (role=group, named
 * "<버튼> 제안"); Tiptap's <EditorContent> renders this component into that span through a
 * React portal, so it gets the variant's Theme context. ⌘/Ctrl+Enter and Esc are handled by
 * the editor (useCowriteEditor), not here.
 */
import { Button } from "@astryxdesign/core/Button";
import { HStack } from "@astryxdesign/core/HStack";
import { Kbd } from "@astryxdesign/core/Kbd";
import { Text } from "@astryxdesign/core/Text";
import { useLayoutEffect, useRef } from "react";

export interface ReviewBarProps {
  /** Button label of the request, e.g. "어휘 변경". */
  label: string;
  onAccept(): void;
  onReject(): void;
}

export function ReviewBar({ label, onAccept, onReject }: ReviewBarProps) {
  const accept = useRef<HTMLButtonElement>(null);
  // The bar mounts once per suggestion (the widget is keyed by suggestion id), so this runs
  // exactly when a suggestion appears: drop the page selection and start on "바꾸기".
  useLayoutEffect(() => {
    window.getSelection()?.removeAllRanges();
    accept.current?.focus();
  }, []);
  return (
    <>
      {/* The group's own name already says this; the visible title is for sighted readers. */}
      <Text type="label" color="inherit" weight="semibold" className="cw-review-label" aria-hidden="true">
        {label} 제안
      </Text>
      {/* Two separate buttons, not ButtonGroup: ButtonGroup uses a roving tabindex, which would
          take "그대로 두기" out of the Tab order, and adds a second group inside the named slot. */}
      <HStack gap={2} align="center" className="cw-review-actions">
        <Button
          ref={accept}
          className="cw-review-accept"
          variant="primary"
          size="sm"
          label="바꾸기"
          endContent={<Kbd keys="mod+enter" />}
          onClick={onAccept}
        />
        <Button
          className="cw-review-reject"
          size="sm"
          label="그대로 두기"
          endContent={<Kbd keys="esc" />}
          onClick={onReject}
        />
      </HStack>
    </>
  );
}
