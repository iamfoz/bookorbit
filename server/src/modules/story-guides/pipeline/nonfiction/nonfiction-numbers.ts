import { nonFictionLexicon } from './nonfiction-lexicon';

/**
 * The numbers of a text, read so that "fifty-six" and "56", or "one-ninth" and "1/9", are one.
 * Digits are read in every language, number words only where the language has a list of them here.
 */
interface NumberWords {
  /** Zero to nineteen. */
  small: ReadonlyMap<string, number>;
  tens: ReadonlyMap<string, number>;
  scales: ReadonlyMap<string, number>;
  /** "Third" to "thousandth", as an ordinal and as the name of a part; "first" and "second" name no part. */
  ordinals: ReadonlyMap<string, number>;
  /** What stands after a tens word alone to make one more ordinal ("thirty-second"). */
  lastOrdinals: ReadonlyMap<string, number>;
  /** Words that hold a number without stating it as one ("thrice"). */
  hinted: ReadonlyMap<string, number>;
}

const listed = (list: string, from = 0, step = 1) => new Map(list.split(' ').map((word, index): [string, number] => [word, from + index * step]));

const EN_NUMBER_WORDS: NumberWords = {
  small: listed('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'),
  tens: listed('twenty thirty forty fifty sixty seventy eighty ninety', 20, 10),
  scales: new Map([
    ['hundred', 100],
    ['thousand', 1000],
    ['million', 1e6],
    ['billion', 1e9],
  ]),
  ordinals: new Map([
    ...listed(
      'third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth',
      3,
    ),
    ...listed('twentieth thirtieth fortieth fiftieth sixtieth seventieth eightieth ninetieth', 20, 10),
    ['hundredth', 100],
    ['thousandth', 1000],
    ['millionth', 1e6],
  ]),
  lastOrdinals: new Map([
    ['first', 1],
    ['second', 2],
  ]),
  hinted: new Map([
    ['thrice', 3],
    ['triple', 3],
    ['treble', 3],
    ['threefold', 3],
    ['quadruple', 4],
    ['fourfold', 4],
    ['fivefold', 5],
    ['tenfold', 10],
    ['hundredfold', 100],
    ['thousandfold', 1000],
    ['fortnight', 14],
    ['dozens', 12],
    ['score', 20],
    ['century', 100],
  ]),
};

const NUMBER_WORDS = new Map([['en', EN_NUMBER_WORDS]]);

/** The endings of an ordinal written in digits ("14th", "18e"). */
const ORDINAL_ENDING = /^(?:st|nd|rd|th|er|re|e|[\u00BA\u00AA])(?![\p{L}\p{N}])/iu;
/** A space parts groups of three digits only where no digit stands beside them ("200 000"). */
const TOKEN = /\d{1,3}(?: \d{3})+(?!\d|[.,]\d)|\d+(?:[.,'\u2019\u00A0\u202F]\d+)*|\p{L}+/gu;
const ROMAN = /(?<![\p{L}\p{N}])(?=[IVXLCDM]{2})M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})(?=e?(?![\p{L}\p{N}]))/gu;
const ROMAN_VALUES: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
/** A language with no number words here may spell a smaller number out, where it cannot be looked for. */
const SPELLED_UP_TO = 12;

/** A number a text states: its words, and every value they can be read as ("1.125" is two in some languages). */
export interface StatedNumber {
  text: string;
  values: number[];
}

interface Token {
  text: string;
  start: number;
  end: number;
  /** What stands between it and the token before it is a space or a hyphen only. */
  joined: boolean;
  values: number[] | null;
}

const same = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a));

/** Digits of any script as 0 to 9, and a fraction in one sign as its two numbers ("3\u00BC" is "3 1/4"). */
function plainDigits(text: string): string {
  return text
    .replace(/(\d?)([\u00BC-\u00BE\u2150-\u215E])/gu, (_, before: string, sign: string) => `${before}${before ? ' ' : ''}${sign.normalize('NFKC')}`)
    .replace(/\u2044/gu, '/')
    .replace(/(?![0-9])\p{Nd}/gu, (digit) => {
      const wide = digit.normalize('NFKC');
      if (/^[0-9]$/u.test(wide)) return wide;
      const code = digit.codePointAt(0)!;
      let first = code;
      while (/^\p{Nd}$/u.test(String.fromCodePoint(first - 1))) first--;
      return String((code - first) % 10);
    });
}

