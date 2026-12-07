import { state,$,setStatus,esc,newBusinessId,fmtDate,indexBy } from "./core.mjs";
import { api,fetchRecords } from "./api.mjs?v=20261205-netbase";
import { runBatch,assertBatchFits } from "./batch.mjs?v=20261205-netbase";
import { decimal,formatDecimal,localToday,parseStoredNumber,sumDecimals } from "./balances.mjs?v=20261205-netbase";
import { renderMiniOverview } from "./summary.mjs?v=20261205-netbase";
import { splitDetailHtml } from "./transactions.mjs?v=20261205-netbase";
import { REPEAT_OPTIONS,REPEAT_FREQ,getRepeatText,isScheduleDisabled,parseNumOccurrences,repeatOption } from "./schedule-recurrence.mjs?v=20261205-netbase";
import { executeSchedule as executeScheduleApi } from "./schedule-execution.mjs?v=20261205-netbase";

const TRANSCODE_DEPOSIT="Deposit";
const TRANSCODE_WITHDRAWAL="Withdrawal";
const TRANSCODE_TRANSFER="Transfer";
const TRANSCODES=[TRANSCODE_WITHDRAWAL,TRANSCODE_DEPOSIT,TRANSCODE_TRANSFER];

// BILLSDEPOSITS_V1.STATUS carries the MMEX transaction status. PocketMMEX uses
// the MMEX "Void" status to keep a schedule out of execution; "Off" is a legacy
// PocketMMEX value kept for records created before this module was repaired.
const STATUS_LABELS=new Map([["","Scheduled"],["R","Reconciled"],["V","Void (disabled)"],["F","Follow up"],["D","Duplicate"]]);

const SCHEDULE_COLLECTION="BILLSDEPOSITS_V1";
const BUDGET_SPLIT_COLLECTION="BUDGETSPLITTRANSACTIONS_V1";


let reloadWorkspace,pendingCreate=null,editingSchedule=null,splitRowCounter=0;
const expandedSchedules=new Set();

const recordPath=(collection,id) => `/api/collections/${collection}/records${id? "/"+encodeURIComponent(id):""}`;

function getTypeBadge(transcode) {
  if(transcode===TRANSCODE_DEPOSIT)
    return '<span class="type-badge type-deposit">Deposit</span>';
  if(transcode===TRANSCODE_WITHDRAWAL)
    return '<span class="type-badge type-withdrawal">Withdrawal</span>';
  if(transcode===TRANSCODE_TRANSFER)
    return '<span class="type-badge type-transfer">Transfer</span>';
  return '<span class="type-badge type-other">Unknown</span>';
}

function getStatusBadge(status) {
  if(status==="Off")
    return '<span class="state-label state-void">Void (off)</span>';
  const label=STATUS_LABELS.get(status??"");
  if(label===undefined)
    return `<span class="state-label">${esc(status)}</span>`;
  const className=status==="V"? " state-void":status==="R"? " state-reconciled":"";
  return `<span class="state-label${className}">${esc(label)}</span>`;
}

// ── Split rows ──────────────────────────────────────────────────────────────

function getSplitRowHtml(split={}) {
  const id=split.id??"";
  const categoryId=split.CATEGID??"";
  const hasCategory=(state.categories??[]).some(category => String(category.CATEGID)===String(categoryId));
  const options=(state.categories??[]).map(category =>
    `<option value="${esc(category.CATEGID)}"${String(category.CATEGID)===String(categoryId)? " selected":""}>${esc(category.CATEGNAME)}</option>`
  ).join("");
  const missing=categoryId!==""&&!hasCategory? `<option value="${esc(categoryId)}" selected>Missing category (${esc(categoryId)})</option>`:"";
  const amount=split.SPLITTRANSAMOUNT??"";
  return `<div class="schedule-split-row" data-split-id="split-row-${++splitRowCounter}" data-record-id="${esc(id)}">
    <select class="split-category" aria-label="Category">${missing}<option value="">No category</option>${options}</select>
    <input type="number" min="0" step="any" inputmode="decimal" class="split-amount" placeholder="Amount" value="${esc(amount)}">
    <input type="text" class="split-notes" placeholder="Notes" value="${esc(split.NOTES??"")}">
    <button type="button" class="remove-split-row" title="Remove this split">&times;</button>
  </div>`;
}

function resetSplitRows() {
  const container=$("splitRowsContainer");
  if(!container)
    return;
  container.innerHTML="";
  splitRowCounter=0;
  updateSplitTotal();
}

function addSplitRow(split={}) {
  const container=$("splitRowsContainer");
  if(!container)
    return;
  container.insertAdjacentHTML("beforeend",getSplitRowHtml(split));
  updateSplitTotal();
}

function populateSplitRows(bdid) {
  const container=$("splitRowsContainer");
  if(!container)
    return;
  container.innerHTML="";
  splitRowCounter=0;
  for(const split of getBudgetSplits(bdid))
    addSplitRow(split);
  updateSplitTotal();
}

function removeSplitRow(button) {
  const container=$("splitRowsContainer");
  if(!container||!container.contains(button))
    return;
  button.closest(".schedule-split-row").remove();
  updateSplitTotal();
}

