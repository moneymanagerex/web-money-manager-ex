/**
 * Recurrence and date math for PocketMMEX schedules.
 *
 * The encoding follows MMEX `BILLSDEPOSITS_V1`:
 *   REPEATS         = repeat_mode * 100 + repeat_frequency
 *   NUMOCCURRENCES  = -1 (unlimited) or the remaining occurrence count.
 *                     For the "in/every N days|months" frequencies it is the
 *                     interval N instead of a count.
 *
 * Frequency codes and the "in/every N" NUMOCCURRENCES reuse come from the
 * canonical MMEX dialog/model code (see `docs/schedule-architecture-audit.md`);
 * they are shared with MMEX desktop and Android MMEX.
 *
 * All functions are pure (no DOM, no global state) and operate on ISO dates in
 * UTC so that local timezones never shift a stored date.
 */

// MMEX repeat frequency codes (`REPEATS % 100`).
export const REPEAT_FREQ = Object.freeze({
  ONCE: 0,
  WEEKLY: 1,
  BIWEEKLY: 2,
  MONTHLY: 3,
  BIMONTHLY: 4,
  QUARTERLY: 5,
  HALF_YEARLY: 6,
  YEARLY: 7,
  FOUR_MONTHS: 8,
  FOUR_WEEKS: 9,
  DAILY: 10,
  IN_X_DAYS: 11,
  IN_X_MONTHS: 12,
  EVERY_X_DAYS: 13,
  EVERY_X_MONTHS: 14,
  MONTHLY_LAST_DAY: 15,
  MONTHLY_LAST_BUSINESS_DAY: 16
});

/**
 * Form/list metadata for every supported frequency.
 * `interval` frequencies store N in NUMOCCURRENCES; `oneShot` frequencies
 * complete the schedule after a single execution.
 */
export const REPEAT_OPTIONS = Object.freeze([
  { value: REPEAT_FREQ.ONCE, label: "Once", oneShot: true },
  { value: REPEAT_FREQ.WEEKLY, label: "Weekly" },
  { value: REPEAT_FREQ.BIWEEKLY, label: "Fortnightly" },
  { value: REPEAT_FREQ.FOUR_WEEKS, label: "Four Weeks" },
  { value: REPEAT_FREQ.DAILY, label: "Daily" },
  { value: REPEAT_FREQ.MONTHLY, label: "Monthly" },
  { value: REPEAT_FREQ.MONTHLY_LAST_DAY, label: "Monthly (last day)" },
  { value: REPEAT_FREQ.MONTHLY_LAST_BUSINESS_DAY, label: "Monthly (last business day)" },
  { value: REPEAT_FREQ.BIMONTHLY, label: "Every 2 Months" },
  { value: REPEAT_FREQ.QUARTERLY, label: "Quarterly" },
  { value: REPEAT_FREQ.FOUR_MONTHS, label: "Four Months" },
  { value: REPEAT_FREQ.HALF_YEARLY, label: "Half-Yearly" },
  { value: REPEAT_FREQ.YEARLY, label: "Yearly" },
  { value: REPEAT_FREQ.IN_X_DAYS, label: "In %s Days", interval: true, oneShot: true, unit: "days" },
  { value: REPEAT_FREQ.IN_X_MONTHS, label: "In %s Months", interval: true, oneShot: true, unit: "months" },
  { value: REPEAT_FREQ.EVERY_X_DAYS, label: "Every %s Days", interval: true, unit: "days" },
  { value: REPEAT_FREQ.EVERY_X_MONTHS, label: "Every %s Months", interval: true, unit: "months" }
]);

const OPTION_BY_VALUE = new Map(REPEAT_OPTIONS.map(option => [option.value, option]));

const MS_PER_DAY = 86400000;

