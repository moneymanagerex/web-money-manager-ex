/**
 * Schedule execution for PocketMMEX.
 *
 * One execution turns the schedule's next occurrence into a real transaction,
 * copies the schedule's budget splits to the transaction, and advances the
 * schedule (or removes it when the series is complete).
 *
 * Reliability model (verified against the PocketBase API):
 *   • `/api/batch` executes every request inside a single database transaction:
 *     if any request fails, PocketBase rolls the whole batch back. Schedule
 *     execution therefore creates the transaction, its splits and the schedule
 *     update atomically, with no client-side compensation logic.
 *   • Each occurrence gets a deterministic transaction record id derived from
 *     (schedule record id, occurrence date). The primary key unique index makes
 *     a second execution of the same occurrence fail inside the batch, so two
 *     tabs cannot both persist a duplicate transaction.
 *   • When a request fails or its result is unknown, the persisted occurrence
 *     record id is checked before retrying, so a timeout after a successful
 *     commit is reported as success instead of creating a second transaction.
 *
 * The batch endpoint itself is not a lock: a genuinely new occurrence after the
 * schedule has advanced is a new transaction, as intended.
 */

import { state,newBusinessId } from "./core.mjs";
import { api } from "./api.mjs?v=20261210-asset-type-align";
import { runBatch } from "./batch.mjs?v=20261210-asset-type-align";
import { advanceSchedule,repeatOption,isScheduleDisabled } from "./schedule-recurrence.mjs?v=20261210-asset-type-align";

const TX_COLLECTION="CHECKINGACCOUNT_V1";
const SCHEDULE_COLLECTION="BILLSDEPOSITS_V1";
const SPLIT_COLLECTION="SPLITTRANSACTIONS_V1";
const BUDGET_SPLIT_COLLECTION="BUDGETSPLITTRANSACTIONS_V1";

const recordPath=(collection,id) => `/api/collections/${collection}/records${id? "/"+encodeURIComponent(id):""}`;
const timestamp=() => new Date().toISOString().replace("T"," ").slice(0,19);

// 64-bit FNV-style mix, rendered as 14 base36 characters.
function hash36(input) {
  let first=2166136261,second=2246822519;
  for(const character of input) {
    const code=character.codePointAt(0);
    first=Math.imul(first^code,16777619)>>>0;
    second=Math.imul(second^code,2246822519)>>>0;
  }
  return ((BigInt(first)<<32n)|BigInt(second)).toString(36).padStart(14,"0").slice(-14);
}

/**
 * Deterministic PocketBase record id for one schedule occurrence.
 * The server's unique id index is the actual duplicate-execution guard.
 *
 * @param {string} scheduleRecordId PocketBase record id of BILLSDEPOSITS_V1
 * @param {string} occurrenceDate ISO date
 * @returns {string} 15 lowercase alphanumeric characters
 */
export function occurrenceRecordId(scheduleRecordId,occurrenceDate) {
  return `s${hash36(`${scheduleRecordId}|${occurrenceDate}`)}`;
}

function executionDate(schedule) {
  const value=schedule?.NEXTOCCURRENCEDATE||schedule?.TRANSDATE;
  return value? String(value).slice(0,10):"";
}

function scheduleSplits(schedule) {
  return state.budgetSplitTransactions?.get(String(schedule?.BDID))??[];
}

function transactionData(schedule,recordId,transId,date) {
  const transfer=schedule.TRANSCODE==="Transfer";
  return {
    id: recordId,
    TRANSID: transId,
    TRANSCODE: schedule.TRANSCODE,
    ACCOUNTID: schedule.ACCOUNTID,
    TOACCOUNTID: transfer? schedule.TOACCOUNTID:null,
    PAYEEID: schedule.PAYEEID,
    CATEGID: schedule.CATEGID||null,
    TRANSAMOUNT: schedule.TRANSAMOUNT,
    TOTRANSAMOUNT: transfer? schedule.TOTRANSAMOUNT||schedule.TRANSAMOUNT:null,
    NOTES: `Auto-generated from schedule #${schedule.BDID}${schedule.NOTES? `: ${schedule.NOTES}`:""}`,
    STATUS: "",
    TRANSACTIONNUMBER: "",
    TRANSDATE: date,
    FOLLOWUPID: schedule.FOLLOWUPID??null,
    COLOR: schedule.COLOR??null,
    LASTUPDATEDTIME: timestamp(),
    DELETEDTIME: ""
  };
}