function collectSplitData() {
  const container=$("splitRowsContainer");
  if(!container)
    return [];
  const rows=[];
  for(const row of container.querySelectorAll(".schedule-split-row")) {
    const amountValue=row.querySelector(".split-amount")?.value??"";
    const categoryValue=row.querySelector(".split-category")?.value??"";
    const notes=row.querySelector(".split-notes")?.value??"";
    // Skip completely blank rows (no amount, no category, no notes).
    if(!amountValue.trim()&&!categoryValue&&!notes.trim()) continue;
    // A row with a category but no amount is incomplete.
    if(!amountValue.trim()&&categoryValue)
      throw Error("Every split row needs an amount.");
    // Notes without amount or category: treat as incomplete to avoid losing input.
    if(!amountValue.trim()&&!categoryValue&&notes.trim())
      throw Error("A split row with only notes is incomplete — add an amount and category or remove the row.");
    // Validate that the amount can be stored without precision loss.
    parseStoredNumber(amountValue);
    // Empty category value → null (schema allows nullable CATEGID).
    // Non-empty but non-numeric → reject (avoids NaN leaking to server).
    const catId = categoryValue.trim()
      ? (Number.isSafeInteger(Number(categoryValue)) ? Number(categoryValue) : (() => { throw Error("Split category must be a valid integer ID or empty."); })())
      : null;
    rows.push({
      id:row.dataset.recordId||null,
      CATEGID:catId,
      SPLITTRANSAMOUNT:parseStoredNumber(amountValue),
      _rawAmount:amountValue.trim(),
      NOTES:notes
    });
  }
  return rows;
}

function calculateSplitTotal() {
  const container=$("splitRowsContainer");
  if(!container)
    return null;
  try {
    return sumDecimals([...container.querySelectorAll(".split-amount")].map(input => input.value||"0"));
  }
  catch {
    return null;
  }
}

function updateSplitTotal() {
  const element=$("splitTotal");
  if(!element)
    return;
  const total=calculateSplitTotal();
  const count=$("splitRowsContainer")?.querySelectorAll(".schedule-split-row").length??0;
  if(total===null) {
    element.innerHTML='<span class="muted">Split total unavailable</span>';
    return;
  }
  element.textContent=count? `Split total: ${formatDecimal(total)}`:"";
}

function sameAmount(left,right) {
  const scale=Math.max(left.scale,right.scale);
  return left.units*10n**BigInt(scale-left.scale)===right.units*10n**BigInt(scale-right.scale);
}

function splitRequests(original,desired,bdid) {
  const byId=new Map(original.filter(split => split.id).map(split => [split.id,split]));
  const kept=new Set(),requests=[];
  for(const split of desired) {
    const body={ CATEGID:split.CATEGID,SPLITTRANSAMOUNT:split.SPLITTRANSAMOUNT,NOTES:split.NOTES };
    const existing=split.id? byId.get(split.id):null;
    if(existing) {
      kept.add(existing.id);
      const changed=Number(existing.CATEGID??0)!==Number(body.CATEGID??0)||
        Number(existing.SPLITTRANSAMOUNT??0)!==Number(body.SPLITTRANSAMOUNT??0)||
        String(existing.NOTES??"")!==String(body.NOTES??"");
      if(changed)
        requests.push({ method:"PATCH",url:recordPath(BUDGET_SPLIT_COLLECTION,existing.id),body });
    }
    else {
      requests.push({
        method:"POST",
        url:recordPath(BUDGET_SPLIT_COLLECTION),
        body: { SPLITTRANSID:newBusinessId(),TRANSID:bdid,...body }
      });
    }
  }
  for(const split of original)
    if(split.id&&!kept.has(split.id))
      requests.push({ method:"DELETE",url:recordPath(BUDGET_SPLIT_COLLECTION,split.id) });
  return requests;
}

// ── Form helpers ────────────────────────────────────────────────────────────

function getBudgetSplits(bdid) {
  return state.budgetSplitTransactions?.get(String(bdid))??[];
}

function updateTransferFields() {
  const isTransfer=$("scheduleTranscode").value===TRANSCODE_TRANSFER;
  $("scheduleToAccountLabel")?.classList.toggle("hidden",!isTransfer);
  $("scheduleAmountReceivedLabel")?.classList.toggle("hidden",!isTransfer);
  if(!isTransfer)
    $("scheduleAmountReceived").value="";
}

function updateNumOccurrencesField(resetOnModeChange=false) {
  const option=repeatOption(Number($("scheduleRepeat").value));
  const label=$("scheduleNumOccurrencesLabel");
  const input=$("scheduleNumOccurrences");
  if(!label||!input)
    return;
  const nextMode=option?.interval? "interval":"count";
  if(resetOnModeChange&&input.dataset.mode!==nextMode&&input.dataset.mode!==undefined)
    input.value="";
  input.dataset.mode=nextMode;
  if(option?.interval) {
    label.textContent=option.unit==="months"? "Interval (months)":"Interval (days)";
    input.placeholder="1";
  }
  else {
    label.textContent="Number of occurrences";
    input.placeholder="Empty = unlimited";
  }
}

function selectValue(id,value,label) {
  const select=$(id),v=String(value??"");
  if(!select)
    return;
  if(v&&![...select.options].some(option => option.value===v)) {
    const option=document.createElement("option");
    option.value=v;
    option.textContent=`Missing ${label} (${v})`;
    select.append(option);
  }
  select.value=v;
}

