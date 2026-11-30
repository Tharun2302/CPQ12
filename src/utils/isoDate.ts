// Built from local date parts so a time zone or daylight-saving change cannot shift the result by a day
export function dayAfterIso(isoDate: string | null | undefined): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate || '');
  if (!match) return undefined;
  const next = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + 1);
  if (isNaN(next.getTime())) return undefined;
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`;
}
