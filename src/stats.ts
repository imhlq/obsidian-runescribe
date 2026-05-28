export const TOP_TERM_LIMIT = 50;

const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/u;
const CJK_RUN_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]+/gu;
const ENGLISH_WORD_RE = /[A-Za-z]+(?:'[A-Za-z]+)?/g;
const NUMBER_RE = /\b\d+(?:[.,:/-]\d+)*\b/g;

export type TokenKind = "english" | "cjk" | "number";
export type CjkLocale = "auto" | "zh" | "ja" | "ko";

export interface WordStatsSettings {
  includeFrontmatter: boolean;
  includeCode: boolean;
  includeTags: boolean;
  includeNumbers: boolean;
  countBareWikilinkTargets: boolean;
  cjkLocale: CjkLocale;
  readingWordsPerMinute: number;
}

export interface WordToken {
  term: string;
  kind: TokenKind;
}

export interface TermFrequency {
  term: string;
  count: number;
  kind: TokenKind;
}

export interface TextStats {
  totalWords: number;
  englishWords: number;
  cjkWords: number;
  numberTokens: number;
  uniqueTerms: number;
  characterCount: number;
  frequencies: TermFrequency[];
}

export const DEFAULT_SETTINGS: WordStatsSettings = {
  includeFrontmatter: false,
  includeCode: false,
  includeTags: false,
  includeNumbers: false,
  countBareWikilinkTargets: true,
  cjkLocale: "auto",
  readingWordsPerMinute: 250
};

export function countMarkdown(markdown: string, settings: WordStatsSettings): TextStats {
  const plainText = markdownToPlainText(markdown, settings);
  return countPlainText(plainText, settings);
}

export function countPlainText(text: string, settings: WordStatsSettings): TextStats {
  const frequencyMap = new Map<string, TermFrequency>();
  let englishWords = 0;
  let cjkWords = 0;
  let numberTokens = 0;
  const characterCount = text.replace(/\s/g, "").length;

  for (const token of tokenize(text, settings)) {
    if (token.kind === "english") {
      englishWords += 1;
    } else if (token.kind === "cjk") {
      cjkWords += 1;
    } else {
      numberTokens += 1;
    }

    const key = `${token.kind}:${token.term}`;
    const existing = frequencyMap.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      frequencyMap.set(key, { term: token.term, count: 1, kind: token.kind });
    }
  }

  const frequencies = sortFrequencies(Array.from(frequencyMap.values()));

  return {
    totalWords: englishWords + cjkWords + numberTokens,
    englishWords,
    cjkWords,
    numberTokens,
    uniqueTerms: frequencies.length,
    characterCount,
    frequencies
  };
}

export function mergeTextStats(stats: TextStats[]): TextStats {
  const frequencyMap = new Map<string, TermFrequency>();
  let totalWords = 0;
  let englishWords = 0;
  let cjkWords = 0;
  let numberTokens = 0;
  let characterCount = 0;

  for (const item of stats) {
    totalWords += item.totalWords;
    englishWords += item.englishWords;
    cjkWords += item.cjkWords;
    numberTokens += item.numberTokens;
    characterCount += item.characterCount;

    for (const frequency of item.frequencies) {
      const key = `${frequency.kind}:${frequency.term}`;
      const existing = frequencyMap.get(key);
      if (existing) {
        existing.count += frequency.count;
      } else {
        frequencyMap.set(key, { ...frequency });
      }
    }
  }

  const frequencies = sortFrequencies(Array.from(frequencyMap.values()));

  return {
    totalWords,
    englishWords,
    cjkWords,
    numberTokens,
    uniqueTerms: frequencies.length,
    characterCount,
    frequencies
  };
}

export function markdownToPlainText(markdown: string, settings: WordStatsSettings): string {
  let text = markdown;

  if (!settings.includeFrontmatter) {
    text = text.replace(/^---\s*[\s\S]*?\n---\s*/m, " ");
  }

  if (!settings.includeCode) {
    text = text
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/~~~[\s\S]*?~~~/g, " ")
      .replace(/`[^`]*`/g, " ");
  }

  text = text
    .replace(/!\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g, " ")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, settings.countBareWikilinkTargets ? "$1" : " ")
    .replace(/!\[[^\]]*]\([^)]+\)/g, " ")
    .replace(/\[([^\]]+)]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/<[^>]+>/g, " ");

  if (!settings.includeTags) {
    text = text.replace(/(^|\s)#[\p{L}\p{N}/_-]+/gu, " ");
  }

  return text
    .replace(/[>*_~=[\](){},.!?:;"“”‘’|\\/]+/g, " ")
    .replace(/-{2,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenize(text: string, settings: WordStatsSettings): WordToken[] {
  const tokens: WordToken[] = [];
  const normalized = text.normalize("NFKC").toLowerCase();
  const englishMatches = normalized.match(ENGLISH_WORD_RE) ?? [];

  for (const term of englishMatches) {
    tokens.push({ term, kind: "english" });
  }

  if (settings.includeNumbers) {
    const numberMatches = normalized.match(NUMBER_RE) ?? [];
    for (const term of numberMatches) {
      tokens.push({ term, kind: "number" });
    }
  }

  const cjkRuns = normalized.match(CJK_RUN_RE) ?? [];
  for (const run of cjkRuns) {
    for (const term of segmentCjk(run, settings.cjkLocale)) {
      tokens.push({ term, kind: "cjk" });
    }
  }

  return tokens;
}

export function segmentCjk(text: string, locale: CjkLocale): string[] {
  const segmenterLocale = locale === "auto" ? detectCjkLocale(text) : locale;
  const segmenterConstructor = (Intl as unknown as { Segmenter?: new (locale: string, options: { granularity: string }) => IntlSegmenter }).Segmenter;

  if (segmenterConstructor) {
    const segmenter = new segmenterConstructor(segmenterLocale, { granularity: "word" });
    const terms: string[] = [];

    for (const segment of segmenter.segment(text)) {
      const value = segment.segment.trim();
      if (segment.isWordLike && CJK_CHAR_RE.test(value)) {
        terms.push(value);
      }
    }

    if (terms.length > 0) {
      return terms;
    }
  }

  return Array.from(text).filter((char) => CJK_CHAR_RE.test(char));
}

export function settingsCacheKey(settings: WordStatsSettings): string {
  return JSON.stringify(settings);
}

function detectCjkLocale(text: string): Exclude<CjkLocale, "auto"> {
  if (/[\u3040-\u30ff]/u.test(text)) {
    return "ja";
  }
  if (/[\uac00-\ud7af]/u.test(text)) {
    return "ko";
  }
  return "zh";
}

function sortFrequencies(frequencies: TermFrequency[]): TermFrequency[] {
  return frequencies.sort((a, b) => {
    if (b.count !== a.count) {
      return b.count - a.count;
    }
    return a.term.localeCompare(b.term);
  });
}

interface IntlSegment {
  segment: string;
  isWordLike?: boolean;
}

interface IntlSegmenter {
  segment(input: string): Iterable<IntlSegment>;
}
