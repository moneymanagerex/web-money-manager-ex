const test = require("node:test");
const assert = require("node:assert/strict");

const modulePath = name => `../../PocketBaseWebApp/src/${name}.mjs`;

test("frequency codes match the MMEX REPEATS encoding", async () => {
  const { REPEAT_FREQ } = await import(modulePath("schedule-recurrence"));
  assert.deepEqual({ ...REPEAT_FREQ }, {
    ONCE: 0, WEEKLY: 1, BIWEEKLY: 2, MONTHLY: 3, BIMONTHLY: 4, QUARTERLY: 5,
    HALF_YEARLY: 6, YEARLY: 7, FOUR_MONTHS: 8, FOUR_WEEKS: 9, DAILY: 10,
    IN_X_DAYS: 11, IN_X_MONTHS: 12, EVERY_X_DAYS: 13, EVERY_X_MONTHS: 14,
    MONTHLY_LAST_DAY: 15, MONTHLY_LAST_BUSINESS_DAY: 16
  });
});

test("decodeRepeats separates the auto-execution mode from the frequency", async () => {
  const { decodeRepeats } = await import(modulePath("schedule-recurrence"));
  assert.deepEqual(
    { mode: decodeRepeats(101).mode, frequency: decodeRepeats(101).frequency, valid: decodeRepeats(101).valid },
    { mode: 1, frequency: 1, valid: true }
  );
  assert.equal(decodeRepeats(203).frequency, 3);
  assert.equal(decodeRepeats(203).mode, 2);
  assert.equal(decodeRepeats(-1).frequency, 0);
  assert.equal(decodeRepeats(-1).legacyInactive, true);
  assert.equal(decodeRepeats(99).valid, false);
  assert.equal(decodeRepeats(null).valid, false);
  assert.equal(decodeRepeats(310).valid, false, "unknown mode is not supported");
});

test("getRepeatText exposes MMEX labels, intervals and remaining counts", async () => {
  const { getRepeatText } = await import(modulePath("schedule-recurrence"));
  assert.equal(getRepeatText(3, -1), "Monthly");
  assert.equal(getRepeatText(3, 3), "Monthly (3 left)");
  assert.equal(getRepeatText(3, 1), "Monthly (last)");
  assert.equal(getRepeatText(0, -1), "Once (last)");
  assert.equal(getRepeatText(101, -1), "Weekly");
  assert.equal(getRepeatText(13, 7), "Every 7 Days");
  assert.equal(getRepeatText(12, 2), "In 2 Months");
  assert.equal(getRepeatText(13, -1), "Every N Days");
  assert.equal(getRepeatText(99, -1), "Unknown (99)");
  assert.equal(getRepeatText(null, -1), "—");
});

test("calculateNextOccurrence covers every supported frequency", async () => {
  const { calculateNextOccurrence: next } = await import(modulePath("schedule-recurrence"));
  assert.equal(next("2025-01-01", 1), "2025-01-08", "weekly");
  assert.equal(next("2025-01-01", 2), "2025-01-15", "fortnightly");
  assert.equal(next("2025-01-01", 9), "2025-01-29", "four weeks");
  assert.equal(next("2025-01-01", 10), "2025-01-02", "daily");
  assert.equal(next("2025-01-01", 3), "2025-02-01", "monthly");
  assert.equal(next("2025-01-01", 4), "2025-03-01", "every 2 months");
  assert.equal(next("2025-01-01", 5), "2025-04-01", "quarterly");
  assert.equal(next("2025-01-01", 8), "2025-05-01", "four months");
  assert.equal(next("2025-01-01", 6), "2025-07-01", "half-yearly");
  assert.equal(next("2025-01-01", 7), "2026-01-01", "yearly");
  assert.equal(next("2025-01-01", 11, 10), "2025-01-11", "in 10 days");
  assert.equal(next("2025-01-01", 12, 2), "2025-03-01", "in 2 months");
  assert.equal(next("2025-01-01", 13, 3), "2025-01-04", "every 3 days");
  assert.equal(next("2025-01-01", 14, 2), "2025-03-01", "every 2 months via interval");
});

test("calculateNextOccurrence clamps month ends and leap days", async () => {
  const { calculateNextOccurrence: next } = await import(modulePath("schedule-recurrence"));
  assert.equal(next("2025-01-31", 3), "2025-02-28", "January 31 -> February 28");
  assert.equal(next("2024-01-31", 3), "2024-02-29", "leap year February");
  assert.equal(next("2025-03-31", 3), "2025-04-30", "31st clamps to 30-day month");
  assert.equal(next("2024-02-29", 7), "2025-02-28", "leap day -> non-leap year");
  assert.equal(next("2025-12-31", 3), "2026-01-31", "year boundary");
});

