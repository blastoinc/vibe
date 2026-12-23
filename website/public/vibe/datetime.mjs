import { localeFor, atTimeWord } from './languages.mjs';

function instant(value) {
  if (typeof value === 'string') {
    if (/^\d{4}-\d\d-\d\d$/.test(value)) return { date: new Date(value + 'T12:00:00Z'), timeZone: 'UTC' };
    if (/^\d\d:\d\d$/.test(value)) return { date: new Date('2000-01-01T' + value + ':00Z'), timeZone: 'UTC' };
  }
  return { date: new Date(value) };
}

function format(value, lang, options) {
  const { date, timeZone } = instant(value);
  if (!Number.isFinite(date.getTime())) return '';
  return new Intl.DateTimeFormat(localeFor(lang), { ...options, timeZone }).format(date);
}

export function formatDate(value, lang, style = 'medium') {
  return format(value, lang, { dateStyle: style });
}

export function formatTime(value, lang, timeFormat) {
  const hour12 = timeFormat === '12h' ? true : timeFormat === '24h' ? false : undefined;
  return format(value, lang, { hour: 'numeric', minute: '2-digit', hour12 });
}

export function formatDateTime(value, lang, { dateStyle, timeFormat } = {}) {
  const date = formatDate(value, lang, dateStyle);
  return date && [date, atTimeWord(lang), formatTime(value, lang, timeFormat)].join(' ');
}

export function formatRelativeTime(value, lang, now = Date.now()) {
  const seconds = (instant(value).date - now) / 1000;
  if (!Number.isFinite(seconds)) return '';
  const [unit, size] = [['year', 31536000], ['month', 2592000], ['day', 86400],
    ['hour', 3600], ['minute', 60], ['second', 1]].find(([, n]) => Math.abs(seconds) >= n) ?? ['second', 1];
  return new Intl.RelativeTimeFormat(localeFor(lang), { numeric: 'auto' }).format(Math.round(seconds / size), unit);
}

export function localTimeZone() {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}
