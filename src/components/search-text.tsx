import type { TextRange } from "@/lib/search-context";
export function SearchText({
  text,
  ranges = [],
  leadIn,
}: {
  text: string;
  ranges?: TextRange[];
  leadIn?: number;
}) {
  let startAt =
    leadIn === undefined ? 0 : Math.max(0, (ranges[0]?.[0] ?? 0) - leadIn);
  if (startAt && /[\uDC00-\uDFFF]/.test(text.charAt(startAt))) startAt--;
  let position = startAt;
  const parts: React.ReactNode[] = startAt ? ["…"] : [];
  for (const [index, [start, end]] of ranges.entries()) {
    if (start < position || end <= start || end > text.length) continue;
    parts.push(
      text.slice(position, start),
      <mark key={index}>{text.slice(start, end)}</mark>,
    );
    position = end;
  }
  return (
    <>
      {parts}
      {text.slice(position)}
    </>
  );
}