/**
 * Build the atomic batch for executing one occurrence.
 *
 * Requests: create transaction, create transaction splits, then either advance
 * the schedule or delete it (with its budget splits) when the series is done.
 *
 * @param {object} schedule BILLSDEPOSITS_V1 record (needs PocketBase `id`)
 * @param {Array<object>} [splits] BUDGETSPLITTRANSACTIONS_V1 rows for the schedule
 * @returns {{ txRecordId: string, transId: number, requests: Array<object>, advance: object }}
 */
export function buildExecutionBatch(schedule,splits=scheduleSplits(schedule)) {
  const date=executionDate(schedule);
  const txRecordId=occurrenceRecordId(schedule.id,date);
  const transId=newBusinessId();
  const advance=advanceSchedule(schedule);

  const requests=[{
    method:"POST",
    url:`/api/collections/${TX_COLLECTION}/records`,
    body:transactionData(schedule,txRecordId,transId,date)
  }];

  for(const split of splits) {
    requests.push({
      method:"POST",
      url:`/api/collections/${SPLIT_COLLECTION}/records`,
      body: {
        SPLITTRANSID: newBusinessId(),
        TRANSID: transId,
        CATEGID: split.CATEGID||null,
        SPLITTRANSAMOUNT: split.SPLITTRANSAMOUNT,
        NOTES: split.NOTES??""
      }
    });
  }

  if(advance.patch) {
    requests.push({
      method:"PATCH",
      url:recordPath(SCHEDULE_COLLECTION,schedule.id),
      body: advance.patch
    });
  }
  else {
    for(const split of splits) {
      if(split.id)
        requests.push({ method:"DELETE",url:recordPath(BUDGET_SPLIT_COLLECTION,split.id) });
    }
    requests.push({ method:"DELETE",url:recordPath(SCHEDULE_COLLECTION,schedule.id) });
  }

  return { txRecordId,transId,requests,advance };
}

/**
 * Batch that only advances (or removes) a schedule whose occurrence already
 * exists. Used to recover from older partial executions and from a schedule
 * update that was rolled back.
 *
 * @param {object} schedule fresh BILLSDEPOSITS_V1 record
 * @param {Array<object>} [splits]
 * @returns {Array<object>|null} requests, or null when nothing is left to do
 */
export function buildAdvanceBatch(schedule,splits=scheduleSplits(schedule)) {
  const advance=advanceSchedule(schedule);
  const requests=[];
  if(advance.patch) {
    requests.push({ method:"PATCH",url:recordPath(SCHEDULE_COLLECTION,schedule.id),body:advance.patch });
    return requests;
  }
  for(const split of splits) {
    if(split.id)
      requests.push({ method:"DELETE",url:recordPath(BUDGET_SPLIT_COLLECTION,split.id) });
  }
  if(schedule.id)
    requests.push({ method:"DELETE",url:recordPath(SCHEDULE_COLLECTION,schedule.id) });
  return requests.length? requests:null;
}

async function sendBatch(requests) {
  await runBatch(requests);
}

async function findRecord(collection,id) {
  try {
    return await api(state.base,recordPath(collection,id),{},state.token);
  }
  catch(error) {
    if(error.status===404)
      return null;
    throw error;
  }
}

function batchFailureMessage(error) {
  if(error.status===403)
    return "The PocketBase batch API is not enabled on this instance. Run schema setup to enable it, then retry.";
  if(error.uncertain)
    return `The execution result is unknown. ${error.message} Refresh and check the schedule before retrying.`;
  return error.message;
}