function setOptions(id,rows,key,name,emptyValue,emptyLabel,missingLabel) {
  const select=$(id);
  if(!select)
    return;
  const selected=select.value;
  const items=rows.length? rows.map(row => `<option value="${esc(row[key])}">${esc(row[name])}</option>`).join(""):`<option value="">${esc(missingLabel)}</option>`;
  select.innerHTML=`<option value="${esc(emptyValue)}">${esc(emptyLabel)}</option>${items}`;
  if(selected&&![...select.options].some(option => option.value===selected)) {
    const option=document.createElement("option");
    option.value=selected;
    option.textContent=`Missing reference (${selected})`;
    select.append(option);
  }
  select.value=selected;
}

function populateScheduleSelects() {
  setOptions("scheduleAccount",state.accounts??[],"ACCOUNTID","ACCOUNTNAME","","(No account)","No accounts available");
  setOptions("scheduleToAccount",state.accounts??[],"ACCOUNTID","ACCOUNTNAME","","(No account)","No accounts available");
  setOptions("schedulePayee",state.payees??[],"PAYEEID","PAYEENAME","-1","(No payee)","No payees available");
  setOptions("scheduleCategory",state.categories??[],"CATEGID","CATEGNAME","","No category","No categories available");
}

function defaultCategoryForPayee(payeeId,payees,categories) {
  const payee=payees.find(item => String(item.PAYEEID)===String(payeeId));
  const category=payee&&categories.find(item => Number(item.CATEGID)>0&&String(item.CATEGID)===String(payee.CATEGID));
  return category? String(category.CATEGID):null;
}

function showEditForm(schedule) {
  editingSchedule=schedule;
  pendingCreate=null;
  $("scheduleRecordId").value=schedule.BDID??"";
  $("scheduleTranscode").value=schedule.TRANSCODE||TRANSCODE_WITHDRAWAL;
  $("scheduleDate").value=fmtDate(schedule.NEXTOCCURRENCEDATE||schedule.TRANSDATE);
  populateScheduleSelects();
  selectValue("scheduleAccount",schedule.ACCOUNTID,"account");
  selectValue("scheduleToAccount",schedule.TOACCOUNTID||"","account");
  selectValue("schedulePayee",Number(schedule.PAYEEID)>0? schedule.PAYEEID:-1,"payee");
  selectValue("scheduleCategory",Number(schedule.CATEGID)>0? schedule.CATEGID:"","category");
  $("scheduleAmount").value=schedule.TRANSAMOUNT??"";
  $("scheduleAmountReceived").value=schedule.TOTRANSAMOUNT??"";
  $("scheduleNotes").value=schedule.NOTES??"";
  $("scheduleStatus").value=schedule.STATUS==="Off"? "V":schedule.STATUS??"";
  const repeatValue=Number(schedule.REPEATS);
  const frequency=repeatValue>=0? repeatValue%100:REPEAT_FREQ.ONCE;
  const repeatSelect=$("scheduleRepeat");
  if(![...repeatSelect.options].some(option => Number(option.value)===frequency)) {
    const option=document.createElement("option");
    option.value=String(frequency);
    option.textContent=`Unsupported (${frequency})`;
    repeatSelect.append(option);
  }
  repeatSelect.value=String(frequency);
  $("scheduleNumOccurrences").value=Number(schedule.NUMOCCURRENCES)>0? schedule.NUMOCCURRENCES:"";
  updateTransferFields();
  updateNumOccurrencesField();
  populateSplitRows(schedule.BDID);
  $("scheduleFormTitle").textContent=`Edit schedule ${schedule.BDID}`;
  $("saveScheduleButton").textContent="Save changes";
  $("cancelScheduleEdit").classList.remove("hidden");
  const panel=$("scheduleFormPanel");
  if(panel)
    panel.open=true;
  $("scheduleFormTitle").scrollIntoView({ behavior:"smooth",block:"start" });
}

function resetScheduleForm(open=true) {
  editingSchedule=null;
  pendingCreate=null;
  $("scheduleRecordId").value="";
  $("scheduleTranscode").value=TRANSCODE_WITHDRAWAL;
  $("scheduleDate").value=localToday();
  populateScheduleSelects();
  $("scheduleAccount").value="";
  $("scheduleToAccount").value="";
  $("schedulePayee").value="-1";
  $("scheduleCategory").value="";
  $("scheduleAmount").value="";
  $("scheduleAmountReceived").value="";
  $("scheduleNotes").value="";
  $("scheduleStatus").value="";
  $("scheduleRepeat").value=String(REPEAT_FREQ.MONTHLY);
  $("scheduleNumOccurrences").value="";
  updateTransferFields();
  updateNumOccurrencesField();
  resetSplitRows();
  $("scheduleFormTitle").textContent="New scheduled transaction";
  $("saveScheduleButton").textContent="Create schedule";
  $("cancelScheduleEdit").classList.add("hidden");
  const panel=$("scheduleFormPanel");
  if(panel&&open)
    panel.open=true;
}

function showNewForm() {
  resetScheduleForm();
}

