/**
 * Best-effort masking for AI, not for donating parser samples. Measurements, units,
 * bounds and specimen dates must remain usable. Never write masked text into the record.
 * On unknown layouts the person remains the final check before submitting a lab report.
 */
import { getSetting } from './settings.js';

const escape = s => s.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, '\\$&');
const mask = '[…]';
const labeled = /(?<![\p{L}\d])(?:ф\.?\s*и\.?\s*о\.?|фамилия|пациент(?:ка)?|пациент[ау]|дата\s*рождения|д[.\/]р\.?|телефон|тел\.|адрес|e-?mail|полис|снилс|паспорт|мед\.?\s*карта|регистрационный\s*номер|номер\s*(?:карты|заказа|пробы|заявки|направления)|(?:заказ|карта|проба|заявка)\s*(?:№|#|:)|штрих[ -]?код|patient(?:\s+(?:name|id))?|name\s*:|dob|date\s+of\s+birth|birth\s*date|address|phone|mobile|insurance|medical\s+record|mrn|barcode|(?:order|sample|accession|report)\s*(?:number|no\.?|id|#))(?!\p{L})/iu;
const specimen = /(?:дата\s+(?:взятия|забора|исследования|сдачи|выдачи|поступления)|collection date|collected|reported|specimen date)\s*:?\s*(?:\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{4}-\d\d-\d\d)(?:\s+\d\d?:\d\d)?/ig;
// Unlabelled three-part Russian names and surnames with initials.
const fullName = /(?<!\p{L})\p{Lu}[\p{L}-]{1,60}[ \t]+\p{Lu}[\p{L}-]{1,60}[ \t]+\p{Lu}[\p{L}-]{1,60}(?:вич|вна|ВИЧ|ВНА)(?!\p{L})/gu;
const initials = /(?<!\p{L})\p{Lu}[\p{L}-]{1,60}[ \t]+\p{Lu}\.[ \t]*\p{Lu}\.(?!\p{L})/gu;

export function maskAiText(input, { lab = false } = {}) {
  const names = [getSetting('patient_name'), getSetting('patient_call_name')].filter(Boolean)
    .flatMap(s => s.split(/\s+/)).filter(s => s.length >= 3);
  const known = names.length ? new RegExp('(?<![\\p{L}\\d])(?:' + names.map(escape).join('|') + ')(?![\\p{L}\\d])', 'giu') : null;
  const [y, m, d] = (getSetting('patient_birth') || '').split('-');
  const birth = y && m && d ? new RegExp('\\b(?:' + [y,m,d].map(escape).join('[./-]') + '|' + [d,m,y].map(escape).join('[./-]') + ')\\b', 'g') : null;
  let hideNext = false;
  return String(input).replace(/\r\n?/g, '\n').split('\n').map(line => {
    if (known) line = line.replace(known, mask);
    if (birth) line = line.replace(birth, mask);
    if (lab && line.trim()) {
      const match = labeled.exec(line);
      const wasLabel = hideNext;
      hideNext = !!match && !line.slice(0, match.index).trim() && /^[\s:№#-]*$/.test(line.slice(match.index + match[0].length));
      if (match || wasLabel) return (line.match(specimen) || []).join(' ') || mask;
    }
    return line
      .replace(/https?:\/\/\S+|[^\s@]{1,128}@[^\s@]{1,128}\.[^\s@]{1,32}/gi, mask)
      .replace(/(?<!\d)(?:\+?7|8)[ (.-]*\d{3}[ )-]*\d{3}[- ]?\d{2}[- ]?\d{2}(?!\d)/g, mask)
      .replace(/(?<!\d)\d{3}-\d{3}-\d{3}[ -]?\d{2}(?!\d)/g, mask)
      .replace(fullName, mask).replace(initials, mask)
      .replace(/(?:№|#)\s*[\p{L}\d][\p{L}\d/-]{3,}|(?<![\d.,])\d{8,}(?![\d.,])/gu, mask);
  }).join('\n').trim();
}
