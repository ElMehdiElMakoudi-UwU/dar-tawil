/*
 * The gifting occasions of the year in Morocco (chocolates and dates), with
 * the window customers buy in. Islamic feasts follow the Umm al-Qura
 * calendar, which can be a day off the moon sighting in Morocco.
 */

// Same as bilan.ts addDays; kept here so the node test runs without a resolver.
const addDays = (date: string, n: number) => new Date(Date.parse(date) + n * 86_400_000).toISOString().slice(0, 10);

const hijriFmt = new Intl.DateTimeFormat("en-u-ca-islamic-umalqura-nu-latn", { timeZone: "UTC", month: "numeric", day: "numeric" });
const hijriOf = (date: string) => {
  const parts = hijriFmt.formatToParts(new Date(`${date}T00:00:00Z`));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return [get("month"), get("day")];
};

/** The n-th Sunday of a month (n = -1: the last one), as YYYY-MM-DD. */
function sunday(y: number, m: number, n: number) {
  const first = new Date(Date.UTC(y, m - 1, 1));
  const firstSunday = 1 + ((7 - first.getUTCDay()) % 7);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const day = n > 0 ? firstSunday + 7 * (n - 1) : firstSunday + 7 * Math.floor((lastDay - firstSunday) / 7);
  return `${y}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

type Rule = ({ day: (y: number) => string } | { hijri: [month: number, day: number] }) & {
  /** Days of buying before and after the occasion's day. */
  before: number; after: number;
};

const rules = {
  newYear: { day: (y) => `${y}-12-31`, before: 11, after: 0 },
  yennayer: { day: (y) => `${y}-01-14`, before: 6, after: 0 },
  valentine: { day: (y) => `${y}-02-14`, before: 7, after: 0 },
  womensDay: { day: (y) => `${y}-03-08`, before: 6, after: 0 },
  ramadan: { hijri: [9, 1], before: 14, after: 10 },
  eidFitr: { hijri: [10, 1], before: 10, after: 1 },
  mothersDay: { day: (y) => sunday(y, 5, -1), before: 7, after: 0 },
  fathersDay: { day: (y) => sunday(y, 6, 3), before: 7, after: 0 },
  eidAdha: { hijri: [12, 10], before: 7, after: 1 },
  hijriNewYear: { hijri: [1, 1], before: 4, after: 0 },
  achoura: { hijri: [1, 10], before: 7, after: 0 },
  mawlid: { hijri: [3, 12], before: 7, after: 0 },
  weddings: { day: (y) => `${y}-07-01`, before: 0, after: 61 },
} satisfies Record<string, Rule>;

export type OccasionKey = keyof typeof rules;
export const occasionKeys = Object.keys(rules) as OccasionKey[];
export const isHijri = (key: OccasionKey) => "hijri" in rules[key];

export type Occasion = { key: OccasionKey; day: string; from: string; to: string };

/** The first time an occasion's buying window is still open on or after `date`. */
export function occurrence(key: OccasionKey, date: string): Occasion {
  const r: Rule = rules[key];
  const earliest = addDays(date, -r.after);
  let day = "";
  if ("hijri" in r) {
    // A Hijri year is 354–355 days: one always falls within 400.
    for (let i = 0; i < 400 && !day; i++) {
      const d = addDays(earliest, i);
      const [m, n] = hijriOf(d);
      if (m === r.hijri[0] && n === r.hijri[1]) day = d;
    }
  } else {
    const y = Number(earliest.slice(0, 4));
    day = r.day(y) >= earliest ? r.day(y) : r.day(y + 1);
  }
  return { key, day, from: addDays(day, -r.before), to: addDays(day, r.after) };
}

/** Every occasion's next window, with last year's, in date order. */
export function upcomingOccasions(today: string) {
  return occasionKeys
    .map((key) => {
      const next = occurrence(key, today);
      // The one before: a year (or a Hijri year) earlier always ends after this.
      const last = occurrence(key, addDays(next.from, -380));
      return { ...next, lastFrom: last.from, lastTo: last.to };
    })
    .sort((a, b) => (a.from < b.from ? -1 : 1));
}
