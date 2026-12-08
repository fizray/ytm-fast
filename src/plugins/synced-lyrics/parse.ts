import {
  isSuspiciousRawPayload,
  joinWords,
  lineAlignments,
  makeLine,
  withBackgroundVocals,
  withInstrumentalGaps,
  wordsFromRuns,
  type TimedRun,
} from './model';

import type { LyricLine } from './types';

// ---- Entity decoding & timestamp parsing ----

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

export function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, code: string) => {
    if (code.startsWith('#x') || code.startsWith('#X')) {
      const parsed = Number.parseInt(code.slice(2), 16);
      return Number.isFinite(parsed) ? String.fromCodePoint(parsed) : match;
    }
    if (code.startsWith('#')) {
      const parsed = Number.parseInt(code.slice(1), 10);
      return Number.isFinite(parsed) ? String.fromCodePoint(parsed) : match;
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? match;
  });
}

export function parseClockMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;

  const secSuffix = /^(\d+(?:\.\d+)?)s$/i.exec(s);
  if (secSuffix) {
    const val = Number(secSuffix[1]);
    return Number.isFinite(val) ? Math.round(val * 1000) : null;
  }

  const msSuffix = /^(\d+(?:\.\d+)?)ms$/i.exec(s);
  if (msSuffix) {
    const val = Number(msSuffix[1]);
    return Number.isFinite(val) ? Math.round(val) : null;
  }

  const parts = s.split(':');
  if (parts.length === 1) {
    const sec = Number(parts[0]);
    return Number.isFinite(sec) ? Math.round(sec * 1000) : null;
  }
  if (parts.length === 2) {
    const mins = Number(parts[0]);
    const secs = Number(parts[1]);
    if (!Number.isFinite(mins) || !Number.isFinite(secs)) return null;
    const minMs = mins * 60_000;
    const secMs = secs * 1000;
    return Math.round(minMs + secMs);
  }
  if (parts.length === 3) {
    const hrs = Number(parts[0]);
    const mins = Number(parts[1]);
    const secs = Number(parts[2]);
    if (
      !Number.isFinite(hrs) ||
      !Number.isFinite(mins) ||
      !Number.isFinite(secs)
    ) {
      return null;
    }
    const hrMs = hrs * 3_600_000;
    const minMs = mins * 60_000;
    const secMs = secs * 1000;
    return Math.round(hrMs + minMs + secMs);
  }
  return null;
}

// ---- Pure-TS Apple / lrc.red / Unison TTML Parser (runs in Node main process) ----

