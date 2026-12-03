type Measure = (character: string) => number;

export function* splitMessageText(text: string, limit: number, measure: Measure = character => character.length): Generator<string> {
  const sizeOf = (value: string) => {
    let size = 0;
    for (const character of value) size += measure(character);
    return size;
  };

  function* split(value: string, budget: number): Generator<string> {
    let offset = 0;
    while (offset < value.length) {
      let end = offset, width = 0, line = offset, word = offset;
      for (const character of value.slice(offset)) {
        const next = width + measure(character);
        if (next > budget && end > offset) break;
        if (next > budget) throw new Error('A message character exceeds the provider limit.');
        end += character.length;
        width = next;
        if (character === '\n') line = end;
        else if (/\s/u.test(character)) word = end;
      }
      if (end < value.length) end = line > offset ? line : word > offset ? word : end;
      yield value.slice(offset, end);
      offset = end;
    }
  }

  function* blocks() {
    let paragraph = '';
    let fence: { opening: string; marker: string; body: string } | undefined;
    for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
      const boundary = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)/.exec(line);
      if (fence) {
        if (boundary && boundary[1]![0] === fence.marker[0] && boundary[1]!.length >= fence.marker.length && !boundary[2]!.trim()) {
          yield { value: fence.opening + fence.body + line, fence };
          fence = undefined;
        } else fence.body += line;
      } else if (boundary && (boundary[1]![0] === '~' || !boundary[2]!.includes('`'))) {
        if (paragraph) yield { value: paragraph };
        paragraph = '';
        fence = { opening: line.endsWith('\n') ? line : line + '\n', marker: boundary[1]!, body: '' };
      } else {
        paragraph += line;
        if (!line.trim()) { yield { value: paragraph }; paragraph = ''; }
      }
    }
    if (fence) yield { value: fence.opening + fence.body, fence };
    if (paragraph) yield { value: paragraph };
  }

  let pending = '', size = 0;
  for (const { value, fence } of blocks()) {
    const width = sizeOf(value);
    if (pending && size + width > limit) { yield pending; pending = ''; size = 0; }
    if (width <= limit) { pending += value; size += width; continue; }
    const budget = fence ? limit - sizeOf(fence.opening + '\n' + fence.marker) : 0;
    if (fence && budget > 0 && [...fence.body].every(character => measure(character) <= budget)) {
      for (const content of split(fence.body, budget)) yield fence.opening + content + (content.endsWith('\n') ? '' : '\n') + fence.marker;
    } else yield* split(value, limit);
  }
  if (pending) yield pending;
}
