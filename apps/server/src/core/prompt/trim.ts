export interface TrimResult {
  content: string;
  trimmed: boolean;
}

const CLOSED_STATE_RE = /(\s*)(<tavern_state>(?:(?!<tavern_state>)[\s\S])*?<\/tavern_state>)\s*$/i;
const COMPLETE_END_RE = /[。！？…\.!\?][」』”’")）】》\]*]*$/;
const BOUNDARY_RE = /[。！？…\.!\?][」』”’")）】》\]*]*/g;

function hasEvenCodeFences(text: string): boolean {
  return (text.match(/```/g) ?? []).length % 2 === 0;
}

/** Trim an incomplete trailing sentence caused by length truncation while preserving state tags and code fences. */
export function trimIncompleteSentence(raw: string): TrimResult {
  if (!raw.trim()) return { content: raw, trimmed: false };

  let body = raw;
  let savedState = '';
  let stateSep = '\n';
  let stateStripped = false;

  const closedMatch = raw.match(CLOSED_STATE_RE);
  if (closedMatch && closedMatch.index !== undefined) {
    body = raw.slice(0, closedMatch.index);
    savedState = closedMatch[2];
    stateSep = closedMatch[1].includes('\n') ? '\n' : (closedMatch[1] || '\n');
  } else {
    const lower = raw.toLowerCase();
    const openIndex = lower.lastIndexOf('<tavern_state');
    if (openIndex !== -1 && lower.indexOf('</tavern_state>', openIndex) === -1) {
      body = raw.slice(0, openIndex).replace(/\s+$/, '');
      stateStripped = true;
    }
  }

  if (!hasEvenCodeFences(body)) {
    return stateStripped ? { content: body, trimmed: true } : { content: raw, trimmed: false };
  }

  const trimmedBody = body.replace(/\s+$/, '');
  if (!trimmedBody) {
    return stateStripped ? { content: '', trimmed: true } : { content: raw, trimmed: false };
  }

  if (COMPLETE_END_RE.test(trimmedBody)) {
    return stateStripped ? { content: trimmedBody, trimmed: true } : { content: raw, trimmed: false };
  }

  const minKeep = Math.min(20, Math.floor(trimmedBody.length * 0.35));
  let lastEnd = -1;

  for (const match of trimmedBody.matchAll(BOUNDARY_RE)) {
    const idx = match.index;
    if (idx === undefined) continue;
    // Skip decimal points like 3.14 where '.' is immediately followed by a digit.
    if (match[0][0] === '.' && /\d/.test(trimmedBody[idx + 1] ?? '')) continue;
    const end = idx + match[0].length;
    if (end > 0 && hasEvenCodeFences(trimmedBody.slice(0, end))) {
      lastEnd = end;
    }
  }

  if (lastEnd >= minKeep && lastEnd > 0) {
    const sliced = trimmedBody.slice(0, lastEnd);
    return {
      content: savedState ? `${sliced}${stateSep}${savedState}` : sliced,
      trimmed: true,
    };
  }

  return stateStripped ? { content: trimmedBody, trimmed: true } : { content: raw, trimmed: false };
}
