import test from 'node:test';
import assert from 'node:assert/strict';
import { guessDate, guessModality } from '../app/ui/docGuess.ts';

test('batch upload recognizes separated modality codes, including Cyrillic, without matching ordinary words', () => {
  for (const [file, modality] of [
    ['КТ.pdf', 'КТ'], ['ОГК_КТ-31.12.2025.pdf', 'КТ'], ['МРТ20250203.pdf', 'МРТ'],
    ['PET-CT 2026.pdf', 'ПЭТ-КТ'], ['ПЭТ-КТ.pdf', 'ПЭТ-КТ'], ['УЗИ.pdf', 'УЗИ'],
    ['x-ray.png', 'Рентген'], ['РГ 20 мая 2025.pdf', 'Рентген'], ['Рентгенография.pdf', 'Рентген'],
    ['Хирургия.pdf', null], ['Аллергия.pdf', null], ['Акт обследования.pdf', null], ['appetite.pdf', null],
  ]) assert.equal(guessModality(file), modality, file);
});

test('batch upload distinguishes an absent date from a date that needs correction', () => {
  const fallback = '2026-03-04';
  for (const [file, expected] of [
    ['20240229.pdf', '2024-02-29'], ['МРТ_29.02.2024.pdf', '2024-02-29'],
    ['КТ-2025-02-28.pdf', '2025-02-28'], ['РГ 1 мая 2025.pdf', '2025-05-01'],
    ['КТ-31.02.2025.pdf', null], ['2025-02-29.pdf', null], ['31 апреля 2026.pdf', null],
    ['Отчёт.pdf', fallback], ['120250203456.pdf', fallback],
  ]) assert.equal(guessDate(file, fallback), expected, file);
});