function schedulePayload() {
  const code=$("scheduleTranscode").value;
  const account=Number($("scheduleAccount").value);
  const destination=Number($("scheduleToAccount").value);
  const date=$("scheduleDate").value;
  const option=repeatOption(Number($("scheduleRepeat").value));

  if(!TRANSCODES.includes(code))
    throw Error("Choose a supported transaction type.");
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date))
    throw Error("Enter a valid date.");
  if(!state.accounts.some(item => Number(item.ACCOUNTID)===account))
    throw Error("Choose an existing account.");

  const amount=parseStoredNumber($("scheduleAmount").value);
  if(!Number.isFinite(amount)||amount<=0)
    throw Error("Enter an amount greater than zero.");

  let received=null;
  if(code===TRANSCODE_TRANSFER) {
    if(!state.accounts.some(item => Number(item.ACCOUNTID)===destination)||account===destination)
      throw Error("Choose a different destination account.");
    const entered=$("scheduleAmountReceived").value.trim();
    received=entered? parseStoredNumber(entered):amount;
    if(!Number.isFinite(received)||received<=0)
      throw Error("Enter an amount received greater than zero.");
  }

  const payee=Number($("schedulePayee").value);
  if(payee!==-1&&!state.payees.some(item => Number(item.PAYEEID)===payee))
    throw Error("Choose an existing payee.");
  const category=$("scheduleCategory").value? Number($("scheduleCategory").value):null;
  if(category!==null&&!state.categories.some(item => Number(item.CATEGID)===category))
    throw Error("Choose an existing category.");
  if(!STATUS_LABELS.has($("scheduleStatus").value))
    throw Error("Choose a supported schedule status.");
  if(!option)
    throw Error("Choose a supported repeat type.");

  let numOccurrences;
  if(option.interval) {
    const interval=Number($("scheduleNumOccurrences").value||1);
    if(!Number.isInteger(interval)||interval<1)
      throw Error("Enter an interval of one or more periods.");
    numOccurrences=interval;
  }
  else
    numOccurrences=parseNumOccurrences($("scheduleNumOccurrences").value);

  const splits=collectSplitData();
  let splitTotalDecimal=null;
  if(splits.length) {
    // Parent category and splits are mutually exclusive.
    if(category!==null)
      throw Error("Remove the parent category before using split categories, or remove the splits.");
    // MMEX v21 allows nullable CATEGID on splits; only reject non-zero IDs that don't exist.
    for(const split of splits) {
      if(split.CATEGID>0&&!state.categories.some(c => Number(c.CATEGID)===split.CATEGID))
        throw Error(`Split references unknown category #${split.CATEGID}. Choose a valid category or leave it empty.`);
      if(split.SPLITTRANSAMOUNT<=0)
        throw Error("Every split amount must be greater than zero.");
    }
    // Use raw decimal strings for exact total comparison.
    try { splitTotalDecimal=sumDecimals(splits.map(s => s._rawAmount)); }
    catch { throw Error("The split total cannot be calculated accurately."); }
    const amountDecimal=decimal(String(amount));
    if(!sameAmount(splitTotalDecimal,amountDecimal))
      throw Error(`Split total (${formatDecimal(splitTotalDecimal)}) does not match the schedule amount (${formatDecimal(amountDecimal)}).`);
  }

  return {
    payload: {
      ACCOUNTID:account,
      TOACCOUNTID:code===TRANSCODE_TRANSFER? destination:null,
      PAYEEID:payee,
      TRANSCODE:code,
      CATEGID:splits.length? null:category,
      TRANSAMOUNT:amount,
      TOTRANSAMOUNT:code===TRANSCODE_TRANSFER? received:null,
      NOTES:$("scheduleNotes").value,
      STATUS:$("scheduleStatus").value,
      // Editing keeps the MMEX auto-execution mode stored in the hundreds digits.
      REPEATS:editingSchedule? Math.floor(Math.max(0,Number(editingSchedule.REPEATS??0))/100)*100+Number($("scheduleRepeat").value):Number($("scheduleRepeat").value),
      NUMOCCURRENCES:numOccurrences,
      TRANSDATE:date,
      NEXTOCCURRENCEDATE:date
    },
    splits
  };
}

function normalizeOriginal(schedule) {
  const transfer=schedule.TRANSCODE===TRANSCODE_TRANSFER;
  return {
    ...schedule,
    ACCOUNTID:Number(schedule.ACCOUNTID),
    TOACCOUNTID:transfer? Number(schedule.TOACCOUNTID):null,
    TOTRANSAMOUNT:transfer? Number(schedule.TOTRANSAMOUNT):null,
    PAYEEID:Number(schedule.PAYEEID)>0? Number(schedule.PAYEEID):-1,
    CATEGID:Number(schedule.CATEGID)>0? Number(schedule.CATEGID):null,
    STATUS:schedule.STATUS==="Off"? "V":schedule.STATUS??"",
    NOTES:schedule.NOTES??"",
    TRANSAMOUNT:Number(schedule.TRANSAMOUNT??0),
    TRANSDATE:fmtDate(schedule.TRANSDATE),
    NEXTOCCURRENCEDATE:fmtDate(schedule.NEXTOCCURRENCEDATE),
    REPEATS:Number(schedule.REPEATS??0),
    NUMOCCURRENCES:Number(schedule.NUMOCCURRENCES??-1)
  };
}

function changedScheduleFields(payload,schedule) {
  const original=normalizeOriginal(schedule);
  return Object.fromEntries(Object.entries(payload).filter(([field,value]) => value!==original[field]));
}

function checkScheduleEditable(schedule) {
  const key=Number(schedule?.BDID);
  if(!Number.isSafeInteger(key)||key<=0)
    throw Error("Invalid schedule ID; cannot verify.");
  if(!schedule?.id)
    throw Error("Schedule record id is missing; refresh the data.");
}