/** What a run of digits can stand for: marks before groups of three may part thousands, a single one may be the decimal point. */
function digitValues(text: string, english: boolean): number[] {
  const values: number[] = [];
  const grouped = /^\d{1,3}(?:[.,'\u2019 \u00A0\u202F]\d{3})+$/u.test(text);
  if (grouped && !(english && /^\d+\.\d+$/u.test(text))) values.push(Number(text.replace(/\D/gu, '')));
  if (/^\d+(?:[.,]\d+)?$/u.test(text) && !(english && grouped && text.includes(','))) values.push(Number(text.replace(',', '.')));
  return values.length > 0 ? values : text.split(/\D/u).map(Number);
}

function tokensOf(text: string, english: boolean): Token[] {
  let last = 0;
  return Array.from(text.matchAll(TOKEN), (match) => {
    const start = match.index;
    const joined = last > 0 && /^(?:[^\S\n]+|[-\u2010\u2011])$/u.test(text.slice(last, start));
    last = start + match[0].length;
    return { text: match[0].toLowerCase(), start, end: last, joined, values: /^\d/u.test(match[0]) ? digitValues(match[0], english) : null };
  }).map((token, index, all) => {
    // The second year of "1742-48" or "1742-8" is 1748 as well.
    const before = all[index - 1];
    const range =
      /^\d\d?$/u.test(token.text) && /^\d{4}$/u.test(before?.text ?? '') && /^[-\u2010-\u2013]$/u.test(text.slice(before.end, token.start));
    return range ? { ...token, values: [...token.values!, Number(before.text.slice(0, -token.text.length) + token.text)] } : token;
  });
}

/** Reads the numbers of a text in turn. `held` also gives what only hints at a number: ordinals, a bare "quarter", the parts of a longer number. */
function readNumbers(raw: string, language: string | null | undefined, held: boolean): StatedNumber[] {
  const key = nonFictionLexicon(language).language;
  const words = NUMBER_WORDS.get(key);
  const text = plainDigits(raw);
  const tokens = tokensOf(text, key === 'en');
  const out: StatedNumber[] = [];
  const hint = (...values: number[]) => {
    if (held) out.push({ text: '', values });
  };
  const word = (at: number) => (at < tokens.length && !tokens[at].values ? tokens[at].text : '');
  const follows = (at: number) => at < tokens.length && tokens[at].joined;

  /** The part a word names, from `at` on ("fifths", "thirty-second"), with the token after it. */
  const partAt = (at: number): { of: number; next: number } | null => {
    const name = word(at);
    if (!words || !name) return null;
    if (/^hal(?:f|ves)$/u.test(name)) return { of: 2, next: at + 1 };
    if (/^quarters?$/u.test(name)) return { of: 4, next: at + 1 };
    const tens = words.tens.get(name);
    const last = tens !== undefined && follows(at + 1) ? word(at + 1).replace(/s$/u, '') : '';
    const unit = words.lastOrdinals.get(last) ?? words.ordinals.get(last);
    if (tens !== undefined) return unit !== undefined && unit < 10 ? { of: tens + unit, next: at + 2 } : null;
    const of = words.ordinals.get(name.replace(/s$/u, ''));
    return of === undefined ? null : { of, next: at + 1 };
  };

  /** What the half, other part or mixed number before `at` is counted in: "half a million", "a quarter of a million", "two and a half million". */
  const scaleAt = (at: number, after: 'half' | 'part' | 'number'): { by: number; next: number } | null => {
    let index = at;
    if (after !== 'number' && word(index) === 'of') index++;
    if (after !== 'number' && (after === 'half' || index > at) && /^an?$/u.test(word(index))) index++;
    else if (after === 'part') return null;
    for (let token = at; token <= index; token++) if (!follows(token)) return null;
    const by = word(index) === 'dozen' ? 12 : words?.scales.get(word(index).replace(/s$/u, ''));
    return by === undefined ? null : { by, next: index + 1 };
  };

  /** A whole number from `at` on, in words, in digits or in both ("12 million"). */
  const wholeAt = (at: number): { values: number[]; next: number } | null => {
    let index = at;
    let total = 0;
    let current: number | null = null;
    let last: 'digits' | 'small' | 'teen' | 'tens' | 'scale' | null = null;
    const first = tokens[at];
    if (first.values) {
      if (!words || !follows(at + 1) || !words.scales.has(word(at + 1).replace(/s$/u, ''))) return { values: first.values, next: at + 1 };
      current = first.values[0];
      last = 'digits';
      index++;
    } else if (!words) return null;
    else if (/^an?$/u.test(first.text) && follows(at + 1) && (words.scales.has(word(at + 1)) || word(at + 1) === 'dozen')) index++;
    for (; index < tokens.length; index++) {
      if (index > at && !follows(index)) break;
      const name = word(index);
      const small = words.small.get(name);
      const tens = words.tens.get(name);
      // "Thousands" alone is no number, but "three thousands" is.
      const scale = words.scales.get(name) ?? (last !== null && last !== 'scale' ? words.scales.get(name.replace(/s$/u, '')) : undefined);
      const open = current === null || last === 'scale';
      const scores = words.small.get(/^(\p{L}+)score$/u.exec(name)?.[1] ?? '');
      if (tens !== undefined && partAt(index)) break;
      if (small !== undefined && (open || (last === 'tens' && small > 0 && small < 10))) {
        current = (current ?? 0) + small;
        last = small > 9 ? 'teen' : 'small';
      } else if (tens !== undefined && (open || last === 'teen')) {
        current = last === 'teen' ? current! * 100 + tens : (current ?? 0) + tens;
        last = 'tens';
      } else if (scale !== undefined) {
        if (scale === 100) current = (current || 1) * 100;
        else {
          total += (current || 1) * scale;
          current = 0;
        }
        last = 'scale';
      } else if (scores !== undefined && open) {
        current = (current ?? 0) + scores * 20;
        last = 'scale';
      } else if (name === 'score' && last === 'small') {
        current = current! * 20;
        last = 'scale';
      } else if (name === 'dozen' && last !== 'scale') {
        current = (current ?? 1) * 12;
        last = 'scale';
      } else if (name === 'and' && last === 'scale' && follows(index + 1) && (words.small.has(word(index + 1)) || words.tens.has(word(index + 1)))) {
        if (partAt(index + 1) || partAt(index + 2)) break;
      } else break;
    }
    return last === null ? null : { values: [total + (current ?? 0)], next: index };
  };

  for (let at = 0; at < tokens.length;) {
    const from = tokens[at].start;
    const say = (values: number[], next: number) => {
      out.push({ text: text.slice(from, tokens[next - 1].end), values });
      at = next;
    };
    const ending = tokens[at].values ? text.slice(tokens[at].end) : '';
    if (tokens[at].values && (ORDINAL_ENDING.test(ending) || /^'?s(?![\p{L}\p{N}])/u.test(ending))) {
      hint(...tokens[at].values!);
      at++;
      continue;
    }
    const part = partAt(at);
    if (part) {
      const scaled = scaleAt(part.next, part.of === 2 ? 'half' : 'part');
      if (scaled) {
        say([scaled.by / part.of], scaled.next);
        continue;
      }
      hint(part.of);
      hint(1 / part.of);
      at = part.next;
      continue;
    }
    const whole = wholeAt(at);
    if (!whole) {
      const hinted = words?.hinted.get(tokens[at].text) ?? words?.scales.get(tokens[at].text.replace(/s$/u, ''));
      if (hinted !== undefined) hint(hinted);
      at++;
      continue;
    }
    const { values, next } = whole;
    if (/\D/u.test(tokens[at].text) && tokens[at].values) hint(...tokens[at].text.split(/\D/u).map(Number));
    const slash = (index: number) => index + 1 < tokens.length && text.slice(tokens[index].end, tokens[index + 1].start).trim() === '/';
    const fraction = (index: number) => {
      if (!tokens[index]?.values || !tokens[index + 1]?.values || !slash(index)) return null;
      const [over, under] = [tokens[index].values![0], tokens[index + 1].values![0]];
      return over < under ? over / under : null;
    };
    const own = next === at + 1 ? fraction(at) : null;
    if (own !== null) {
      say([own], at + 2);
      continue;
    }
    const mixed = follows(next) ? fraction(next) : null;
    if (mixed !== null) {
      hint(...values);
      const scaled = scaleAt(next + 2, 'number');
      say([(values[0] + mixed) * (scaled?.by ?? 1)], scaled?.next ?? next + 2);
      continue;
    }
    if (words && follows(next)) {
      const parts = partAt(next);
      if (parts) {
        const scaled = scaleAt(parts.next, 'part');
        say([(values[0] * (scaled?.by ?? 1)) / parts.of], scaled?.next ?? parts.next);
        continue;
      }
      const tens = values[0] > 0 && values[0] < 10 && word(next) === 'and' && follows(next + 1) ? words.tens.get(word(next + 1)) : undefined;
      if (tens !== undefined && !partAt(next + 1) && !(follows(next + 2) && words.small.has(word(next + 2)))) {
        // "Five and twenty" is one number or two: each can also be the whole.
        say([values[0], tens + values[0]], next);
        out.push({ text: tokens[next + 1].text, values: [tens, tens + values[0]] });
        at = next + 2;
        continue;
      }
      if (word(next) === 'and' && follows(next + 1)) {
        const count = /^an?$/u.test(word(next + 1)) ? 1 : words.small.get(word(next + 1));
        const more = count !== undefined && follows(next + 2) ? partAt(next + 2) : null;
        const bare = partAt(next + 1);
        if (more || bare) {
          hint(...values);
          const over = more ? count! / more.of : 1 / bare!.of;
          const end = (more ?? bare)!.next;
          const scaled = scaleAt(end, 'number');
          // "A million and a half" is half a million more, and seldom half of one.
          const own = (next > at + 1 && words.scales.get(word(next - 1))) || 1;
          say(
            scaled ? [(values[0] + over) * scaled.by] : own >= 1000 ? [values[0] + over, values[0] + over * own] : [values[0] + over],
            scaled?.next ?? end,
          );
          continue;
        }
      }
    }
    say(values, next);
  }
  if (held) {
    for (const match of text.matchAll(ROMAN)) {
      const letters = Array.from(match[0], (letter) => ROMAN_VALUES[letter]);
      hint(letters.reduce((sum, value, index) => sum + (value < (letters[index + 1] ?? 0) ? -value : value), 0));
    }
  }
  return out;
}

/**
 * The numbers a sentence states that stand in none of the `sources`, as it writes them. One and two
 * are left aside, and so are ordinals, decades and a bare "half" or "quarter": they are as often
 * plain words. In a language with no number words here a small number is left aside as well, and
 * every number when the `quote` the sentence rests on has no digit: it may spell them out.
 */
export function numbersNotIn(sentence: string, sources: readonly string[], language: string | null | undefined, quote?: string): string[] {
  const words = NUMBER_WORDS.has(nonFictionLexicon(language).language);
  if (!words && quote !== undefined && !/\p{Nd}/u.test(quote)) return [];
  const stated = readNumbers(sentence, language, false).filter(
    ({ values }) => !values.some((value) => value === 1 || value === 2 || (!words && Number.isInteger(value) && value <= SPELLED_UP_TO)),
  );
  if (stated.length === 0) return [];
  const held = sources.flatMap((source) => readNumbers(source, language, true)).flatMap(({ values }) => values);
  return stated.filter(({ values }) => !values.some((value) => held.some((other) => same(value, other)))).map(({ text }) => text);
}