function getAttr(attrs: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    `(?:^|\\s)(?:[\\w-]+:)?${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
    'i',
  );
  const m = re.exec(attrs);
  if (!m) return null;
  return decodeEntities(m[1] ?? m[2] ?? '');
}

interface TtmlNode {
  tag: string;
  attrs: string;
  children: Array<TtmlNode | string>;
}

function parseMiniXml(xml: string): TtmlNode[] {
  const root: TtmlNode = { tag: 'root', attrs: '', children: [] };
  const stack: TtmlNode[] = [root];
  const tokenRe =
    /<!--[\s\S]*?-->|<\/([A-Za-z_][\w:.-]*)\s*>|<([A-Za-z_][\w:.-]*)((?:\s+[^>"']*(?:"[^"]*"|'[^']*'))*\s*)(\/?)>|([^<]+)/g;

  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(xml)) !== null) {
    const top = stack.at(-1)!;
    if (m[0].startsWith('<!--')) continue;

    if (m[1]) {
      const closing = m[1].toLowerCase().split(':').pop()!;
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tag === closing) {
          stack.length = i;
          break;
        }
      }
    } else if (m[2]) {
      const tag = m[2].toLowerCase().split(':').pop()!;
      const node: TtmlNode = { tag, attrs: m[3] ?? '', children: [] };
      top.children.push(node);
      if (!m[4]) {
        stack.push(node);
      }
    } else if (m[5] !== undefined) {
      top.children.push(decodeEntities(m[5]));
    }
  }
  return root.children.filter((c): c is TtmlNode => typeof c !== 'string');
}

function textOfNode(node: TtmlNode | string): string {
  if (typeof node === 'string') return node;
  let out = '';
  for (const child of node.children) {
    out += textOfNode(child);
  }
  return out;
}

function extractTimedRuns(nodes: Array<TtmlNode | string>): {
  mainRuns: TimedRun[];
  bgRuns: TimedRun[];
  bgText: string;
  bgStartMs: number | null;
  bgEndMs: number | null;
  plainParts: string[];
} {
  const mainRuns: TimedRun[] = [];
  const bgRuns: TimedRun[] = [];
  const plainParts: string[] = [];
  let bgText = '';
  let bgStartMs: number | null = null;
  let bgEndMs: number | null = null;
  let sawSpaceSinceRun = false;

  const walk = (children: Array<TtmlNode | string>, inBg: boolean) => {
    for (const child of children) {
      if (typeof child === 'string') {
        if (/\s/.test(child)) sawSpaceSinceRun = true;
        if (!inBg) plainParts.push(child);
        else bgText += child;
        continue;
      }

      if (child.tag === 'br') {
        sawSpaceSinceRun = true;
        if (!inBg) plainParts.push(' ');
        else bgText += ' ';
        continue;
      }

      const role = getAttr(child.attrs, 'role')?.toLowerCase() ?? '';
      if (role === 'x-translation' || role === 'x-roman') {
        continue;
      }

      const isBgSpan = role === 'x-bg';
      if (isBgSpan) {
        const bStart = parseClockMs(getAttr(child.attrs, 'begin'));
        const bEnd = parseClockMs(getAttr(child.attrs, 'end'));
        if (bStart !== null && bgStartMs === null) bgStartMs = bStart;
        if (bEnd !== null) bgEndMs = bEnd;
        sawSpaceSinceRun = true;
        walk(child.children, true);
        sawSpaceSinceRun = true;
        continue;
      }

      const start = parseClockMs(getAttr(child.attrs, 'begin'));
      const end = parseClockMs(getAttr(child.attrs, 'end'));
      const hasNestedTimedSpan = child.children.some(
        (c) =>
          typeof c !== 'string' &&
          c.tag === 'span' &&
          getAttr(c.attrs, 'begin') !== null,
      );

      if (child.tag === 'span' && start !== null && !hasNestedTimedSpan) {
        const spanText = textOfNode(child);
        const run: TimedRun = {
          startMs: start,
          endMs: end ?? start,
          text: spanText,
          gapBefore: sawSpaceSinceRun,
        };
        if (inBg) {
          bgRuns.push(run);
          bgText += spanText;
        } else {
          mainRuns.push(run);
          plainParts.push(spanText);
        }
        sawSpaceSinceRun = false;
      } else {
        walk(child.children, inBg);
      }
    }
  };

  walk(nodes, false);
  return { mainRuns, bgRuns, bgText, bgStartMs, bgEndMs, plainParts };
}

function collectParagraphs(nodes: TtmlNode[], out: TtmlNode[]): void {
  for (const node of nodes) {
    if (node.tag === 'head' || node.tag === 'metadata') continue;
    if (node.tag === 'p') {
      out.push(node);
    } else {
      const childNodes = node.children.filter(
        (c): c is TtmlNode => typeof c !== 'string',
      );
      collectParagraphs(childNodes, out);
    }
  }
}

export function parseTtml(xml: string): LyricLine[] {
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(xml);
  const targetXml = bodyMatch ? `<body>${bodyMatch[1]}</body>` : xml;
  const tree = parseMiniXml(targetXml);
  const paragraphs: TtmlNode[] = [];
  collectParagraphs(tree, paragraphs);

  const rawLines: LyricLine[] = [];
  const agents: Array<string | null> = [];

  for (const p of paragraphs) {
    const pBegin = parseClockMs(getAttr(p.attrs, 'begin'));
    const pEnd = parseClockMs(getAttr(p.attrs, 'end'));
    const agent = getAttr(p.attrs, 'agent');

    const { mainRuns, bgRuns, bgText, bgStartMs, bgEndMs, plainParts } =
      extractTimedRuns(p.children);

    const words = wordsFromRuns(mainRuns);
    const text =
      words.length > 0
        ? joinWords(words)
        : plainParts.join('').replace(/\s+/g, ' ').trim();

    if (!text) continue;

    const lineStart = pBegin ?? words[0]?.startMs ?? 0;
    const lastWordEnd = words.at(-1)?.endMs ?? null;
    const lineEnd = pEnd ?? lastWordEnd;

    let background: LyricLine | null = null;
    const cleanBg = bgText
      .replace(/\s+/g, ' ')
      .replace(/^\((.*)\)$/, '$1')
      .trim();
    if (cleanBg) {
      const strippedRuns = bgRuns.map((r, idx, arr) => {
        let t = r.text;
        if (idx === 0) t = t.replace(/^\s*\(/, '');
        if (idx === arr.length - 1) t = t.replace(/\)\s*$/, '');
        return { ...r, text: t };
      });
      const bgWords = wordsFromRuns(strippedRuns);
      const start = bgWords[0]?.startMs ?? bgStartMs ?? lineStart;
      const finish = bgWords.at(-1)?.endMs ?? bgEndMs ?? lineEnd;
      background = makeLine(
        start,
        bgWords.length > 0 ? joinWords(bgWords) : cleanBg,
        {
          words: bgWords,
          sungUntilMs: finish,
        },
      );
    }

    rawLines.push(
      makeLine(lineStart, text, {
        words,
        sungUntilMs: lineEnd,
        background,
      }),
    );
    agents.push(agent);
  }

  const alignments = lineAlignments(agents);
  const aligned = rawLines.map((item, idx) => {
    const alignment = alignments[idx] ?? 'start';
    return {
      ...item,
      alignment,
      background: item.background ? { ...item.background, alignment } : null,
    };
  });

  aligned.sort((a, b) => a.timeMs - b.timeMs);
  return withInstrumentalGaps(withBackgroundVocals(aligned));
}

// ---- LyricsPlus Structured JSON Parser ----

interface LyricsPlusSyllable {
  time?: number;
  duration?: number;
  text?: string;
  isBackground?: boolean;
}

interface LyricsPlusLine {
  time?: number;
  duration?: number;
  text?: string;
  syllabus?: LyricsPlusSyllable[];
  element?: {
    singer?: string;
    isBackground?: boolean;
  };
}

export function parseLyricsPlusJson(data: unknown): LyricLine[] {
  if (!data || typeof data !== 'object') return [];
  const obj = data as Record<string, unknown>;
  if (!Array.isArray(obj.lyrics)) return [];

  const rows: LyricLine[] = [];
  const agents: Array<string | null> = [];

  for (const entry of obj.lyrics as LyricsPlusLine[]) {
    if (!entry || typeof entry !== 'object') continue;
    const startMs =
      typeof entry.time === 'number' && Number.isFinite(entry.time)
        ? entry.time
        : null;
    if (startMs === null) continue;
    const dur =
      typeof entry.duration === 'number' && Number.isFinite(entry.duration)
        ? entry.duration
        : 0;
    const endTime = dur > 0 ? startMs + dur : null;
    const singer =
      typeof entry.element?.singer === 'string' ? entry.element.singer : null;

    const mainRuns: TimedRun[] = [];
    const bgRuns: TimedRun[] = [];
    if (Array.isArray(entry.syllabus)) {
      for (const syl of entry.syllabus) {
        if (
          !syl ||
          typeof syl.text !== 'string' ||
          typeof syl.time !== 'number'
        )
          continue;
        const sylDur =
          typeof syl.duration === 'number' && Number.isFinite(syl.duration)
            ? syl.duration
            : 0;
        const run: TimedRun = {
          startMs: Math.round(syl.time),
          endMs: Math.round(syl.time + Math.max(0, sylDur)),
          text: syl.text,
          gapBefore: false,
        };
        if (syl.isBackground) bgRuns.push(run);
        else mainRuns.push(run);
      }
    }

    const words = wordsFromRuns(mainRuns);
    const bgWords = wordsFromRuns(bgRuns);
    const text =
      words.length > 0
        ? joinWords(words)
        : typeof entry.text === 'string'
          ? entry.text.trim()
          : '';
    if (!text) continue;

    let background: LyricLine | null = null;
    if (bgWords.length > 0) {
      background = makeLine(bgWords[0].startMs, joinWords(bgWords), {
        words: bgWords,
        sungUntilMs: bgWords.at(-1)!.endMs,
      });
    }

    rows.push(
      makeLine(Math.round(startMs), text, {
        words,
        sungUntilMs:
          endTime !== null
            ? Math.round(endTime)
            : (words.at(-1)?.endMs ?? null),
        background,
      }),
    );
    agents.push(singer);
  }

  const alignments = lineAlignments(agents);
  const aligned = rows.map((item, idx) => {
    const alignment = alignments[idx] ?? 'start';
    return {
      ...item,
      alignment,
      background: item.background ? { ...item.background, alignment } : null,
    };
  });

  aligned.sort((a, b) => a.timeMs - b.timeMs);
  return withInstrumentalGaps(withBackgroundVocals(aligned));
}

// ---- Enhanced A2 LRC (<mm:ss.xx>word) & Standard LRC ----

function parseLrcStamp(
  minStr: string,
  secStr: string,
  fracStr?: string,
): number {
  const mins = Number(minStr);
  const secs = Number(secStr);
  let ms = 0;
  if (fracStr) {
    const padded =
      fracStr.length === 1
        ? `${fracStr}00`
        : fracStr.length === 2
          ? `${fracStr}0`
          : fracStr.slice(0, 3);
    ms = Number(padded);
  }
  const minMs = mins * 60_000;
  const secMs = secs * 1000;
  return minMs + secMs + ms;
}

export function parseEnhancedLrc(content: string): LyricLine[] {
  if (!/<\d{1,2}:\d{2}(?:[.:]\d{1,3})?>/.test(content)) return [];
  const rows: LyricLine[] = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const lineMatch = /^\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]\s*(.+)$/.exec(
      rawLine.trim(),
    );
    if (!lineMatch) continue;
    const lineStart = parseLrcStamp(lineMatch[1], lineMatch[2], lineMatch[3]);
    const rest = lineMatch[4];

    const tagRe = /<(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?>/g;
    const markers: Array<{ timeMs: number; idx: number; endIdx: number }> = [];
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(rest)) !== null) {
      markers.push({
        timeMs: parseLrcStamp(m[1], m[2], m[3]),
        idx: m.index,
        endIdx: m.index + m[0].length,
      });
    }
    if (markers.length === 0) continue;

    const runs: TimedRun[] = [];
    for (let i = 0; i < markers.length; i++) {
      const cur = markers[i];
      const next = markers[i + 1];
      const seg = rest.slice(cur.endIdx, next ? next.idx : rest.length);
      if (!seg.trim()) continue;
      runs.push({
        startMs: cur.timeMs,
        endMs: next ? next.timeMs : cur.timeMs + 400,
        text: seg,
        gapBefore: false,
      });
    }
    const words = wordsFromRuns(runs);
    const text = joinWords(words);
    if (!text) continue;
    rows.push(
      makeLine(Math.min(lineStart, words[0].startMs), text, {
        words,
        sungUntilMs: words.at(-1)!.endMs,
      }),
    );
  }

  rows.sort((a, b) => a.timeMs - b.timeMs);
  return withInstrumentalGaps(withBackgroundVocals(rows));
}

export function parseLrc(content: string): LyricLine[] {
  const rows: LyricLine[] = [];
  const tagRe = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const times: number[] = [];
    let lastEnd = 0;
    tagRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(trimmed)) !== null) {
      if (m.index > lastEnd && trimmed.slice(lastEnd, m.index).trim()) break;
      times.push(parseLrcStamp(m[1], m[2], m[3]));
      lastEnd = m.index + m[0].length;
    }
    if (times.length === 0) continue;
    const text = trimmed.slice(lastEnd).trim();
    for (const timeMs of times) {
      rows.push(makeLine(timeMs, text));
    }
  }

  rows.sort((a, b) => a.timeMs - b.timeMs);
  return withInstrumentalGaps(rows);
}

// ---- QQ QRC & NetEase YRC Karaoke Parser ----

function looksLikeKaraoke(content: string): boolean {
  return /\[\d+,\d+\]/.test(content) && /\(\d+,\d+(?:,\d+)?\)/.test(content);
}

export function parseKaraoke(raw: string): LyricLine[] {
  let content = raw;
  const qrcAttr = /LyricContent="([\s\S]*)"\s*\/?>/i.exec(raw);
  if (qrcAttr) {
    content = decodeEntities(qrcAttr[1]);
  }

  const rows: LyricLine[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const lineMatch = /^\[(\d+),(\d+)\](.*)$/.exec(rawLine.trim());
    if (!lineMatch) continue;
    const lineStart = Number(lineMatch[1]);
    const lineDuration = Number(lineMatch[2]);
    const body = lineMatch[3];
    if (!body.trim()) continue;

    const runs: TimedRun[] = [];
    // YRC style: (start,dur,0)text
    const yrcRe = /\((\d+),(\d+),\d+\)([^(]*)/g;
    let ym: RegExpExecArray | null;
    while ((ym = yrcRe.exec(body)) !== null) {
      const start = Number(ym[1]);
      const dur = Number(ym[2]);
      const token = ym[3] ?? '';
      if (!token) continue;
      runs.push({
        startMs: start,
        endMs: start + dur,
        text: token,
        gapBefore: false,
      });
    }

    // QRC style: text(start,dur)
    if (runs.length === 0) {
      const qrcRe = /([^(]*?)\((\d+),(\d+)\)/g;
      let qm: RegExpExecArray | null;
      while ((qm = qrcRe.exec(body)) !== null) {
        const token = qm[1] ?? '';
        const start = Number(qm[2]);
        const dur = Number(qm[3]);
        if (!token) continue;
        runs.push({
          startMs: start,
          endMs: start + dur,
          text: token,
          gapBefore: false,
        });
      }
    }

    const words = wordsFromRuns(runs);
    if (words.length === 0) continue;
    const text = joinWords(words);
    if (!text) continue;

    rows.push(
      makeLine(Math.min(lineStart, words[0].startMs), text, {
        words,
        sungUntilMs:
          lineDuration > 0 ? lineStart + lineDuration : words.at(-1)!.endMs,
      }),
    );
  }

  rows.sort((a, b) => a.timeMs - b.timeMs);
  return withInstrumentalGaps(withBackgroundVocals(rows));
}

// ---- Plain text & generic JSON envelope unwrapper ----

export function plainLines(content: string): LyricLine[] {
  if (
    /\b(?:lyrics?\s+(?:not found|unavailable)|api key required|not_found)\b/i.test(
      content,
    )
  ) {
    return [];
  }
  return content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^\[[A-Za-z]+:.*\]$/.test(l))
    .map((l) => makeLine(0, l));
}

const CONTENT_KEYS = [
  'ttml',
  'ttmlContent',
  'lyrics',
  'lrc',
  'syncedLyrics',
  'plainLyrics',
  'content',
  'text',
  'data',
  'result',
  'response',
];

function extractString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object') return extractString(parsed);
      } catch {
        // Plain text starting with brace.
      }
    }
    return trimmed;
  }
  if (Array.isArray(value)) {
    const joined = value.map(extractString).filter(Boolean).join('\n');
    return joined || null;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (
      obj.isError === true ||
      obj.ok === false ||
      obj.success === false ||
      (obj.error && obj.error !== false && obj.error !== '')
    ) {
      return null;
    }
    for (const key of CONTENT_KEYS) {
      if (key in obj) {
        const found = extractString(obj[key]);
        if (found) return found;
      }
    }
  }
  return null;
}

export function parseProviderPayload(raw: string): LyricLine[] | null {
  if (isSuspiciousRawPayload(raw)) return null;
  let value = raw.replace(/^\uFEFF/, '').trim();
  if (!value) return null;

  // Try structured LyricsPlus JSON first before string extraction.
  if (value.startsWith('{')) {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>;
        if (
          Array.isArray(obj.lyrics) &&
          obj.lyrics.length > 0 &&
          typeof obj.lyrics[0] === 'object'
        ) {
          const lp = parseLyricsPlusJson(obj);
          if (lp.length > 0) return lp;
        }
        const extracted = extractString(obj);
        if (!extracted) return null;
        value = extracted;
      }
    } catch {
      // Treat as raw document.
    }
  }

  if (isSuspiciousRawPayload(value)) return null;

  const unescaped = /&lt;tt/i.test(value) ? decodeEntities(value) : value;

  if (
    /<tt(?:\s|>)/i.test(unescaped) ||
    /http:\/\/www\.w3\.org\/ns\/ttml/i.test(unescaped)
  ) {
    const lines = parseTtml(unescaped);
    return lines.length > 0 ? lines : null;
  }

  if (looksLikeKaraoke(unescaped)) {
    const lines = parseKaraoke(unescaped);
    return lines.length > 0 ? lines : null;
  }

  if (unescaped.trimStart().startsWith('<')) {
    return null;
  }

  const enhanced = parseEnhancedLrc(unescaped);
  if (enhanced.length > 0) return enhanced;

  const lrc = parseLrc(unescaped);
  if (lrc.length > 0) return lrc;

  const plain = plainLines(unescaped);
  return plain.length > 0 ? plain : null;
}

// ---- Direct YouTube Music InnerTube Helpers (ported from BitChord) ----

type Obj = Record<string, unknown>;

export function findLyricsBrowseId(node: unknown): string | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const id = findLyricsBrowseId(child);
      if (id) return id;
    }
    return null;
  }
  if (!node || typeof node !== 'object') return null;
  const obj = node as Obj;
  const supported = obj.browseEndpointContextSupportedConfigs as
    | Obj
    | undefined;
  const music = supported?.browseEndpointContextMusicConfig as Obj | undefined;
  if (
    typeof obj.browseId === 'string' &&
    music?.pageType === 'MUSIC_PAGE_TYPE_TRACK_LYRICS'
  ) {
    return obj.browseId;
  }
  for (const val of Object.values(obj)) {
    const id = findLyricsBrowseId(val);
    if (id) return id;
  }
  return null;
}

function findArrayByKey(node: unknown, key: string): unknown[] | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findArrayByKey(child, key);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== 'object') return null;
  const obj = node as Obj;
  if (Array.isArray(obj[key])) return obj[key];
  for (const val of Object.values(obj)) {
    const found = findArrayByKey(val, key);
    if (found) return found;
  }
  return null;
}

function toFiniteMs(val: unknown): number | null {
  const num =
    typeof val === 'number'
      ? val
      : typeof val === 'string'
        ? Number(val)
        : Number.NaN;
  return Number.isFinite(num) ? Math.round(num) : null;
}

export function parseYoutubeTimedLyrics(data: unknown): LyricLine[] | null {
  const entries = findArrayByKey(data, 'timedLyricsData');
  if (!entries) return null;
  const rows: LyricLine[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Obj;
    const text = typeof obj.lyricLine === 'string' ? obj.lyricLine.trim() : '';
    if (!text) continue;
    const cue =
      obj.cueRange && typeof obj.cueRange === 'object'
        ? (obj.cueRange as Obj)
        : {};
    const start = toFiniteMs(cue.startTimeMilliseconds);
    if (start === null) continue;
    const end = toFiniteMs(cue.endTimeMilliseconds);
    rows.push(makeLine(start, text, { sungUntilMs: end }));
  }
  rows.sort((a, b) => a.timeMs - b.timeMs);
  return rows.length > 0 ? withInstrumentalGaps(rows) : null;
}
