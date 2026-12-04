import { LANGS, type Lang } from "../languages.js";

/**
 * Draw It's letter guessing: instead of picking from four words, the guesser
 * builds the word from a pool of letter tiles (the word's own letters plus a
 * few decoys from its look-alikes), one empty slot per letter.
 *
 * The room carries one board per drawer and language, as one short string
 * "<shape>|<tiles>|<check>" (rooms go out whole, so it's kept small): the
 * word's shape ("___ _______"), the shuffled tiles ("ZAMKBUKEPTŞUTK", one
 * letter each) and a check: letterCheck(salt, word's letters), salt being
 * "<drawId>|<drawerSeat>|<lang>". The app compares a full row against it, so
 * a wrong row shakes at once and the guesser tries again. It only spares a
 * round trip; the server checks the guess against the secret word itself
 * when the round ends.
 *
 * Japanese keeps the four options (kanji words like 鍵 or 傘 don't split into
 * tiles), and so does a word that doesn't fit a board (too short, too long,
 * odd characters): the app falls back to options wherever a board is missing.
 */

export type DrawLetterBoard = {
  /** The word with each letter as "_"; spaces, hyphens and apostrophes stay. */
  shape: string;
  /** The word's letters and the decoys, shuffled, upper case. */
  tiles: string[];
  /** letterCheck(salt, letters) of the word's letters, in order. */
  check: string;
};

/** Boards by language, each encoded (encodeLetterBoard). */
export type DrawLetterBoards = Partial<Record<Lang, string>>;

export const letterSalt = (drawId: string, drawerSeat: number, lang: Lang) =>
  `${drawId}|${drawerSeat}|${lang}`;

export const encodeLetterBoard = (board: DrawLetterBoard) =>
  `${board.shape}|${board.tiles.join("")}|${board.check}`;

export function decodeLetterBoard(value: unknown): DrawLetterBoard | null {
  if (typeof value !== "string") return null;
  const parts = value.split("|");
  if (parts.length !== 3) return null;
  const [shape, tiles, check] = parts;
  return { shape, tiles: Array.from(tiles), check };
}

/** Languages that guess with letters; the rest keep the options. */
export const LETTER_LANGS: readonly Lang[] = LANGS.filter((lang) => lang !== "ja");

export const MIN_WORD_LETTERS = 2;
/** Longest word on the board ("cappellino da festa" has 17 letters). */
export const MAX_WORD_LETTERS = 18;
/** Tiles on the board: two rows, or three for the longest words. */
export const MIN_TILES = 10;
export const MAX_TILES = 21;
const DECOYS = 4;

