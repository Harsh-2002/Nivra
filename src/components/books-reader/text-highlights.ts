export function findReadingQuote(
  container: HTMLElement,
  quote: string,
  fraction: number,
) {
  if (!quote) return null;
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const segments: { node: Text; start: number; end: number }[] = [];
  const parts: string[] = [];
  let offset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text) || !node.length) continue;
    segments.push({ node, start: offset, end: offset + node.length });
    parts.push(node.data);
    offset += node.length;
  }

  const text = parts.join("");
  let start = text.indexOf(quote);
  if (start === -1) return null;
  const approximate = Math.max(0, Math.min(1, fraction)) * text.length;
  for (
    let match = text.indexOf(quote, start + 1);
    match !== -1 &&
    Math.abs(match - approximate) < Math.abs(start - approximate);
    match = text.indexOf(quote, match + 1)
  ) {
    start = match;
  }
  const end = start + quote.length;
  const first = segments.find((segment) => segment.end > start);
  const last = segments.find((segment) => segment.end >= end);
  if (!first || !last) return null;
  const range = new Range();
  range.setStart(first.node, start - first.start);
  range.setEnd(last.node, end - last.start);
  return range;
}