test("monthly last day and last business day follow MMEX", async () => {
  const { calculateNextOccurrence: next } = await import(modulePath("schedule-recurrence"));
  assert.equal(next("2025-01-15", 15), "2025-02-28", "last day of next month");
  assert.equal(next("2025-01-31", 15), "2025-02-28");
  assert.equal(next("2025-01-31", 16), "2025-02-28", "February 28 is a Friday");
  assert.equal(next("2025-04-30", 16), "2025-05-30", "May 31 is a Saturday");
  assert.equal(next("2025-05-31", 16), "2025-06-30", "June 30 is a Monday");
});

test("calculateNextOccurrence handles multiplex values, datetimes and invalid input", async () => {
  const { calculateNextOccurrence: next } = await import(modulePath("schedule-recurrence"));
  assert.equal(next("2025-01-01", 101), "2025-01-08", "auto-execute mode is ignored for the date");
  assert.equal(next("2025-01-01 10:30:00", 10), "2025-01-02");
  assert.equal(next("2025-01-01", 0), null, "once has no next date");
  assert.equal(next("2025-01-01", -1), null, "legacy inactive/once");
  assert.equal(next("2025-01-01", 99), null, "unknown frequency");
  assert.equal(next("not-a-date", 3), null);
  assert.equal(next("", 3), null);
});

test("advanceSchedule applies MMEX completion and counting rules", async () => {
  const { advanceSchedule } = await import(modulePath("schedule-recurrence"));

  const monthly = advanceSchedule({ REPEATS: 3, NUMOCCURRENCES: 3, TRANSDATE: "2025-01-15", NEXTOCCURRENCEDATE: "2025-01-15" });
  assert.equal(monthly.exhausted, false);
  assert.equal(monthly.patch.NEXTOCCURRENCEDATE, "2025-02-15");
  assert.equal(monthly.patch.NUMOCCURRENCES, 2);

  assert.equal(advanceSchedule({ REPEATS: 3, NUMOCCURRENCES: 1, NEXTOCCURRENCEDATE: "2025-01-15" }).exhausted, true, "last counted occurrence");
  assert.equal(advanceSchedule({ REPEATS: 0, NUMOCCURRENCES: -1, NEXTOCCURRENCEDATE: "2025-01-15" }).exhausted, true, "once");
  assert.equal(advanceSchedule({ REPEATS: 11, NUMOCCURRENCES: 10, NEXTOCCURRENCEDATE: "2025-01-15" }).exhausted, true, "in N days is one shot");

  const unlimited = advanceSchedule({ REPEATS: 3, NUMOCCURRENCES: -1, NEXTOCCURRENCEDATE: "2025-01-15" });
  assert.equal(unlimited.exhausted, false);
  assert.equal(unlimited.patch.NUMOCCURRENCES, -1, "unlimited stays unlimited");

  const everyDays = advanceSchedule({ REPEATS: 13, NUMOCCURRENCES: 5, NEXTOCCURRENCEDATE: "2025-01-15" });
  assert.equal(everyDays.exhausted, false);
  assert.equal(everyDays.patch.NEXTOCCURRENCEDATE, "2025-01-20");
  assert.equal(everyDays.patch.NUMOCCURRENCES, 5, "interval is not a count");

  assert.equal(advanceSchedule({ REPEATS: 3, NUMOCCURRENCES: 3 }).exhausted, true, "missing date");
});

test("isScheduleDisabled recognizes void and the legacy Off value", async () => {
  const { isScheduleDisabled } = await import(modulePath("schedule-recurrence"));
  assert.equal(isScheduleDisabled("V"), true);
  assert.equal(isScheduleDisabled("Off"), true);
  assert.equal(isScheduleDisabled(""), false);
  assert.equal(isScheduleDisabled("R"), false);
  assert.equal(isScheduleDisabled(null), false);
});

test("parseNumOccurrences stores MMEX's unlimited sentinel", async () => {
  const { parseNumOccurrences } = await import(modulePath("schedule-recurrence"));
  assert.equal(parseNumOccurrences(""), -1);
  assert.equal(parseNumOccurrences("12"), 12);
  assert.equal(parseNumOccurrences("0"), -1);
  assert.equal(parseNumOccurrences("-3"), -1);
  assert.equal(parseNumOccurrences("1.5"), -1);
});