function parseIsoDate(value) {
  if(!value)
    return null;
  const match=String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if(!match)
    return null;
  const date=new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00Z`);
  return Number.isNaN(date.getTime())? null:date;
}

function isoDate(date) {
  return date.toISOString().slice(0,10);
}

function lastDayOfMonth(year,month) {
  return new Date(Date.UTC(year,month+1,0)).getUTCDate();
}

function addDays(date,days) {
  return new Date(date.getTime()+days*MS_PER_DAY);
}

// Calendar month arithmetic clamps to the target month's last day, so
// 2025-01-31 + 1 month is 2025-02-28 (not 2025-03-03).
function addMonths(date,months) {
  const total=date.getUTCMonth()+months;
  const year=date.getUTCFullYear()+Math.floor(total/12);
  const month=((total%12)+12)%12;
  const day=Math.min(date.getUTCDate(),lastDayOfMonth(year,month));
  return new Date(Date.UTC(year,month,day));
}

// Same clamp for leap days: 2024-02-29 + 1 year is 2025-02-28.
function addYears(date,years) {
  const year=date.getUTCFullYear()+years,month=date.getUTCMonth();
  const day=Math.min(date.getUTCDate(),lastDayOfMonth(year,month));
  return new Date(Date.UTC(year,month,day));
}

function lastWeekdayOfMonth(year,month) {
  let date=new Date(Date.UTC(year,month+1,0));
  while(date.getUTCDay()===0||date.getUTCDay()===6)
    date=addDays(date,-1);
  return date;
}

function normalizeOccurrences(value) {
  if(value===null||value===undefined||value==="")
    return -1;
  const number=Number(value);
  return Number.isInteger(number)&&number>=0? number:-1;
}

function intervalValue(value) {
  return value>0? value:1;
}

/**
 * Split a stored REPEATS value into mode and frequency.
 * `-1` is the legacy MMEX "inactive" marker and decodes to "Once".
 *
 * @param {number|null|undefined} repeats
 * @returns {{ mode: number, frequency: number|null, valid: boolean, option: object|null, legacyInactive: boolean }}
 */
export function decodeRepeats(repeats) {
  if(repeats===null||repeats===undefined||repeats==="")
    return { mode:0,frequency:null,valid:false,option:null,legacyInactive:false };
  const value=Number(repeats);
  if(!Number.isInteger(value))
    return { mode:0,frequency:null,valid:false,option:null,legacyInactive:false };
  if(value<0)
    return { mode:0,frequency:REPEAT_FREQ.ONCE,valid:true,option:OPTION_BY_VALUE.get(REPEAT_FREQ.ONCE),legacyInactive:true };
  const mode=Math.floor(value/100),frequency=value%100,option=OPTION_BY_VALUE.get(frequency)??null;
  return { mode,frequency,valid:Boolean(option)&&mode<=2,option,legacyInactive:false };
}

/**
 * Frequency option for a stored REPEATS value.
 * @param {number|null|undefined} repeats
 * @returns {{ value:number,label:string,interval?:boolean,oneShot?:boolean,unit?:string }|null}
 */
export function repeatOption(repeats) {
  return decodeRepeats(repeats).option;
}

/**
 * Human-readable repeat label, including the interval N when applicable.
 * @param {number|null|undefined} repeats
 * @param {number|null|undefined} numOccurrences
 * @returns {string}
 */
export function getRepeatText(repeats,numOccurrences) {
  const { option,valid }=decodeRepeats(repeats);
  if(!valid||!option)
    return repeats===null||repeats===undefined||repeats===""? "—":`Unknown (${repeats})`;
  if(option.interval) {
    const interval=normalizeOccurrences(numOccurrences);
    return option.label.replace("%s",interval>0? String(interval):"N");
  }
  const remaining=normalizeOccurrences(numOccurrences);
  if(option.value===REPEAT_FREQ.ONCE||remaining===1)
    return `${option.label} (last)`;
  return remaining>1? `${option.label} (${remaining} left)`:option.label;
}

/**
 * Next occurrence date for a frequency, without mutating the schedule.
 * Returns null when there is no further date (once/unknown/invalid input).
 *
 * @param {string} transDate ISO date (a time suffix is ignored)
 * @param {number|null|undefined} repeats stored REPEATS value
 * @param {number|null|undefined} numOccurrences remaining count or interval N
 * @returns {string|null}
 */
export function calculateNextOccurrence(transDate,repeats,numOccurrences) {
  const date=parseIsoDate(transDate);
  const { frequency,valid }=decodeRepeats(repeats);
  if(!date||!valid||frequency===REPEAT_FREQ.ONCE)
    return null;

  const interval=intervalValue(normalizeOccurrences(numOccurrences));
  let next;

  switch(frequency) {
    case REPEAT_FREQ.DAILY: next=addDays(date,1); break;
    case REPEAT_FREQ.WEEKLY: next=addDays(date,7); break;
    case REPEAT_FREQ.BIWEEKLY: next=addDays(date,14); break;
    case REPEAT_FREQ.FOUR_WEEKS: next=addDays(date,28); break;
    case REPEAT_FREQ.MONTHLY: next=addMonths(date,1); break;
    case REPEAT_FREQ.BIMONTHLY: next=addMonths(date,2); break;
    case REPEAT_FREQ.QUARTERLY: next=addMonths(date,3); break;
    case REPEAT_FREQ.FOUR_MONTHS: next=addMonths(date,4); break;
    case REPEAT_FREQ.HALF_YEARLY: next=addMonths(date,6); break;
    case REPEAT_FREQ.YEARLY: next=addYears(date,1); break;
    case REPEAT_FREQ.IN_X_DAYS:
    case REPEAT_FREQ.EVERY_X_DAYS: next=addDays(date,interval); break;
    case REPEAT_FREQ.IN_X_MONTHS:
    case REPEAT_FREQ.EVERY_X_MONTHS: next=addMonths(date,interval); break;
    case REPEAT_FREQ.MONTHLY_LAST_DAY:
      next=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+2,0));
      break;
    case REPEAT_FREQ.MONTHLY_LAST_BUSINESS_DAY:
      next=lastWeekdayOfMonth(date.getUTCFullYear(),date.getUTCMonth()+1);
      break;
    default:
      return null;
  }

  return isoDate(next);
}

/**
 * What happens to a schedule after its next occurrence is executed.
 *
 * `exhausted` means the series is complete: the caller must remove the
 * schedule instead of advancing it. Otherwise `patch` is the update payload.
 *
 * MMEX rules applied here:
 *   • "Once" and the one-shot "In N days/months" frequencies complete.
 *   • A finite count reaching 1 completes after that occurrence.
 *   • "Every N days/months" stores N in NUMOCCURRENCES and never counts down.
 *   • TRANSDATE and NEXTOCCURRENCEDATE advance together.
 *
 * @param {{ REPEATS?: number|null, NUMOCCURRENCES?: number|null, NEXTOCCURRENCEDATE?: string|null, TRANSDATE?: string|null }} schedule
 * @returns {{ exhausted: boolean, nextDate: string|null, nextTransDate: string|null, numOccurrences: number, patch: object|null }}
 */
export function advanceSchedule(schedule) {
  const { frequency,valid,option }=decodeRepeats(schedule?.REPEATS);
  const currentDate=parseIsoDate(schedule?.NEXTOCCURRENCEDATE)??parseIsoDate(schedule?.TRANSDATE);
  const numOccurrences=normalizeOccurrences(schedule?.NUMOCCURRENCES);

  if(!valid||!option||!currentDate||frequency===REPEAT_FREQ.ONCE||option.oneShot)
    return { exhausted:true,nextDate:null,nextTransDate:null,numOccurrences:0,patch:null };

  if(!option.interval&&numOccurrences===1)
    return { exhausted:true,nextDate:null,nextTransDate:null,numOccurrences:0,patch:null };

  const nextDate=calculateNextOccurrence(isoDate(currentDate),schedule.REPEATS,intervalValue(numOccurrences));
  if(!nextDate)
    return { exhausted:true,nextDate:null,nextTransDate:null,numOccurrences:0,patch:null };

  const nextTransDate=calculateNextOccurrence(schedule?.TRANSDATE??isoDate(currentDate),schedule.REPEATS,intervalValue(numOccurrences))??nextDate;
  const numOccurrencesAfter=option.interval? numOccurrences:numOccurrences>1? numOccurrences-1:numOccurrences;

  return {
    exhausted:false,
    nextDate,
    nextTransDate,
    numOccurrences:numOccurrencesAfter,
    patch: {
      NEXTOCCURRENCEDATE:nextDate,
      TRANSDATE:nextTransDate,
      NUMOCCURRENCES:numOccurrencesAfter
    }
  };
}

/**
 * Whether a stored recurrence value is supported.
 * @param {number|null|undefined} repeats
 * @returns {boolean}
 */
export function isValidRecurrence(repeats) {
  return decodeRepeats(repeats).valid;
}

/**
 * Normalize a NUMOCCURRENCES form value for storage: blank means unlimited (-1).
 * @param {string|number|null|undefined} value
 * @returns {number}
 */
export function parseNumOccurrences(value) {
  if(value===null||value===undefined||value==="")
    return -1;
  const number=Number(value);
  return Number.isInteger(number)&&number>0? number:-1;
}

/**
 * Whether a schedule's status means it must not be executed.
 * "V" is the MMEX Void status; "Off" is a legacy PocketMMEX value.
 * @param {string|null|undefined} status
 * @returns {boolean}
 */
export function isScheduleDisabled(status) {
  return status==="V"||status==="Off";
}