// Concurrency check for schedule splits: fetches current split records from the
// server and compares them against what was loaded when the workspace was fetched.
async function checkSplitsUnchanged(bdid) {
  const key=Number(bdid);
  if(!Number.isSafeInteger(key)||key<=0) return;
  // Optimistic concurrency check: fetches current server state and compares
  // against what was loaded when the workspace was fetched. This is NOT a strict
  // lock — another client may write between this check and the batch commit.
  // It catches most stale-edit conflicts in practice.
  const serverSplits=await fetchRecords(BUDGET_SPLIT_COLLECTION,"",""+`TRANSID = ${key}`);
  const loadedSplits=state.budgetSplits?.get(String(bdid))??[];
  const serverMap=new Map(serverSplits.map(s => [s.id,s]));
  const loadedMap=new Map(loadedSplits.map(s => [s.id,s]));
  if(serverMap.size!==loadedMap.size)
    throw Error(`Schedule ${bdid} splits changed on the server (count differs). Refresh and retry.`);
  for(const [id,server] of serverMap) {
    const loaded=loadedMap.get(id);
    if(!loaded)
      throw Error(`Schedule ${bdid} splits changed on the server (new split added). Refresh and retry.`);
    // Normalize CATEGID: treat null and undefined as equivalent; distinguish from 0.
    const normCat = v => v == null ? null : Number(v);
    if(normCat(server.CATEGID)!==normCat(loaded.CATEGID)||
       Number(server.SPLITTRANSAMOUNT??0)!==Number(loaded.SPLITTRANSAMOUNT??0)||
       String(server.NOTES??"")!==String(loaded.NOTES??""))
      throw Error(`Schedule ${bdid} splits changed on the server (values differ). Refresh and retry.`);
  }
}

async function reloadAfterMutation(message,statusId="scheduleFormStatus") {
  try {
    await reloadWorkspace();
    setStatus(statusId,message,"ok");
  }
  catch(error) {
    setStatus(statusId,`${message} Refresh failed: ${error.message}. Use Refresh data before making further changes.`,"error");
  }
}

async function refreshAfterFailure() {
  try {
    await reloadWorkspace();
  }
  catch {
    // The failure message already tells the user to refresh.
  }
}

async function reportAfterAction(statusId,message,success=true) {
  try {
    await reloadWorkspace();
    setStatus(statusId,message,success? "ok":"error");
  }
  catch(error) {
    setStatus(statusId,`${message} Refresh failed: ${error.message}. Use Refresh data to reload the list.`,"error");
  }
}

async function findScheduleByBdid(bdid) {
  const result=await api(state.base,`/api/collections/${SCHEDULE_COLLECTION}/records?perPage=1&filter=${encodeURIComponent(`BDID = ${bdid}`)}`,{},state.token);
  return result.items?.[0]??null;
}

async function handleScheduleSubmit(event) {
  event.preventDefault();
  const statusId="scheduleFormStatus";
  const submitBtn=$("saveScheduleButton");
  try {
    submitBtn.disabled=true;
    const { payload,splits }=schedulePayload();

    if(editingSchedule) {
      const selected=editingSchedule;
      checkScheduleEditable(selected);
      const changes=changedScheduleFields(payload,selected);
      const originalSplits=getBudgetSplits(selected.BDID);
      const splitReqs=splitRequests(originalSplits,splits,selected.BDID);
      // Only run concurrency check when split records are actually being modified.
      if(splitReqs.length)
        await checkSplitsUnchanged(selected.BDID);
      const requests=[];
      // Always PATCH parent when splits change so PocketBase autodate `updated` fires.
      const hasFieldChanges=Object.keys(changes).length>0;
      if(hasFieldChanges||splitReqs.length)
        requests.push({ method:"PATCH",url:recordPath(SCHEDULE_COLLECTION,selected.id),body:{ ...changes } });
      requests.push(...splitReqs);
      if(!requests.length) {
        setStatus(statusId,"No changes to save.","ok");
        return;
      }
      assertBatchFits(requests);
      try {
        await runBatch(requests);
      }
      catch(error) {
        await refreshAfterFailure();
        throw Error(error.uncertain
          ? `The save result is unknown. Refresh and check schedule ${selected.BDID} before retrying. ${error.message}`
          :`The schedule was not saved: ${error.message}`);
      }
      resetScheduleForm();
      await reloadAfterMutation(`Schedule #${selected.BDID} saved.`);
      return;
    }

    const fingerprint=JSON.stringify({ payload,splits:splits.map(split => ({ CATEGID:split.CATEGID,SPLITTRANSAMOUNT:split.SPLITTRANSAMOUNT,NOTES:split.NOTES })) });
    const retrying=Boolean(pendingCreate);
    if(pendingCreate&&pendingCreate.fingerprint!==fingerprint)
      throw Error("The earlier creation is unconfirmed. Restore the original form or cancel it after checking the schedule list.");
    const bdid=pendingCreate?.bdid??newBusinessId();
    pendingCreate={ bdid,fingerprint };

    const requests=[{ method:"POST",url:recordPath(SCHEDULE_COLLECTION),body:{ BDID:bdid,...payload } }];
    for(const split of splits)
      requests.push({
        method:"POST",
        url:recordPath(BUDGET_SPLIT_COLLECTION),
        body: { SPLITTRANSID:newBusinessId(),TRANSID:bdid,CATEGID:split.CATEGID,SPLITTRANSAMOUNT:split.SPLITTRANSAMOUNT,NOTES:split.NOTES }
      });

    assertBatchFits(requests);
    try {
      await runBatch(requests);
    }
    catch(error) {
      // A retry after an unknown outcome may hit the already-created BDID.
      let existing=null;
      try {
        existing=await findScheduleByBdid(bdid);
      }
      catch {
        existing=null;
      }
      if(existing) {
        resetScheduleForm();
        await reloadAfterMutation(`Schedule #${bdid} created.`);
        return;
      }
      if(error.uncertain||retrying) {
        $("cancelScheduleEdit").classList.remove("hidden");
        await refreshAfterFailure();
        throw Error(`The creation result is unknown for schedule ${bdid}. Refresh and check before retrying; the same ID will be reused. ${error.message}`);
      }
      pendingCreate=null;
      throw error;
    }
    resetScheduleForm();
    await reloadAfterMutation(`Schedule #${bdid} created.`);
  }
  catch(error) {
    setStatus(statusId,error.message,"error");
  }
  finally {
    submitBtn.disabled=false;
  }
}

