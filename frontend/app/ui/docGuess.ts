/** Guess date, modality and a title from a file name like "КТ ОГК 03.02.2026.pdf" or "2026-02-03_helix.pdf". */
const MONTHS: Record<string, number> = { янв: 1, фев: 2, мар: 3, апр: 4, май: 5, мая: 5, июн: 6, июл: 7, авг: 8, сен: 9, окт: 10, ноя: 11, дек: 12 };

function calendarDate(year: string, month: string, day: string) {
  const iso = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  const date = new Date(iso + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}

// A document without a date can default to today. An impossible date needs
// the person's correction and must not silently become today's date.
export function guessDate(name: string, fallback: string | null = null): string | null {
  const s = name.toLowerCase();
  let m = s.match(/(?:^|\D)(20\d{2})[-._ ]?(\d{2})[-._ ]?(\d{2})(?!\d)/);
  if (m) return calendarDate(m[1], m[2], m[3]);
  m = s.match(/(?:^|\D)(\d{2})[-._ ](\d{2})[-._ ](20\d{2})(?!\d)/);
  if (m) return calendarDate(m[3], m[2], m[1]);
  m = s.match(/(?:^|\D)(\d{1,2})\s*(янв|фев|мар|апр|ма[йя]|июн|июл|авг|сен|окт|ноя|дек)[а-я]*\.?\s*(20\d{2})(?!\d)/);
  if (m) return calendarDate(m[3], String(MONTHS[m[2]]), m[1]);
  return fallback;
}

export function guessModality(name: string): string | null {
  // JS word boundaries treat Cyrillic letters as punctuation. Match short
  // modality codes as whole tokens, also beside dates and underscores.
  const tokens = name.toLowerCase().replace(/x-ray/g, 'xray').split(/[^\p{L}]+/u);
  if (tokens.some(t => /^(пэт|пэткт|pet|petct)$/.test(t))) return 'ПЭТ-КТ';
  if (tokens.some(t => /^(мрт|mri|mrt)$/.test(t))) return 'МРТ';
  if (tokens.some(t => /^(кт|мскт|ct)$/.test(t))) return 'КТ';
  if (tokens.some(t => /^(узи|ultra|ultrasound)$/.test(t))) return 'УЗИ';
  if (tokens.some(t => /^(рентген|xray$|рг$)/.test(t))) return 'Рентген';
  return null;
}

export function titleFrom(name: string): string {
  return name.replace(/\.[a-z0-9]+$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) || 'Документ';
}
