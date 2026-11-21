/**
 * Common prefix/suffix lengths of two strings (UTF-16 units), never splitting a surrogate
 * pair. Accepting a replace suggestion turns only the middle into AI text (SPEC 7.5 case 2);
 * the copyright analysis uses the same split to find the selection an accept replaced.
 */
export function commonEnds(a: string, b: string): { pre: number; suf: number } {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  if (pre > 0 && /[\uD800-\uDBFF]/.test(a[pre - 1])) pre--;
  let suf = 0;
  while (
    suf < a.length - pre &&
    suf < b.length - pre &&
    a[a.length - 1 - suf] === b[b.length - 1 - suf]
  )
    suf++;
  if (suf > 0 && /[\uDC00-\uDFFF]/.test(a[a.length - suf])) suf--;
  return { pre, suf };
}