// ── List actions ────────────────────────────────────────────────────────────

function findSchedule(bdid) {
  return state.schedules?.find(schedule => String(schedule.BDID)===String(bdid));
}

async function toggleScheduleStatus(bdid) {
  const statusId="scheduleActionStatus";
  try {
    const schedule=findSchedule(bdid);
    checkScheduleEditable(schedule);
    const newStatus=isScheduleDisabled(schedule.STATUS)? "":"V";
    await api(state.base,recordPath(SCHEDULE_COLLECTION,schedule.id),{ method:"PATCH",body:JSON.stringify({ STATUS:newStatus }) },state.token);
    await reportAfterAction(statusId,`Schedule #${bdid} ${newStatus? "disabled":"activated"}.`);
  }
  catch(error) {
    await refreshAfterFailure();
    setStatus(statusId,error.message,"error");
  }
}

async function deleteSchedule(bdid) {
  const statusId="scheduleActionStatus";
  const schedule=findSchedule(bdid);
  if(!schedule||!confirm(`Delete schedule #${bdid}? This removes its split categories; generated transactions are kept.`))
    return;
  try {
    checkScheduleEditable(schedule);
    const requests=getBudgetSplits(schedule.BDID).filter(split => split.id)
      .map(split => ({ method:"DELETE",url:recordPath(BUDGET_SPLIT_COLLECTION,split.id) }));
    requests.push({ method:"DELETE",url:recordPath(SCHEDULE_COLLECTION,schedule.id) });
    try {
      await runBatch(requests);
    }
    catch(error) {
      await refreshAfterFailure();
      throw Error(error.uncertain
        ? `The result is unknown. Refresh and check schedule ${bdid} before retrying. ${error.message}`
        :`The schedule was not deleted: ${error.message}`);
    }
    await reportAfterAction(statusId,`Schedule #${bdid} deleted.`);
  }
  catch(error) {
    setStatus(statusId,error.message,"error");
  }
}

async function executeSchedule(bdid) {
  const statusId="scheduleActionStatus";
  try {
    const result=await executeScheduleApi(bdid);
    const message=result.uncertain? `${result.message} Refresh and check the schedule before retrying.`:result.message;
    await reportAfterAction(statusId,message,result.success);
  }
  catch(error) {
    await refreshAfterFailure();
    setStatus(statusId,error.message,"error");
  }
}

// ── Rendering ───────────────────────────────────────────────────────────────

function toggleScheduleRow(bdid) {
  const key=String(bdid);
  if(expandedSchedules.has(key))
    expandedSchedules.delete(key);
  else
    expandedSchedules.add(key);
}

function filterSchedules(schedules,{ query="",account="",from="",through="" }) {
  const accountById=indexBy(state.accounts??[],"ACCOUNTID"),payeeById=indexBy(state.payees??[],"PAYEEID"),search=query.trim().toLowerCase();
  return schedules.filter(schedule => {
    if(account&&String(schedule.ACCOUNTID)!==account)
      return false;
    const date=fmtDate(schedule.NEXTOCCURRENCEDATE||schedule.TRANSDATE)||"";
    if((from&&date<from)||(through&&date>through))
      return false;
    return !search||[String(schedule.BDID),schedule.TRANSCODE,schedule.NOTES,accountById.get(String(schedule.ACCOUNTID))?.ACCOUNTNAME,payeeById.get(String(schedule.PAYEEID))?.PAYEENAME].some(value => String(value??"").toLowerCase().includes(search));
  });
}

