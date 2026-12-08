import type {
  LineAlignment,
  LyricLine,
  LyricSyllable,
  LyricWord,
  LyricsTimingKind,
} from './types';

export interface TimedRun {
  startMs: number;
  endMs: number;
  text: string;
  gapBefore: boolean;
}

export const INSTRUMENTAL_GAP_MS = 4000;

export function makeLine(
  timeMs: number,
  text: string,
  extra: Partial<
    Pick<LyricLine, 'words' | 'sungUntilMs' | 'background' | 'alignment'>
  > = {},
): LyricLine {
  return {
    timeMs,
    text,
    words: extra.words ?? [],
    sungUntilMs: extra.sungUntilMs ?? null,
    background: extra.background ?? null,
    alignment: extra.alignment ?? 'start',
  };
}

export function endMs(line: LyricLine): number | null {
  let maxEnd = line.sungUntilMs ?? 0;
  for (const w of line.words) {
    if (w.endMs > maxEnd) maxEnd = w.endMs;
  }
  if (line.background) {
    const bgEnd = endMs(line.background) ?? 0;
    if (bgEnd > maxEnd) maxEnd = bgEnd;
  }
  return maxEnd > line.timeMs ? maxEnd : null;
}

export function isWordSynced(lines: LyricLine[]): boolean {
  return lines.some((l) => l.words.length > 0);
}

export function isLineSynced(lines: LyricLine[]): boolean {
  return lines.some((l) => l.timeMs > 0 || l.words.length > 0);
}

export function detectTiming(lines: LyricLine[]): LyricsTimingKind {
  if (isWordSynced(lines)) return 'word';
  if (isLineSynced(lines)) return 'line';
  return 'plain';
}

const UNSPACED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

export function wordsFromRuns(runs: TimedRun[]): LyricWord[] {
  const words: LyricWord[] = [];
  let text = '';
  let startMs = 0;
  let maxEndMs = 0;
  let syllables: LyricSyllable[] = [];

  const flush = () => {
    const trimmed = text.trim();
    if (!trimmed) {
      text = '';
      syllables = [];
      return;
    }
    words.push({
      startMs,
      endMs: Math.max(maxEndMs, startMs),
      text: trimmed,
      syllables: syllables.length > 1 ? syllables : [],
    });
    text = '';
    syllables = [];
  };

  for (const run of runs) {
    const raw = run.text;
    const trimmed = raw.trim();
    if (!trimmed) {
      if (text) flush();
      continue;
    }
    const leadSpace = run.gapBefore || /^\s/.test(raw);
    const trailSpace = /\s$/.test(raw);
    const isUnspaced = UNSPACED_SCRIPT.test(trimmed);

    if (text && (leadSpace || (isUnspaced && UNSPACED_SCRIPT.test(text)))) {
      flush();
    }

    if (!text) {
      startMs = run.startMs;
      maxEndMs = run.endMs;
    } else if (run.endMs > maxEndMs) {
      maxEndMs = run.endMs;
    }

    const startChar = text.length;
    text += trimmed;
    syllables.push({
      startMs: run.startMs,
      endMs: Math.max(run.endMs, run.startMs),
      startChar,
      endChar: text.length,
    });

    if (trailSpace) {
      flush();
    }
  }
  flush();
  return words;
}

export function joinWords(words: LyricWord[]): string {
  let out = '';
  for (let i = 0; i < words.length; i++) {
    const current = words[i].text;
    if (i > 0) {
      const prev = words[i - 1].text;
      const needsSpace = !(
        UNSPACED_SCRIPT.test(prev) && UNSPACED_SCRIPT.test(current)
      );
      if (needsSpace) out += ' ';
    }
    out += current;
  }
  return out;
}

export function lineAlignments(agents: (string | null)[]): LineAlignment[] {
  const unique: string[] = [];
  for (const agent of agents) {
    if (agent && !unique.includes(agent)) unique.push(agent);
  }
  if (unique.length < 2) {
    return agents.map(() => 'start');
  }
  const primary = unique[0];
  return agents.map((agent) => (agent && agent !== primary ? 'end' : 'start'));
}

