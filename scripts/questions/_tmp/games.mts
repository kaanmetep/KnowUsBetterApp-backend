import { readFileSync } from "fs";
const { questions: Q } = JSON.parse(readFileSync(new URL("./topics3.json", import.meta.url), "utf8"));
const L = ["en", "tr", "es", "pt", "de", "it", "pl", "fr", "ja", "nl"];
const opt = (q: any, i: number) => Object.fromEntries(L.map((l) => [l, q.answers[`answers_${l}`][i]]));
function make(topic: string, lang: string, names: [string, string], answers: [any, any][], order: number[]) {
  const qs = Q[topic];
  const rounds = order.map((k) => {
    const q = qs[k]; const [a, b] = answers[k]; const text = q.question_type === "text";
    return { question: { ...q.texts, questionType: q.question_type }, isScored: true, isMatched: text ? false : a === b,
      playerAnswers: [{ playerName: names[0], answer: text ? a : opt(q, a) }, { playerName: names[1], answer: text ? b : opt(q, b) }] };
  });
  return { id: "sample", topic_id: topic, chapter: 4, language: lang, percentage: 0, rounds,
    players: names.map((name) => ({ name, aiConsentVersion: 2 })) };
}
// Love: says words / does things; each felt loved by the other's way.
const LOVE: Record<string, [[string, string], string[]]> = {
  tr: [["Ece", "Mert"], ["hastayken sormadan çorba yaptı", "doğum günümde yazdığı konuşma", "her gece yatmadan mesaj atmam", "sabah kahvesini ben yapıyorum"]],
  en: [["Emma", "Jake"], ["made soup when I was sick", "their speech on my birthday", "texting them every night", "I make their coffee every day"]],
  es: [["Lucía", "Diego"], ["me hizo sopa estando enferma", "su discurso en mi cumpleaños", "mensajes cada noche", "le preparo el café cada día"]],
  pt: [["Ana", "Lucas"], ["fez sopa quando fiquei doente", "o discurso no meu aniversário", "mensagem toda noite", "faço o café todo dia"]],
  de: [["Lena", "Jonas"], ["Suppe, als ich krank war", "die Rede zu meinem Geburtstag", "jeden Abend eine Nachricht", "ich mache jeden Morgen Kaffee"]],
  it: [["Giulia", "Marco"], ["la zuppa quando stavo male", "il discorso al mio compleanno", "un messaggio ogni sera", "il caffè ogni mattina"]],
  pl: [["Ola", "Kuba"], ["zupa, gdy byłam chora", "przemowa na moich urodzinach", "wiadomość co wieczór", "codziennie robię kawę"]],
  fr: [["Léa", "Hugo"], ["une soupe quand j'étais malade", "son discours à mon anniv", "un message chaque soir", "le café tous les matins"]],
  ja: [["結衣", "健人"], ["風邪の時に黙ってスープを作ってくれた", "誕生日にみんなの前でのスピーチ", "毎晩寝る前のメッセージ", "毎朝コーヒーを入れてること"]],
  nl: [["Sanne", "Daan"], ["soep toen ik ziek was", "de speech op mijn verjaardag", "elke avond een berichtje", "ik zet elke ochtend koffie"]],
};
export const games: Record<string, any> = {};
for (const [lang, [names, t]] of Object.entries(LOVE))
  games[`love_${lang}`] = make("daily_love_language", lang, names, [[0, 2], [0, 2], [0, 4], [0, 4], [0, 2], [0, 2], [t[0], t[1]], [t[2], t[3]]], [3, 0, 6, 2, 4, 1, 7, 5]);
games.conflict_tr = make("daily_conflict", "tr", ["Zeynep", "Can"], [[0, 1], [1, 3], [1, 2], [2, 0], [3, 0], [0, 1],
  ["bulaşık, telefon, annesi", "ses tonu"], ["kavgada instagrama bakması", "eski kavgaları sayıp dökmesi"]], [1, 4, 0, 6, 3, 5, 2, 7]);
games.everyday_tr = make("daily_everyday_life", "tr", ["Selin", "Burak"], [[2, 0], [3, 0], [3, 1], [1, 3], [3, 0], [0, 2],
  ["pazar kahvaltısında dans etmem", "kapıda beni karşılaması"], ["eve gelince 20 dk sessizlik", "yatarken telefonsuz olmak"]], [5, 2, 0, 6, 3, 1, 4, 7]);