function renderSchedules(schedules) {
  const tbody=$("schedulesBody");
  if(!tbody)
    return;
  const filters={ query:$("scheduleSearch")?.value??"",account:$("scheduleAccountFilter")?.value??"",from:$("scheduleFrom")?.value??"",through:$("scheduleThrough")?.value??"" };
  const rows=filterSchedules(schedules,filters);
  const currencies=indexBy(state.currencies??[],"CURRENCYID");
  const today=localToday();

  rows.sort((left,right) => String(left.NEXTOCCURRENCEDATE||left.TRANSDATE||"").localeCompare(String(right.NEXTOCCURRENCEDATE||right.TRANSDATE||"")));

  if(rows.length===0) {
    tbody.innerHTML='<tr><td colspan="10" class="muted">No schedules match the current filters.</td></tr>';
    $("schedulesStatus").textContent=filters.from&&filters.through&&filters.from>filters.through? "The start date must not be after the end date.":`${rows.length} shown / ${schedules.length} loaded`;
    return;
  }
  $("schedulesStatus").textContent=`${rows.length} shown / ${schedules.length} loaded`;

  tbody.innerHTML=rows.map(schedule => {
    const account=state.accounts?.find(item => String(item.ACCOUNTID)===String(schedule.ACCOUNTID));
    const destination=state.accounts?.find(item => String(item.ACCOUNTID)===String(schedule.TOACCOUNTID));
    const payee=state.payees?.find(item => String(item.PAYEEID)===String(schedule.PAYEEID));
    const currency=account? currencies.get(String(account.CURRENCYID)):null;
    const symbol=currency? `${currency.CURRENCY_SYMBOL||currency.CURRENCYNAME} `:"";
    const splits=getBudgetSplits(schedule.BDID);
    const expanded=expandedSchedules.has(String(schedule.BDID));
    const isTransfer=schedule.TRANSCODE===TRANSCODE_TRANSFER;
    const nextDate=schedule.NEXTOCCURRENCEDATE||schedule.TRANSDATE||"—";
    const disabled=isScheduleDisabled(schedule.STATUS);
    const isOverdue=Boolean(schedule.NEXTOCCURRENCEDATE)&&fmtDate(schedule.NEXTOCCURRENCEDATE)<today&&!disabled;
    const executable=Boolean(schedule.NEXTOCCURRENCEDATE)&&repeatOption(schedule.REPEATS)&&!disabled;
    const executeTitle=executable? "Execute this scheduled transaction":disabled? "Activate this schedule before executing":!schedule.NEXTOCCURRENCEDATE? "No next occurrence date":"Unsupported recurrence type";
    const toggleBtn=disabled? `<button type="button" class="toggleScheduleStatus" data-bdid="${esc(schedule.BDID)}" title="Enable this schedule">Activate</button>`:`<button type="button" class="toggleScheduleStatus" data-bdid="${esc(schedule.BDID)}" title="Stop this schedule from being executed">Disable</button>`;
    const splitsBtn=splits.length? `<button type="button" class="showScheduleSplits" data-bdid="${esc(schedule.BDID)}" aria-expanded="${expanded}">${expanded? "Hide splits":`Show splits (${splits.length})`}</button>`:"";
    const actions=`<button type="button" class="editSchedule" data-bdid="${esc(schedule.BDID)}" title="Edit this schedule">Edit</button> ${toggleBtn} <button type="button" class="executeSchedule" data-bdid="${esc(schedule.BDID)}"${executable? "":" disabled"} title="${esc(executeTitle)}">Execute</button> <button type="button" class="deleteSchedule" data-bdid="${esc(schedule.BDID)}" title="Delete this schedule">Delete</button>${splitsBtn}`;
    const amount=Number(schedule.TRANSAMOUNT??0);
    const mainRow=`<tr><td>${esc(schedule.BDID)}</td><td>${getTypeBadge(schedule.TRANSCODE)}${isTransfer? ` <span class="muted">${esc(destination?.ACCOUNTNAME??"?")}</span>`:""}</td><td>${esc(fmtDate(schedule.TRANSDATE))}</td><td>${esc(account?.ACCOUNTNAME??schedule.ACCOUNTID)}</td><td>${esc(payee?.PAYEENAME??(Number(schedule.PAYEEID)<=0? "":schedule.PAYEEID))}</td><td class="num amount-cell"><span class="money-${amount>=0? "in":"out"}">${symbol}${esc(Math.abs(amount).toLocaleString(undefined,{ minimumFractionDigits:2,maximumFractionDigits:2 }))}</span></td><td>${esc(getRepeatText(schedule.REPEATS,schedule.NUMOCCURRENCES))}</td><td${isOverdue? ' style="color:#b42318;font-weight:600"':''}>${esc(fmtDate(nextDate))}</td><td>${getStatusBadge(schedule.STATUS)}</td><td><div class="row">${actions}</div></td></tr>`;
    const detailRow=splits.length&&expanded? `<tr class="split-detail-row"><td colspan="10">${splitDetailHtml(schedule,splits,{ categoryById:indexBy(state.categories??[],"CATEGID"),symbol })}</td></tr>`:"";
    return mainRow+detailRow;
  }).join("");
}

// Read-only view of schedules that still need action, shared by the overview
// dashboard and the navigation attention indicator.
export function scheduleOverview(limit=5) {
  const today=localToday();
  const byDate=(left,right) => fmtDate(left.NEXTOCCURRENCEDATE).localeCompare(fmtDate(right.NEXTOCCURRENCEDATE));
  const rows=(state.schedules??[]).filter(schedule => !isScheduleDisabled(schedule.STATUS)&&schedule.NEXTOCCURRENCEDATE);
  const due=rows.filter(schedule => fmtDate(schedule.NEXTOCCURRENCEDATE)<=today).sort(byDate);
  const overdue=due.filter(schedule => fmtDate(schedule.NEXTOCCURRENCEDATE)<today).length;
  return {
    total: rows.length,
    overdue,
    dueToday: due.length-overdue,
    attention: due.length,
    items: [...due,...rows.filter(schedule => fmtDate(schedule.NEXTOCCURRENCEDATE)>today).sort(byDate)].slice(0,Math.max(0,limit))
  };
}