export function withBackgroundVocals(lines: LyricLine[]): LyricLine[] {
  return lines.map((line) => {
    if (line.background || !line.text) return line;
    const match = /^(.*?)[\s]+(\([^()]{2,80}\))$/.exec(line.text);
    if (!match) return line;
    const mainText = match[1].trim();
    const bgRaw = match[2].slice(1, -1).trim();
    if (!mainText || !bgRaw) return line;

    if (line.words.length > 0) {
      const openIdx = line.words.findIndex((w) => w.text.startsWith('('));
      const lastWord = line.words.at(-1);
      if (openIdx > 0 && lastWord?.text.endsWith(')')) {
        const mainWords = line.words.slice(0, openIdx);
        const bgWords = line.words
          .slice(openIdx)
          .map((w, idx, arr) => {
            let cleaned = w.text;
            let trimStart = 0;
            if (idx === 0 && cleaned.startsWith('(')) {
              cleaned = cleaned.slice(1);
              trimStart = 1;
            }
            if (idx === arr.length - 1 && cleaned.endsWith(')')) {
              cleaned = cleaned.slice(0, -1);
            }
            const adjustedSyllables = w.syllables
              .map((s) => ({
                startMs: s.startMs,
                endMs: s.endMs,
                startChar: Math.max(0, s.startChar - trimStart),
                endChar: Math.min(
                  cleaned.length,
                  Math.max(0, s.endChar - trimStart),
                ),
              }))
              .filter((s) => s.endChar > s.startChar);
            return {
              ...w,
              text: cleaned,
              syllables: adjustedSyllables,
            };
          })
          .filter((w) => w.text.length > 0);

        if (mainWords.length > 0 && bgWords.length > 0) {
          const bgStart = bgWords[0].startMs;
          const bgEnd = bgWords.at(-1)!.endMs;
          return {
            ...line,
            text: joinWords(mainWords),
            words: mainWords,
            sungUntilMs: mainWords.at(-1)!.endMs,
            background: makeLine(bgStart, joinWords(bgWords), {
              words: bgWords,
              sungUntilMs: bgEnd,
              alignment: line.alignment,
            }),
          };
        }
      }
    }

    return line;
  });
}

export function withInstrumentalGaps(lines: LyricLine[]): LyricLine[] {
  if (!isLineSynced(lines)) return lines;
  const out: LyricLine[] = [];

  for (let i = 0; i < lines.length; i++) {
    const current = lines[i];
    if (i === 0 && current.timeMs >= INSTRUMENTAL_GAP_MS) {
      out.push(makeLine(0, '', { sungUntilMs: current.timeMs }));
    }
    out.push(current);

    const next = lines[i + 1];
    if (!next) continue;
    const finish = endMs(current);
    if (finish !== null && next.timeMs - finish >= INSTRUMENTAL_GAP_MS) {
      out.push(makeLine(finish, '', { sungUntilMs: next.timeMs }));
    }
  }
  return out;
}

const INSTRUMENTAL_NOTICE =
  /^(?:纯音乐[，,\s]*请欣赏|pure music|instrumental(?:\s+track)?|\[?\s*instrumental\s*\]?|♪+|♫+)$/i;

export function isInstrumentalNotice(lines: LyricLine[]): boolean {
  const nonEmpty = lines.map((l) => l.text.trim()).filter(Boolean);
  if (nonEmpty.length === 0) return true;
  if (
    nonEmpty.length <= 2 &&
    nonEmpty.every((t) => INSTRUMENTAL_NOTICE.test(t))
  ) {
    return true;
  }
  return false;
}

// ---- Boundary obfuscation, HTML block, gibberish, and credit-spam sanitizer ----

const SUSPICIOUS_HTML_OR_JS =
  /<!doctype\s+html|<html[\s>]|<script[\s>]|attention required!\s*\|\s*cloudflare|just a moment\.\.\.|cf-error-details|window\.__preloaded_state__|enable_cookies|sorry,\s*you have been blocked/i;

