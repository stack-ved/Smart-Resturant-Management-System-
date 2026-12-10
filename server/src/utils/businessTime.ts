export const BUSINESS_TIMEZONE = 'Asia/Kathmandu';

const BUSINESS_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: BUSINESS_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const BUSINESS_PARTS_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: BUSINESS_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

const STRICT_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const STRICT_TIME_REGEX = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;

export interface ParsedBusinessDate {
  year: number;
  month: number;
  day: number;
}

export interface BusinessDayUtcRange {
  startDate: string;
  endDate: string;
  startUtcMs: number;
  endUtcMs: number;
  startUtcIso: string;
  endUtcIso: string;
}

export class BusinessTimeError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'BusinessTimeError';
    this.status = status;
  }
}

export function parseBusinessDateStrict(dateStr: string): ParsedBusinessDate {
  const match = STRICT_DATE_REGEX.exec(dateStr.trim());
  if (!match) {
    throw new BusinessTimeError(`Invalid calendar date: ${dateStr}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    throw new BusinessTimeError(`Invalid calendar date: ${dateStr}`);
  }

  return { year, month, day };
}

function getZonePartsAtUtcMs(utcMs: number): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const parts = BUSINESS_PARTS_FORMATTER.formatToParts(new Date(utcMs));
  const map: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = Number(part.value);
    }
  }
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: map.hour === 24 ? 0 : map.hour,
    minute: map.minute,
    second: map.second,
  };
}

function getTimeZoneOffsetMsAtUtc(utcMs: number): number {
  const truncatedSecUtcMs = Math.trunc(utcMs / 1000) * 1000;
  const local = getZonePartsAtUtcMs(truncatedSecUtcMs);
  const asUtcMs = Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute,
    local.second,
    0
  );
  return asUtcMs - truncatedSecUtcMs;
}

/**
 * Formats an instant (Date or ISO timestamp) as a YYYY-MM-DD calendar date in Asia/Kathmandu.
 */
export function formatTimestampAsBusinessDate(input: Date | string): string {
  const dt = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(dt.getTime())) {
    throw new BusinessTimeError(`Invalid timestamp: ${String(input)}`);
  }

  const parts = BUSINESS_DATE_FORMATTER.formatToParts(dt);
  let year = '';
  let month = '';
  let day = '';
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  return `${year}-${month}-${day}`;
}

export function getCurrentBusinessDate(now: Date = new Date()): string {
  return formatTimestampAsBusinessDate(now);
}

export function getCurrentBusinessDateCode(now: Date = new Date()): string {
  return getCurrentBusinessDate(now).replace(/-/g, '');
}

export function addDaysToBusinessDate(dateStr: string, deltaDays: number): string {
  const { year, month, day } = parseBusinessDateStrict(dateStr);
  const dt = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const y = String(dt.getUTCFullYear()).padStart(4, '0');
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Computes day of week (0 = Sunday .. 6 = Saturday) for a YYYY-MM-DD calendar date.
 */
export function getBusinessDateDayOfWeek(dateStr: string): number {
  const { year, month, day } = parseBusinessDateStrict(dateStr);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

export function getDaysBetweenBusinessDates(startDateStr: string, endDateStr: string): number {
  const s = parseBusinessDateStrict(startDateStr);
  const e = parseBusinessDateStrict(endDateStr);
  const startUtc = Date.UTC(s.year, s.month - 1, s.day);
  const endUtc = Date.UTC(e.year, e.month - 1, e.day);
  return Math.round((endUtc - startUtc) / 86_400_000);
}

/**
 * Converts a Nepal wall-clock date (YYYY-MM-DD) and time (HH:MM or HH:MM:SS)
 * explicitly in Asia/Kathmandu to UTC epoch milliseconds, independent of host TZ.
 */
export function parseNepalWallClockToUtcMs(dateStr: string, timeStr: string): number {
  const { year, month, day } = parseBusinessDateStrict(dateStr);
  const timeMatch = STRICT_TIME_REGEX.exec(timeStr.trim());
  if (!timeMatch) {
    throw new BusinessTimeError('Invalid time format (expected HH:MM or HH:MM:SS)');
  }

  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const second = timeMatch[3] !== undefined ? Number(timeMatch[3]) : 0;

  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    throw new BusinessTimeError('Invalid time values for Nepal business clock');
  }

  const guessMs = Date.UTC(year, month - 1, day, hour, minute, second, 0);
  const initialOffset = getTimeZoneOffsetMsAtUtc(guessMs);
  let resolvedMs = guessMs - initialOffset;

  // Refine once against actual offset at candidate instant
  const refinedOffset = getTimeZoneOffsetMsAtUtc(resolvedMs);
  if (refinedOffset !== initialOffset) {
    resolvedMs = guessMs - refinedOffset;
  }

  const verified = getZonePartsAtUtcMs(resolvedMs);
  if (
    verified.year !== year ||
    verified.month !== month ||
    verified.day !== day ||
    verified.hour !== hour ||
    verified.minute !== minute ||
    verified.second !== second
  ) {
    throw new BusinessTimeError(`Non-existent wall-clock time in ${BUSINESS_TIMEZONE}`);
  }

  return resolvedMs;
}

/**
 * Computes half-open [startUtc, endUtc) UTC bounds corresponding to a Nepal
 * business date or inclusive calendar range [startDate, endDate] in Asia/Kathmandu.
 */
export function getBusinessDayUtcRange(
  startDateStr: string,
  endDateStr: string = startDateStr
): BusinessDayUtcRange {
  parseBusinessDateStrict(startDateStr);
  parseBusinessDateStrict(endDateStr);
  if (getDaysBetweenBusinessDates(startDateStr, endDateStr) < 0) {
    throw new BusinessTimeError('startDate cannot be after endDate');
  }

  const nextDayAfterEnd = addDaysToBusinessDate(endDateStr, 1);
  const startUtcMs = parseNepalWallClockToUtcMs(startDateStr, '00:00:00');
  const endUtcMs = parseNepalWallClockToUtcMs(nextDayAfterEnd, '00:00:00');

  return {
    startDate: startDateStr,
    endDate: endDateStr,
    startUtcMs,
    endUtcMs,
    startUtcIso: new Date(startUtcMs).toISOString(),
    endUtcIso: new Date(endUtcMs).toISOString(),
  };
}