function updateScheduleAttention() {
  const badge=$("navSchedulesAttention");
  if(!badge)
    return;
  const { overdue,dueToday,attention }=scheduleOverview(0);
  let text="";
  if(attention)
    text=overdue&&dueToday? `${attention} due`:overdue? `${overdue} overdue`:`${dueToday} due`;
  badge.textContent=text;
  badge.classList.toggle("hidden",!attention);
  badge.title=attention? [overdue? `${overdue} overdue`:"",dueToday? `${dueToday} due today`:""].filter(Boolean).join(", "):"";
}

async function loadSchedules() {
  const schedules=state.schedules??[];
  setOptions("scheduleAccountFilter",state.accounts??[],"ACCOUNTID","ACCOUNTNAME","","All accounts","No accounts available");
  const total=schedules.length;
  const active=schedules.filter(schedule => !isScheduleDisabled(schedule.STATUS)).length;
  const today=localToday();
  const overdue=schedules.filter(schedule => !isScheduleDisabled(schedule.STATUS)&&schedule.NEXTOCCURRENCEDATE&&fmtDate(schedule.NEXTOCCURRENCEDATE)<today).length;
  renderMiniOverview("schedulesMiniOverview",[
    { label:"Total Schedules",value:total },
    { label:"Active",value:active },
    { label:"Overdue",value:overdue,tone:overdue>0? "attention":undefined }
  ]);
  renderSchedules(schedules);
  updateScheduleAttention();
}

// ── Initialisation ──────────────────────────────────────────────────────────

export function initSchedules(reload) {
  reloadWorkspace=reload;
  const repeatSelect=$("scheduleRepeat");
  if(repeatSelect) {
    repeatSelect.innerHTML=REPEAT_OPTIONS.map(option => `<option value="${option.value}">${esc(option.label.replace("%s","N"))}</option>`).join("");
    repeatSelect.value=String(REPEAT_FREQ.MONTHLY);
    repeatSelect.addEventListener("change",() => updateNumOccurrencesField(true));
  }

  const form=$("scheduleForm");
  if(form)
    form.addEventListener("submit",handleScheduleSubmit);

  const cancelBtn=$("cancelScheduleEdit");
  if(cancelBtn)
    cancelBtn.addEventListener("click",() => {
      if(pendingCreate&&!confirm("The previous creation may have succeeded. Check the schedule list before creating another. Cancel this pending form?"))
        return;
      resetScheduleForm();
    });

  const formPanel=$("scheduleFormPanel");
  if(formPanel)
    formPanel.addEventListener("toggle",() => {
      if(formPanel.open&&!$("scheduleRecordId").value)
        showNewForm();
    });

  $("scheduleTranscode")?.addEventListener("change",updateTransferFields);
  $("scheduleToAccount")?.addEventListener("change",() => {
    $("scheduleAmountReceived").value="";
  });
  $("schedulePayee")?.addEventListener("change",() => {
    const category=defaultCategoryForPayee($("schedulePayee").value,state.payees??[],state.categories??[]);
    if(category)
      $("scheduleCategory").value=category;
  });

  $("addSplitRowBtn")?.addEventListener("click",() => addSplitRow());

  const splitContainer=$("splitRowsContainer");
  if(splitContainer) {
    splitContainer.addEventListener("click",event => {
      const button=event.target.closest(".remove-split-row");
      if(button)
        removeSplitRow(button);
    });
    splitContainer.addEventListener("input",event => {
      if(event.target.classList.contains("split-amount"))
        updateSplitTotal();
    });
  }

  const schedulesBody=$("schedulesBody");
  if(schedulesBody) {
    schedulesBody.addEventListener("click",async event => {
      const button=event.target.closest(".editSchedule,.toggleScheduleStatus,.executeSchedule,.deleteSchedule,.showScheduleSplits");
      if(!button)
        return;
      const bdid=button.dataset.bdid;
      if(button.classList.contains("showScheduleSplits")) {
        toggleScheduleRow(bdid);
        renderSchedules(state.schedules??[]);
        return;
      }
      if(button.classList.contains("editSchedule")) {
        const schedule=findSchedule(bdid);
        if(schedule)
          showEditForm(schedule);
        return;
      }
      if(button.classList.contains("executeSchedule"))
        await executeSchedule(bdid);
      else if(button.classList.contains("toggleScheduleStatus"))
        await toggleScheduleStatus(bdid);
      else
        await deleteSchedule(bdid);
    });
  }

  $("scheduleSearch")?.addEventListener("input",() => renderSchedules(state.schedules??[]));
  $("scheduleAccountFilter")?.addEventListener("change",() => renderSchedules(state.schedules??[]));
  $("scheduleFrom")?.addEventListener("change",() => renderSchedules(state.schedules??[]));
  $("scheduleThrough")?.addEventListener("change",() => renderSchedules(state.schedules??[]));
  $("clearScheduleFilters")?.addEventListener("click",() => {
    $("scheduleSearch").value="";
    $("scheduleAccountFilter").value="";
    $("scheduleFrom").value="";
    $("scheduleThrough").value="";
    renderSchedules(state.schedules??[]);
    $("scheduleSearch").focus();
  });
}

export { loadSchedules,renderSchedules,filterSchedules,showNewForm,showEditForm,resetScheduleForm,splitRequests,collectSplitData,schedulePayload,checkSplitsUnchanged };