const CREDIT_SPAM_LINE =
  /^(?:(?:lyrics?|words?|composed?|music|arranged?|produced?|mixed?|mastered?|recorded?|vocals?|guitar|bass|drums|piano|synth(?:esizer)?|strings|engineer(?:ing)?|written|published|copyright)\s*(?:by)?\s*[:：]|(?:作词|作曲|编曲|制作人|混音|母带|录音|监制|出品|发行|和声|吉他|贝斯|鼓|键盘|弦乐|词|曲|唱)\s*[:：]|\[(?:ti|ar|al|by|offset|re|ve|au|lr):|https?:\/\/)/i;

const OBFUSCATED_TOKEN = /^[A-Za-z0-9+/=_-]{48,}$/;
// oxlint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFD]/g;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/gu;

export interface ValidationOutcome {
  ok: boolean;
  lines: LyricLine[];
  reason?: string;
}

export function isSuspiciousRawPayload(raw: string): string | null {
  const head = raw.slice(0, 1500);
  if (SUSPICIOUS_HTML_OR_JS.test(head)) {
    return 'HTML or Cloudflare challenge page';
  }
  if (/^\s*function\s*\(|^\s*var\s+[a-z_$][\w$]*\s*=/i.test(head)) {
    return 'JavaScript payload instead of lyrics';
  }
  const controlMatches = raw.match(CONTROL_CHARS);
  if (
    controlMatches &&
    controlMatches.length > Math.max(4, raw.length * 0.01)
  ) {
    return 'Binary or corrupted control bytes';
  }
  return null;
}

function isTrackHeaderSpam(
  text: string,
  title?: string,
  artist?: string,
): boolean {
  if (!title && !artist) return false;
  const norm = text
    .toLowerCase()
    .replace(/[\s\-–—·:：]+/g, ' ')
    .trim();
  const normTitle = (title ?? '')
    .toLowerCase()
    .replace(/[\s\-–—·:：]+/g, ' ')
    .trim();
  const normArtist = (artist ?? '')
    .toLowerCase()
    .replace(/[\s\-–—·:：]+/g, ' ')
    .trim();
  if (!normTitle || !normArtist) return false;
  return (
    norm === `${normTitle} ${normArtist}` ||
    norm === `${normArtist} ${normTitle}`
  );
}

function isGibberishLine(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (OBFUSCATED_TOKEN.test(trimmed)) return true;
  if (/\\u[0-9a-f]{4}/i.test(trimmed) || /"\s*:\s*"/.test(trimmed)) return true;
  if (/<\/?(?:div|span|script|style|html|body|p|br)\b/i.test(trimmed))
    return true;
  return false;
}

export function sanitizeAndValidateLines(
  inputLines: LyricLine[],
  meta?: { title?: string; artist?: string },
): ValidationOutcome {
  const cleaned: LyricLine[] = [];

  for (let i = 0; i < inputLines.length; i++) {
    const item = inputLines[i];
    const rawText = item.text.replace(CONTROL_CHARS, '').trim();

    if (!rawText) {
      // Preserve intentional instrumental gap markers.
      if (
        item.sungUntilMs !== null &&
        item.sungUntilMs - item.timeMs >= INSTRUMENTAL_GAP_MS
      ) {
        cleaned.push(item);
      }
      continue;
    }

    // Strip leading/trailing credit spam (common in QQ/KuGou/NetEase).
    const nearEdge = i < 6 || i >= inputLines.length - 3;
    if (CREDIT_SPAM_LINE.test(rawText)) continue;
    if (nearEdge && isTrackHeaderSpam(rawText, meta?.title, meta?.artist))
      continue;
    if (/^[♪♫•·\s]+$/.test(rawText)) continue;

    cleaned.push({
      ...item,
      text: rawText,
      background: item.background
        ? {
            ...item.background,
            text: item.background.text.replace(CONTROL_CHARS, '').trim(),
          }
        : null,
    });
  }

  const vocalLines = cleaned.filter((l) => l.text.length > 0);
  if (vocalLines.length === 0) {
    return {
      ok: false,
      lines: [],
      reason: 'No vocal lines after sanitization',
    };
  }
  if (isInstrumentalNotice(vocalLines)) {
    return { ok: false, lines: [], reason: 'Instrumental notice only' };
  }

  const totalChars = vocalLines.reduce((sum, l) => sum + l.text.length, 0);
  if (vocalLines.length < 2 && totalChars < 16) {
    return {
      ok: false,
      lines: [],
      reason: 'Too few characters to be valid lyrics',
    };
  }

  let gibberishCount = 0;
  let letterCount = 0;
  let nonSpaceCount = 0;
  for (const l of vocalLines) {
    if (isGibberishLine(l.text)) gibberishCount++;
    const letters = l.text.match(LETTER_OR_DIGIT);
    letterCount += letters ? letters.length : 0;
    nonSpaceCount += l.text.replace(/\s+/g, '').length;
  }

  if (gibberishCount > 0 && gibberishCount / vocalLines.length >= 0.2) {
    return {
      ok: false,
      lines: [],
      reason: 'Detected obfuscated, JSON, or HTML gibberish lines',
    };
  }

  const letterRatio = nonSpaceCount > 0 ? letterCount / nonSpaceCount : 0;
  if (nonSpaceCount >= 20 && letterRatio < 0.45) {
    return {
      ok: false,
      lines: [],
      reason: 'Low letter-to-symbol ratio (likely obfuscated/gibberish)',
    };
  }

  return { ok: true, lines: withInstrumentalGaps(cleaned) };
}