/** Characters a word may have besides letters; they show on the board as they are. */
const FIXED = /^[ '\-]$/;
const LETTER = /^\p{L}$/u;

/**
 * Filler decoys when the look-alikes don't bring enough: common letters of
 * each language, most common first.
 */
const COMMON: Record<Lang, string> = {
  en: "EARIOTNSLCUDPMHGBFYWK",
  tr: "AEİNRLIKDMYUTSBOÜŞZGÇHĞVCÖP",
  es: "EAOSRNIDLCTUMPBGVYHF",
  pt: "AEOSRIDMNTCULPVGHBF",
  de: "ENISRATDHULCGMOBWFKZ",
  it: "EAIONLRTSCDPUMVGHFBZ",
  pl: "AIOEZNRWSCTKYDPMUJLŁB",
  fr: "EASITNRULODCMPÉVFBGH",
  ja: "",
  nl: "ENATIRODSLGVHKMUBPWJZ",
};

const upper = (text: string, lang: Lang) => text.normalize("NFC").trim().toLocaleUpperCase(lang);

/**
 * The word as the board shows it: upper case, letters split out. Null when it
 * can't go on a board (see the limits above).
 */
export function boardWord(
  text: string | null | undefined,
  lang: Lang,
): { shape: string; letters: string[] } | null {
  if (!text || !LETTER_LANGS.includes(lang)) return null;
  const chars = Array.from(upper(text, lang).replace(/\s+/g, " "));
  const letters: string[] = [];
  let shape = "";
  for (const char of chars) {
    if (LETTER.test(char)) {
      letters.push(char);
      shape += "_";
    } else if (FIXED.test(char)) {
      shape += char;
    } else {
      return null;
    }
  }
  if (letters.length < MIN_WORD_LETTERS || letters.length > MAX_WORD_LETTERS) return null;
  return { shape, letters };
}

/** The word's letters only, in order: what a guess is compared by. */
export function guessLetters(text: string, lang: Lang): string {
  return Array.from(upper(text, lang))
    .filter((char) => LETTER.test(char))
    .join("");
}

/** 32-bit FNV-1a over UTF-16 code units, as hex: the app computes the same. */
export function letterCheck(salt: string, letters: string): string {
  const text = `${salt}|${letters}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function shuffle<T>(items: T[], random: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * One drawer's board in one language: the word's letters plus decoys, taken
 * from the look-alikes first ("pizza" gets letters of "cookie", "pie",
 * "pancake"), then from the language's common letters.
 */
export function buildLetterBoard(
  word: string,
  lookAlikes: string[],
  lang: Lang,
  salt: string,
  random: () => number = Math.random,
): DrawLetterBoard | null {
  const parsed = boardWord(word, lang);
  if (!parsed) return null;
  const { shape, letters } = parsed;
  const total = Math.min(MAX_TILES, Math.max(MIN_TILES, letters.length + DECOYS));
  const wanted = total - letters.length;

  const fromLookAlikes = shuffle(
    lookAlikes.flatMap((text) => Array.from(upper(text, lang)).filter((c) => LETTER.test(c))),
    random,
  );
  const decoys: string[] = [];
  // Look-alike letters first, but not too many of one letter.
  for (const letter of fromLookAlikes) {
    if (decoys.length >= wanted) break;
    if (decoys.filter((d) => d === letter).length >= 2) continue;
    decoys.push(letter);
  }
  const common = Array.from(COMMON[lang] || COMMON.en);
  for (let i = 0; decoys.length < wanted && i < 200; i++) {
    // Leans to the common end of the list.
    const pick = common[Math.floor(random() * random() * common.length)];
    if (decoys.filter((d) => d === pick).length >= 2) continue;
    decoys.push(pick);
  }

  // Never hand over the word already spelled out from the first tile.
  let tiles = shuffle([...letters, ...decoys], random);
  for (let i = 0; i < 5 && tiles.slice(0, letters.length).join("") === letters.join(""); i++) {
    tiles = shuffle(tiles, random);
  }
  return { shape, tiles, check: letterCheck(salt, letters.join("")) };
}

/** A letter guess, parsed: see encodeLetterGuess. */
export type LetterGuess = { ms: number; tries: number; lang: Lang; attempt: string };

const LETTER_GUESS = /^t:(\d{1,9}):(\d{1,3}):([a-z]{2}):(.*)$/su;
/** A board row as the app sends it: letters and the shape's fixed characters. */
const ATTEMPT = /^[\p{L} '\-]{0,48}$/u;

/**
 * "t:<ms>:<tries>:<lang>:<row>": the row the guesser ended on (the right
 * word, or the last full wrong row, or "" for a pass), how many full rows
 * were wrong before it and how long it took (stats only, it scores nothing).
 */
export function parseLetterGuess(value: unknown): LetterGuess | null {
  if (typeof value !== "string") return null;
  const match = LETTER_GUESS.exec(value.trim());
  if (!match) return null;
  const lang = match[3] as Lang;
  if (!(LANGS as readonly string[]).includes(lang)) return null;
  const attempt = match[4].normalize("NFC").trim();
  if (!ATTEMPT.test(attempt)) return null;
  return { ms: Number(match[1]), tries: Number(match[2]), lang, attempt };
}

export const encodeLetterGuess = (guess: LetterGuess) =>
  `t:${guess.ms}:${guess.tries}:${guess.lang}:${guess.attempt}`;

/** Whether a letter guess spells the word (in the guesser's language). */
export function letterGuessIsRight(
  guess: LetterGuess,
  word: Partial<Record<Lang, string>> | null | undefined,
): boolean {
  const target = word?.[guess.lang] || word?.en;
  if (!target || !guess.attempt) return false;
  const wanted = guessLetters(target, guess.lang);
  return wanted.length > 0 && guessLetters(guess.attempt, guess.lang) === wanted;
}