function eligibilityError(schedule) {
  if(!schedule)
    return "Schedule not found.";
  if(!schedule.id)
    return "Schedule record id is missing; refresh the data.";
  const key=Number(schedule.BDID);
  if(!Number.isSafeInteger(key)||key<=0)
    return `Invalid schedule ID ${schedule.BDID}.`;
  if(isScheduleDisabled(schedule.STATUS))
    return `Schedule #${key} is ${schedule.STATUS==="Off"? "off":"void"}. Activate it before executing.`;
  if(!["Withdrawal","Deposit","Transfer"].includes(schedule.TRANSCODE))
    return `Schedule #${key} has unsupported transaction type ${schedule.TRANSCODE}.`;
  if(!repeatOption(schedule.REPEATS))
    return `Schedule #${key} has unsupported recurrence type ${schedule.REPEATS}.`;
  if(!executionDate(schedule))
    return `Schedule #${key} has no next occurrence date.`;
  const amount=Number(schedule.TRANSAMOUNT);
  if(!Number.isFinite(amount)||amount<=0)
    return `Schedule #${key} has an invalid amount.`;
  if(schedule.TRANSCODE==="Transfer") {
    const destination=Number(schedule.TOACCOUNTID);
    if(!Number.isSafeInteger(destination)||destination===Number(schedule.ACCOUNTID))
      return `Schedule #${key} has an invalid destination account.`;
  }
  return null;
}

async function advanceExistingOccurrence(schedule,message) {
  const fresh=await findRecord(SCHEDULE_COLLECTION,schedule.id);
  if(!fresh)
    return { success:true,message };
  const current=executionDate(fresh);
  if(current!==executionDate(schedule))
    return { success:true,message };
  const requests=buildAdvanceBatch(fresh);
  if(!requests)
    return { success:true,message };
  try {
    await sendBatch(requests);
    return { success:true,message:`${message} The schedule was advanced.` };
  }
  catch(error) {
    return {
      success:false,
      uncertain:Boolean(error.uncertain),
      message: `${message} The schedule could not be advanced: ${batchFailureMessage(error)}`
    };
  }
}

/**
 * Execute the schedule's next occurrence.
 *
 * @param {string|number} bdid BILLSDEPOSITS_V1 business key (BDID)
 * @returns {Promise<{ success: boolean, message: string, uncertain?: boolean }>}
 */
export async function executeSchedule(bdid) {
  const schedule=state.schedules?.find(item => String(item.BDID)===String(bdid));
  const invalid=eligibilityError(schedule);
  if(invalid)
    return { success:false,message:invalid };

  const date=executionDate(schedule);
  const txRecordId=occurrenceRecordId(schedule.id,date);
  const duplicateMessage=`Occurrence ${date} of schedule #${schedule.BDID} was already executed.`;

  let existing;
  try {
    existing=await findRecord(TX_COLLECTION,txRecordId);
  }
  catch(error) {
    return { success:false,uncertain:true,message:batchFailureMessage(error) };
  }
  if(existing)
    return advanceExistingOccurrence(schedule,duplicateMessage);

  const { transId,requests,advance }=buildExecutionBatch(schedule);

  try {
    await sendBatch(requests);
  }
  catch(error) {
    let persisted=null;
    try {
      persisted=await findRecord(TX_COLLECTION,txRecordId);
    }
    catch {
      persisted=null;
    }
    if(persisted)
      return advanceExistingOccurrence(schedule,duplicateMessage);
    return { success:false,uncertain:Boolean(error.uncertain),message:batchFailureMessage(error) };
  }

  const splitInfo=requests.filter(request => request.url.includes(SPLIT_COLLECTION)).length;
  return {
    success:true,
    message: advance.exhausted
      ? `Schedule #${schedule.BDID} executed. Transaction #${transId} created${splitInfo? ` (${splitInfo} splits)`:""}; the series is complete and the schedule was removed.`
      : `Schedule #${schedule.BDID} executed. Transaction #${transId} created${splitInfo? ` (${splitInfo} splits)`:""}. Next occurrence ${advance.nextDate}.`
  };
}
