// Progression systems are made for a range of athletes (min–max, either may be open).
import { t } from './i18n.js';

export function rangeLabel(p) {
  const min = p.min_athletes;
  const max = p.max_athletes;
  if (min && max) return t('athletes.range', { min, max });
  if (min) return t('athletes.from', { min });
  if (max) return t('athletes.upTo', { max });
  return '';
}

export const hasRange = (p) => Boolean(p && (p.min_athletes || p.max_athletes));

export const inRange = (p, n) =>
  (!p.min_athletes || n >= p.min_athletes) && (!p.max_athletes || n <= p.max_athletes);

// "Heats 10, Semi-final 5, Final"
export const phaseSummary = (phases) => phases.map((ph, i) =>
  (i < phases.length - 1 && ph.advance_count ? `${ph.name} ${ph.advance_count}` : ph.name)).join(', ');
