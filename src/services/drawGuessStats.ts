import type { Question, Room } from "../types.js";
import { parseLetterGuess } from "../utils/drawLetters.js";
import { guessOption, parseDrawGuess, type DrawAnswer } from "../utils/draw.js";
import { captureServerEvent } from "./analytics.js";

/**
 * Draw It: one "server_draw_guess" per guess at a drawing, so it shows which
 * words are guessed too easily or never, and how letter guessing compares
 * with the options. Stats only; nothing here changes the game.
 */
export function reportDrawGuesses(
  room: Room,
  question: Question,
  secrets: [DrawAnswer & { wordId?: string }, DrawAnswer & { wordId?: string }],
  guesses: [unknown, unknown],
  right: [boolean, boolean],
): void {
  try {
    const info = question.drawIt;
    if (info?.phase !== "guess") return;
    const seats = room.players.slice(0, 2);
    const singlePhone = room.players.some((p) => !!p.localOf);
    for (const guesser of [0, 1] as const) {
      const drawer = 1 - guesser;
      // A blank page has nothing to guess.
      if (!info.drawings?.[drawer]) continue;
      const stored = parseDrawGuess(guesses[guesser]);
      const letters = stored ? parseLetterGuess(stored) : null;
      const option = guessOption(stored);
      captureServerEvent(
        "server_draw_guess",
        { socketId: seats[guesser]?.id },
        {
          room_code: room.roomCode,
          turn: info.turn,
          word_id: secrets[drawer].wordId ?? null,
          word_en: secrets[drawer].word?.en ?? null,
          input: letters ? "letters" : option !== null ? "options" : "none",
          right: right[guesser],
          passed: letters ? letters.attempt === "" : null,
          wrong_rows: letters ? letters.tries : null,
          lang: letters?.lang ?? null,
          guess_ms: letters ? letters.ms : stored && option !== null ? Number(stored.split(":")[1]) : null,
          play_mode: singlePhone ? "single_phone" : "two_phones",
        },
      );
    }
  } catch (error) {
    console.error("Couldn't report draw guesses:", error);
  }
}
