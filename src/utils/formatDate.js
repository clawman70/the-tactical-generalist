/**
 * Show a stored YYYY-MM-DD date as readable text, e.g. "December 17, 2026".
 *
 * JavaScript reads "2026-12-17" as midnight in London (UTC). Shown in US time that is still
 * the evening of the 16th, so without `timeZone: 'UTC'` every date appears one day early.
 */
export function formatDate(date, month = 'long') {
  return new Date(date).toLocaleDateString('en-US', {
    month,
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}
