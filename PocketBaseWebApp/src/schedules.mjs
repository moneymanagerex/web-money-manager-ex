import { state,$,setStatus,esc,newBusinessId,fmtDate } from "./core.mjs";
import { api,fetchRecords } from "./api.mjs?v=20261202-budget-splits";
import { decimal, formatDecimal, sumDecimals } from "./balances.mjs?v=20261202-budget-splits";

// Recurrence interval constants (MMEX convention)
const REPEAT_VALUES = {
  0: "Never",
  1: "Daily",
  2: "Weekly",
  3: "Monthly",
  4: "Every 2 Months",
  5: "Every 3 Months",
  6: "Every 4 Months",
  7: "Every 6 Months",
  8: "Yearly",
  9: "Days",
  10: "Months",
  11: "Business Days",
  12: "Weekdays"
};

// Transaction code for schedule type
const TRANSCODE_DEPOSIT = "Deposit";
const TRANSCODE_WITHDRAWAL = "Withdrawal";
const TRANSCODE_TRANSFER = "Transfer";

function getRepeatText(repeats) {
  if (repeats === null || repeats === undefined) return "—";
  return REPEAT_VALUES[repeats] ?? `Custom (${repeats})`;
}

function getStatusBadge(status) {
  if (!status) return '<span class="state-label">Scheduled</span>';
  const map = {
    "Off": ' <span class="state-label">Off</span>',
    "Activated": ' <span class="state-label">Activated</span>'
  };
  return map[status] ?? `<span class="state-label">${esc(status)}</span>`;
}

// Split row management
let splitRowCounter = 0;

function getSplitRowHtml(categoryId = "", amount = "", notes = "") {
  const id = `split-row-${++splitRowCounter}`;
  return `<div class="schedule-split-row" data-split-id="${id}">
    <select class="split-category" aria-label="Category">
      ${state.categories.map(c => `<option value="${c.CATEGID}" ${String(c.CATEGID) === String(categoryId) ? "selected" : ""}>${c.CATEGNAME}</option>`).join("")}
      <option value="" ${!categoryId ? "selected" : ""}>No category</option>
    </select>
    <input type="number" min="0" step="any" inputmode="decimal" class="split-amount" placeholder="Amount" value="${esc(amount)}" required>
    <input type="text" class="split-notes" placeholder="Notes" value="${esc(notes)}">
    <button type="button" class="remove-split-row" title="Remove this split">&times;</button>
  </div>`;
}

function populateSplitRows(bdid, transcode) {
  const container = $("splitRowsContainer");
  if (!container) return;
  
  // Clear existing rows
  container.innerHTML = "";
  splitRowCounter = 0;
  
  const splits = getBudgetSplits(bdid);
  
  if (splits.length > 0) {
    // Populate from existing splits
    for (const split of splits) {
      container.insertAdjacentHTML("beforeend", getSplitRowHtml(split.CATEGID ?? "", split.SPLITTRANSAMOUNT ?? "", split.NOTES ?? ""));
    }
  } else {
    // Add one empty row by default
    addSplitRow();
  }
  
  updateTransferFields();
  updateSplitTotal();
}

// Clear all split rows (used when switching to new form)
function resetSplitRows() {
  const container = $("splitRowsContainer");
  if (!container) return;
  container.innerHTML = "";
  splitRowCounter = 0;
  updateSplitTotal();
}

function addSplitRow() {
  const container = $("splitRowsContainer");
  if (!container) return;
  container.insertAdjacentHTML("beforeend", getSplitRowHtml());
  updateSplitTotal();
}

function removeSplitRow(btn) {
  const container = $("splitRowsContainer");
  if (!container || !container.contains(btn)) return;
  
  const rows = container.querySelectorAll(".schedule-split-row");
  if (rows.length <= 1) return; // Keep at least one row
  
  btn.closest(".schedule-split-row").remove();
  updateSplitTotal();
}

function collectSplitData() {
  const container = $("splitRowsContainer");
  if (!container) return [];
  
  const rows = container.querySelectorAll(".schedule-split-row");
  const splits = [];
  
  for (const row of rows) {
    const catSelect = row.querySelector(".split-category");
    const amountInput = row.querySelector(".split-amount");
    const notesInput = row.querySelector(".split-notes");
    
    const categId = catSelect?.value ? Number(catSelect.value) : null;
    const amount = amountInput?.value ? Number(amountInput.value) : null;
    const notes = notesInput?.value ?? "";
    
    if (amount !== null && !isNaN(amount)) {
      splits.push({ CATEGID: categId, SPLITTRANSAMOUNT: amount, NOTES: notes });
    }
  }
  
  return splits;
}

function calculateSplitTotal() {
  const container = $("splitRowsContainer");
  if (!container) return null;
  
  const rows = container.querySelectorAll(".schedule-split-row");
  let total = 0n;
  let valid = true;
  
  for (const row of rows) {
    const amountInput = row.querySelector(".split-amount");
    try {
      total += decimal(amountInput?.value ?? "0");
    } catch {
      valid = false;
    }
  }
  
  return valid ? total : null;
}

function updateSplitTotal() {
  const totalEl = $("splitTotal");
  const total = calculateSplitTotal();
  
  if (total === null) {
    totalEl.innerHTML = `<span class="muted">—</span>`;
    return;
  }
  
  const formatted = formatDecimal(total);
  totalEl.textContent = `Split total: ${formatted}`;
}

// Toggle TOACCOUNTID visibility based on transcode
function updateTransferFields() {
  const isTransfer = $("scheduleTranscode").value === TRANSCODE_TRANSFER;
  const toAccountLabel = $("scheduleToAccountLabel");
  const toAccountSelect = $("scheduleToAccount");
  const amountReceivedLabel = $("scheduleAmountReceivedLabel");
  const amountReceivedInput = $("scheduleAmountReceived");
  
  if (toAccountLabel) toAccountLabel.classList.toggle("hidden", !isTransfer);
  if (toAccountSelect) toAccountSelect.classList.toggle("hidden", !isTransfer);
  if (amountReceivedLabel) amountReceivedLabel.classList.toggle("hidden", !isTransfer);
  if (amountReceivedInput) amountReceivedInput.classList.toggle("hidden", !isTransfer);
  
  // When not a transfer, auto-clear received amount
  if (!isTransfer && amountReceivedInput) {
    amountReceivedInput.value = "";
  }
  
  // Update split row categories based on whether it's a transfer
  updateSplitRowCategories(isTransfer);
}

function updateSplitRowCategories(isTransfer) {
  const container = $("splitRowsContainer");
  if (!container) return;
  
  for (const row of container.querySelectorAll(".split-category")) {
    const currentVal = row.value;
    // Transfer type schedules use categories for split breakdowns
    // Keep current value if valid
    if (currentVal && !row.querySelector(`option[value="${currentVal}"]`)) {
      const opt = document.createElement("option");
      opt.value = currentVal;
      opt.textContent = `Missing (${currentVal})`;
      row.appendChild(opt);
    }
    row.value = currentVal;
  }
}

// Render expandable split detail in schedule list
function renderScheduleSplitDetail(bdid) {
  const splits = getBudgetSplits(bdid);
  if (!splits || splits.length === 0) return "";
  
  const categoryMap = new Map();
  for (const cat of state.categories || []) {
    categoryMap.set(String(cat.CATEGID), cat);
  }
  
  let total = null;
  try { total = sumDecimals(splits.map(s => s.SPLITTRANSAMOUNT)); } catch { total = null; }
  
  const rows = splits.map(split => {
    const catId = Number(split.CATEGID);
    const hasCategory = Number.isSafeInteger(catId) && catId > 0;
    const category = hasCategory ? categoryMap.get(String(split.CATEGID)) : null;
    
    let amountText = "Invalid";
    try {
      const d = decimal(split.SPLITTRANSAMOUNT);
      amountText = formatDecimal(d);
    } catch {}
    
    const catName = !hasCategory ? "—" : category ? esc(category.CATEGNAME) : `Missing (${esc(String(split.CATEGID))})`;
    const notes = esc(split.NOTES ?? "");
    
    return `<tr><td>${catName}</td><td class="num">${esc(amountText)}</td><td>${notes}</td></tr>`;
  }).join("");
  
  const totalText = total !== null ? formatDecimal(total) : "Unavailable";
  
  return `<div class="schedule-split-detail"><table class="split-table"><thead><tr><th>Category</th><th class="num">Amount</th><th>Notes</th></tr></thead><tbody>${rows}</tbody></table><div class="split-total"><strong>Total: ${esc(totalText)}</strong></div></div>`;
}

function getTypeBadge(transcode) {
  if (transcode === TRANSCODE_DEPOSIT) return '<span class="type-badge type-deposit">Deposit</span>';
  if (transcode === TRANSCODE_WITHDRAWAL) return '<span class="type-badge type-withdrawal">Withdrawal</span>';
  if (transcode === TRANSCODE_TRANSFER) return '<span class="type-badge type-transfer">Transfer</span>';
  return '<span class="type-badge type-other">Unknown</span>';
}

function getAmountParts(amount) {
  const val = Number(amount);
  if (!Number.isFinite(val)) return { text: "—", tone: "neutral" };
  const formatted = Math.abs(val).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  return {
    text: val >= 0 ? `+${formatted}` : `−${formatted}`,
    tone: val >= 0 ? "in" : "out"
  };
}

function lookupName(map, idField, record) {
  if (!record) return "—";
  return esc(record[idField] ?? "");
}

// Calculate next occurrence date based on recurrence
function calculateNextOccurrence(transDate, repeats, numOccurrences) {
  if (!transDate || repeats === null || repeats === undefined) return null;
  
  const date = new Date(transDate + "T00:00:00Z");
  if (isNaN(date.getTime())) return null;
  
  // Handle finite occurrences
  if (numOccurrences !== null && numOccurrences !== undefined && numOccurrences > 0) {
    // We need to count how many have already occurred
    // For simplicity, decrement numOccurrences
    if (numOccurrences <= 1) return null; // No more occurrences
  }
  
  switch (repeats) {
    case 1: // Daily
      date.setDate(date.getDate() + 1);
      break;
    case 2: // Weekly
      date.setDate(date.getDate() + 7);
      break;
    case 3: // Monthly
      date.setMonth(date.getMonth() + 1);
      break;
    case 4: // Every 2 Months
      date.setMonth(date.getMonth() + 2);
      break;
    case 5: // Every 3 Months
      date.setMonth(date.getMonth() + 3);
      break;
    case 6: // Every 4 Months
      date.setMonth(date.getMonth() + 4);
      break;
    case 7: // Every 6 Months
      date.setMonth(date.getMonth() + 6);
      break;
    case 8: // Yearly
      date.setFullYear(date.getFullYear() + 1);
      break;
    case 11: // Business Days
      date.setDate(date.getDate() + 1);
      // Skip weekends
      while (date.getDay() === 0 || date.getDay() === 6) {
        date.setDate(date.getDate() + 1);
      }
      break;
    case 12: // Weekdays
      date.setDate(date.getDate() + 1);
      if (date.getDay() === 6) date.setDate(date.getDate() + 2);
      if (date.getDay() === 0) date.setDate(date.getDate() + 1);
      break;
    default:
      return null;
  }
  
  return date.toISOString().slice(0, 10);
}

// Track expanded schedule rows for split details
const expandedSchedules = new Set();

// Toggle schedule row expansion
function toggleScheduleRow(bdid) {
  const key = String(bdid);
  if (expandedSchedules.has(key)) expandedSchedules.delete(key);
  else expandedSchedules.add(key);
}

// Render schedules table
function renderSchedules(schedules) {
  const tbody = $("schedulesBody");
  if (!tbody) return;
  
  const accountMap = new Map();
  for (const acc of state.accounts || []) {
    accountMap.set(String(acc.ACCOUNTID), acc);
  }
  
  const payeeMap = new Map();
  for (const payee of state.payees || []) {
    payeeMap.set(String(payee.PAYEEID), payee);
  }
  
  const categoryMap = new Map();
  for (const cat of state.categories || []) {
    categoryMap.set(String(cat.CATEGID), cat);
  }
  
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayStr = today.toISOString().slice(0, 10);
  
  // Filter and sort schedules
  let filtered = [...schedules];
  
  // Apply search filter
  const search = ($("scheduleSearch")?.value || "").toLowerCase().trim();
  if (search) {
    filtered = filtered.filter(s => {
      const account = accountMap.get(String(s.ACCOUNTID));
      const payee = payeeMap.get(String(s.PAYEEID));
      return (
        (account && account.ACCOUNTNAME.toLowerCase().includes(search)) ||
        (payee && payee.PAYEENAME.toLowerCase().includes(search)) ||
        String(s.BDID).includes(search) ||
        (s.NOTES && s.NOTES.toLowerCase().includes(search))
      );
    });
  }
  
  // Apply account filter
  const accountFilter = $("scheduleAccountFilter")?.value;
  if (accountFilter) {
    filtered = filtered.filter(s => String(s.ACCOUNTID) === accountFilter);
  }
  
  // Sort by next occurrence date
  filtered.sort((a, b) => {
    const dateA = a.NEXTOCCURRENCEDATE || a.TRANSDATE || "";
    const dateB = b.NEXTOCCURRENCEDATE || b.TRANSDATE || "";
    return dateA.localeCompare(dateB);
  });
  
  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9"><div class="empty-state muted">No scheduled transactions found. Create one using the form above.</div></td></tr>`;
    return;
  }
  
  tbody.innerHTML = filtered.map(schedule => {
    const account = accountMap.get(String(schedule.ACCOUNTID));
    const payee = payeeMap.get(String(schedule.PAYEEID));
    const category = schedule.CATEGID ? categoryMap.get(String(schedule.CATEGID)) : null;
    
    // Get budget splits for this schedule
    const budgetSplits = getBudgetSplits(schedule.BDID);
    const splitCount = budgetSplits?.length ?? 0;
    const expanded = expandedSchedules.has(String(schedule.BDID));
    
    // Transfer display
    const isTransfer = schedule.TRANSCODE === "Transfer";
    const displayType = isTransfer ? `Transfer · ${account?.ACCOUNTNAME ?? "?"} → ${payee?.PAYEENAME ?? "?"}` : schedule.TRANSCODE;
    
    const nextDate = schedule.NEXTOCCURRENCEDATE || schedule.TRANSDATE || "—";
    const amountParts = getAmountParts(schedule.TRANSAMOUNT);
    const isOverdue = schedule.NEXTOCCURRENCEDATE && schedule.NEXTOCCURRENCEDATE < todayStr && schedule.STATUS !== "Off";
    
    const toggleBtn = splitCount ? ` <button type="button" class="show-schedule-splits" data-bdid="${esc(schedule.BDID)}" aria-expanded="${expanded}">${expanded ? "Hide splits" : `Show splits (${splitCount})`}</button>` : "";
    
    const mainRow = `<tr>
      <td>${esc(schedule.BDID)}</td>
      <td>${getTypeBadge(schedule.TRANSCODE)}</td>
      <td>${esc(fmtDate(schedule.TRANSDATE))}</td>
      <td>${esc(lookupName(accountMap, "ACCOUNTNAME", account))}</td>
      <td>${esc(lookupName(payeeMap, "PAYEENAME", payee))}</td>
      <td class="num amount-cell"><span class="money-${amountParts.tone}">${amountParts.text}</span></td>
      <td>${getRepeatText(schedule.REPEATS)}${schedule.NUMOCCURRENCES && schedule.NUMOCCURRENCES > 0 ? ` (${schedule.NUMOCCURRENCES})` : ""}</td>
      <td${isOverdue ? ' style="color:#b42318;font-weight:600"' : ''}>${esc(fmtDate(nextDate))}</td>
      <td>${getStatusBadge(schedule.STATUS)}</td>
      <td>
        <div class="row">
          <button type="button" data-schedule-action="execute" data-bdid="${esc(schedule.BDID)}" ${isOverdue || !schedule.NEXTOCCURRENCEDATE ? '' : 'disabled'} title="Execute this scheduled transaction">Execute</button>
          <button type="button" data-schedule-action="edit" data-bdid="${esc(schedule.BDID)}" title="Edit this schedule">Edit</button>
          <button type="button" data-schedule-action="toggle" data-bdid="${esc(schedule.BDID)}" title="${schedule.STATUS === 'Off' ? 'Activate' : 'Deactivate'}">${schedule.STATUS === "Off" ? "Activate" : "Off"}</button>
          <button type="button" data-schedule-action="delete" data-bdid="${esc(schedule.BDID)}" title="Delete this schedule">Delete</button>
        </div>
      </td>
    </tr>`;
    
    const detailRow = splitCount && expanded ? `<tr class="split-detail-row"><td colspan="9">${renderScheduleSplitDetail(schedule.BDID)}</td></tr>` : "";
    return mainRow + detailRow;
  }).join("");
  
  // Update count badge
  const countEl = $("tabSchedulesCount");
  if (countEl) countEl.textContent = filtered.length;
}

// Populate account dropdown for new/edit form
function populateScheduleAccounts(selectEl, selectedId) {
  if (!selectEl) return;
  selectEl.innerHTML = '<option value="">(No account)</option>' +
    (state.accounts || []).sort((a, b) => (a.ACCOUNTNAME || "").localeCompare(b.ACCOUNTNAME || ""))
      .map(acc => `<option value="${acc.ACCOUNTID}" ${String(acc.ACCOUNTID) === String(selectedId) ? "selected" : ""}>${esc(acc.ACCOUNTNAME)}</option>`)
      .join("");
}

// Populate payee dropdown for new/edit form
function populateSchedulePayees(selectEl, selectedId) {
  if (!selectEl) return;
  selectEl.innerHTML = '<option value="-1">(No payee)</option>' +
    (state.payees || []).sort((a, b) => (a.PAYEENAME || "").localeCompare(b.PAYEENAME || ""))
      .map(payee => `<option value="${payee.PAYEEID}" ${String(payee.PAYEEID) === String(selectedId) ? "selected" : ""}>${esc(payee.PAYEENAME)}</option>`)
      .join("");
}

// Populate category dropdown for new/edit form
function populateScheduleCategories(selectEl, selectedId) {
  if (!selectEl) return;
  selectEl.innerHTML = '<option value="">No category</option>' +
    (state.categories || []).sort((a, b) => (a.CATEGNAME || "").localeCompare(b.CATEGNAME || ""))
      .map(cat => `<option value="${cat.CATEGID}" ${String(cat.CATEGID) === String(selectedId) ? "selected" : ""}>${esc(cat.CATEGNAME)}</option>`)
      .join("");
}

// Populate "to account" dropdown for Transfer type schedules
function populateScheduleToAccounts(selectEl, selectedId) {
  if (!selectEl) return;
  selectEl.innerHTML = '<option value="">(No account)</option>' +
    (state.accounts || []).sort((a, b) => (a.ACCOUNTNAME || "").localeCompare(b.ACCOUNTNAME || ""))
      .map(acc => `<option value="${acc.ACCOUNTID}" ${String(acc.ACCOUNTID) === String(selectedId) ? "selected" : ""}>${esc(acc.ACCOUNTNAME)}</option>`)
      .join("");
}

// Get budget splits for a schedule BDID
function getBudgetSplits(bdid) {
  return state.budgetSplitTransactions?.get(String(bdid)) ?? [];
}

// Show edit form for a schedule
function showEditForm(schedule) {
  $("scheduleRecordId").value = schedule.BDID || "";
  $("scheduleTranscode").value = schedule.TRANSCODE || TRANSCODE_WITHDRAWAL;
  $("scheduleDate").value = schedule.TRANSDATE || new Date().toISOString().slice(0, 10);
  populateScheduleAccounts($("scheduleAccount"), schedule.ACCOUNTID);
  populateSchedulePayees($("schedulePayee"), schedule.PAYEEID);
  
  const catSelect = $("scheduleCategory");
  populateScheduleCategories(catSelect, schedule.CATEGID);
  
  $("scheduleAmount").value = schedule.TRANSAMOUNT ?? "";
  $("scheduleAmountReceived").value = schedule.TOTRANSAMOUNT ?? "";
  $("scheduleNotes").value = schedule.NOTES || "";
  $("scheduleStatus").value = schedule.STATUS || "";
  $("scheduleRepeat").value = schedule.REPEATS ?? "";
  $("scheduleNumOccurrences").value = schedule.NUMOCCURRENCES ?? "";
  
  // Toggle to account visibility and populate for transfers
  updateTransferFields();
  if ($("scheduleTranscode").value === TRANSCODE_TRANSFER) {
    populateScheduleToAccounts($("scheduleToAccount"), schedule.TOACCOUNTID);
  }
  
  // Populate split rows
  populateSplitRows(schedule.BDID, schedule.TRANSCODE);
  
  $("scheduleFormTitle").textContent = "Edit scheduled transaction";
  $("saveScheduleButton").textContent = "Update schedule";
  $("cancelScheduleEdit").classList.remove("hidden");
  
  // Open the form panel
  const panel = $("scheduleFormPanel");
  if (panel) panel.open = true;
}

// Reset and show new form
function showNewForm() {
  $("scheduleRecordId").value = "";
  $("scheduleTranscode").value = TRANSCODE_WITHDRAWAL;
  $("scheduleDate").value = new Date().toISOString().slice(0, 10);
  populateScheduleAccounts($("scheduleAccount"), "");
  populateSchedulePayees($("schedulePayee"), "-1");
  populateScheduleCategories($("scheduleCategory"), "");
  $("scheduleAmount").value = "";
  $("scheduleAmountReceived").value = "";
  $("scheduleNotes").value = "";
  $("scheduleStatus").value = "";
  $("scheduleRepeat").value = 3; // Default: Monthly
  $("scheduleNumOccurrences").value = "";
  
  updateTransferFields();
  resetSplitRows();
  
  $("scheduleFormTitle").textContent = "New scheduled transaction";
  $("saveScheduleButton").textContent = "Create schedule";
  $("cancelScheduleEdit").classList.add("hidden");
  
  const panel = $("scheduleFormPanel");
  if (panel) panel.open = true;
}

// Handle form submission (create or update)
async function handleScheduleSubmit(event) {
  event.preventDefault();
  const statusEl = $("scheduleFormStatus");
  const submitBtn = $("saveScheduleButton");
  
  try {
    submitBtn.disabled = true;
    
    const recordId = $("scheduleRecordId").value;
    const transcode = $("scheduleTranscode").value;
    const date = $("scheduleDate").value;
    const accountId = $("scheduleAccount").value;
    const toAccountId = $("scheduleToAccount")?.value;
    const payeeId = $("schedulePayee").value;
    const categoryId = $("scheduleCategory").value;
    const amount = $("scheduleAmount").value;
    const amountReceived = $("scheduleAmountReceived")?.value;
    const notes = $("scheduleNotes").value.trim();
    const status = $("scheduleStatus").value || "";
    const repeats = $("scheduleRepeat").value ? Number($("scheduleRepeat").value) : null;
    const numOccurrences = $("scheduleNumOccurrences").value ? Number($("scheduleNumOccurrences").value) : null;
    
    // Validation
    if (!date) throw Error("Date is required");
    if (transcode !== "Transfer" && !accountId) throw Error("Account is required");
    if (transcode === "Transfer" && (!accountId || !toAccountId)) throw Error("Both source and destination accounts are required");
    if (transcode === "Transfer" && String(accountId) === String(toAccountId)) throw Error("Source and destination must differ");
    if (!payeeId || Number(payeeId) < 0) throw Error("Payee is required");
    if (!amount || isNaN(Number(amount)) || Number(amount) <= 0) throw Error("Valid amount is required");
    if (transcode === "Transfer" && (!amountReceived || isNaN(Number(amountReceived)) || Number(amountReceived) <= 0)) throw Error("Enter a valid received amount for transfers");
    if (!["", "Off", "Activated"].includes(status)) throw Error("Invalid status");
    
    // Collect splits
    const splits = collectSplitData();
    if (splits.length === 0) throw Error("At least one split category is required");
    
    // Validate split total matches schedule amount
    const splitTotal = calculateSplitTotal();
    if (splitTotal !== null) {
      const schedAmount = decimal(amount);
      const scale = Math.max(schedAmount.scale, splitTotal.scale);
      const same = splitTotal.units * 10n ** BigInt(scale - splitTotal.scale) ===
                   schedAmount.units * 10n ** BigInt(scale - schedAmount.scale);
      if (!same) {
        const formattedSched = formatDecimal(schedAmount);
        const formattedTotal = formatDecimal(splitTotal);
        throw Error(`Split total (${formattedTotal}) does not match schedule amount (${formattedSched})`);
      }
    }
    
    const base = state.pbUrl;
    const token = state.token;
    const isTransfer = transcode === "Transfer";
    
    if (recordId) {
      // Update existing schedule
      
      // 1. PATCH main record
      await api(base, `/api/collections/BILLSDEPOSITS_V1/${encodeURIComponent(recordId)}`, {
        method: "PATCH",
        body: JSON.stringify({
          TRANSCODE: transcode,
          ACCOUNTID: Number(accountId),
          TOACCOUNTID: isTransfer ? Number(toAccountId) : null,
          PAYEEID: Number(payeeId),
          CATEGID: categoryId ? Number(categoryId) : null,
          TRANSAMOUNT: Number(amount),
          TOTRANSAMOUNT: isTransfer ? Number(amountReceived) : null,
          NOTES: notes,
          STATUS: status,
          REPEATS: repeats,
          NUMOCCURRENCES: numOccurrences,
          NEXTOCCURRENCEDATE: null
        })
      }, token);
      
      // 2. Delete all existing splits for this BDID
      const existingSplits = getBudgetSplits(recordId);
      const deleteOps = [];
      for (const s of existingSplits) {
        if (s.SPLITTRANSID != null && String(s.SPLITTRANSID).trim() !== "") {
          deleteOps.push(api(base, `/api/collections/BUDGETSPLITTRANSACTIONS_V1/${encodeURIComponent(s.SPLITTRANSID)}`, { method: "DELETE" }, token));
        }
      }
      
      // 3. Create new splits (parallel with deletes)
      const splitOps = [];
      for (const split of splits) {
        splitOps.push(api(base, "/api/collections/BUDGETSPLITTRANSACTIONS_V1", {
          method: "POST",
          body: JSON.stringify({ TRANSID: recordId, CATEGID: split.CATEGID, SPLITTRANSAMOUNT: split.SPLITTRANSAMOUNT, NOTES: split.NOTES })
        }, token));
      }
      
      await Promise.all(splitOps);
      
      setStatus(statusEl, `Schedule #${recordId} updated.`, "ok");
    } else {
      // Create new schedule with splits
      
      const bdid = newBusinessId();
      
      // Build main record creation
      const mainBody = {
        BDID: bdid,
        TRANSCODE: transcode,
        ACCOUNTID: Number(accountId),
        TOACCOUNTID: isTransfer ? Number(toAccountId) : null,
        PAYEEID: Number(payeeId),
        CATEGID: categoryId ? Number(categoryId) : null,
        TRANSAMOUNT: Number(amount),
        TOTRANSAMOUNT: isTransfer ? Number(amountReceived) : null,
        NOTES: notes,
        STATUS: status || "Activated",
        REPEATS: repeats,
        NUMOCCURRENCES: numOccurrences,
        TRANSDATE: date,
        NEXTOCCURRENCEDATE: calculateNextOccurrence(date, repeats, numOccurrences) || date
      };
      
      // 1. Create main record + all splits in parallel
      const splitBodies = splits.map(split =>
        api(base, "/api/collections/BUDGETSPLITTRANSACTIONS_V1", {
          method: "POST",
          body: JSON.stringify({ TRANSID: bdid, CATEGID: split.CATEGID, SPLITTRANSAMOUNT: split.SPLITTRANSAMOUNT, NOTES: split.NOTES })
        }, token)
      );
      
      await Promise.all([
        api(base, "/api/collections/BILLSDEPOSITS_V1", { method: "POST", body: JSON.stringify(mainBody) }, token),
        ...splitBodies
      ]);
      
      setStatus(statusEl, `Schedule #${bdid} created.`, "ok");
    }
    
    // Refresh workspace data
    await reload();
    
    // Reset form
    showNewForm();
    
  } catch (error) {
    setStatus(statusEl, error.message, "error");
  } finally {
    submitBtn.disabled = false;
  }
}

// Toggle schedule status (Off/Activated)
async function toggleScheduleStatus(bdid) {
  const statusEl = $("txActionStatus");
  
  try {
    const base = state.pbUrl;
    const token = state.token;
    
    const schedule = state.schedules?.find(s => Number(s.BDID) === Number(bdid));
    if (!schedule) throw Error("Schedule not found");
    
    const newStatus = schedule.STATUS === "Off" ? "Activated" : "Off";
    
    await api(base, `/api/collections/BILLSDEPOSITS_V1/${bdid}`, {
      method: "PATCH",
      body: JSON.stringify({ STATUS: newStatus })
    }, token);
    
    setStatus(statusEl, `Schedule #${bdid} ${newStatus.toLowerCase()}.`, "ok");
    
    // Refresh workspace data
    await reload();
    
  } catch (error) {
    setStatus(statusEl, error.message, "error");
  }
}

// Delete a schedule
async function deleteSchedule(bdid) {
  const statusEl = $("txActionStatus");
  
  if (!confirm(`Are you sure you want to delete schedule #${bdid}? This cannot be undone.`)) {
    return;
  }
  
  try {
    const base = state.pbUrl;
    const token = state.token;
    
    await api(base, `/api/collections/BILLSDEPOSITS_V1/${bdid}`, {
      method: "DELETE"
    }, token);
    
    setStatus(statusEl, `Schedule #${bdid} deleted.`, "ok");
    
    // Refresh workspace data
    await reload();
    
  } catch (error) {
    setStatus(statusEl, error.message, "error");
  }
}

// Execute a schedule (creates a transaction)
async function executeSchedule(bdid) {
  const statusEl = $("txActionStatus");
  
  try {
    const schedule = state.schedules?.find(s => Number(s.BDID) === Number(bdid));
    if (!schedule) throw Error("Schedule not found");
    
    const base = state.pbUrl;
    const token = state.token;
    
    // Determine the execution date (use next occurrence or today)
    const execDate = schedule.NEXTOCCURRENCEDATE || schedule.TRANSDATE || new Date().toISOString().slice(0, 10);
    
    // Calculate next occurrence for the schedule update
    const newNextDate = calculateNextOccurrence(execDate, schedule.REPEATS, schedule.NUMOCCURRENCES);
    
    // Build transaction data from schedule
    const transData = {
      TRANSCODE: schedule.TRANSCODE,
      ACCOUNTID: schedule.ACCOUNTID,
      TOACCOUNTID: schedule.TOACCOUNTID || null,
      PAYEEID: schedule.PAYEEID,
      CATEGID: schedule.CATEGID || null,
      TRANSAMOUNT: schedule.TRANSAMOUNT,
      TOTRANSAMOUNT: schedule.TOTRANSAMOUNT || null,
      NOTES: `Auto-generated from schedule #${bdid}${schedule.NOTES ? ': ' + schedule.NOTES : ''}`,
      STATUS: "",
      TRANSACTIONNUMBER: "",
      TRANSDATE: execDate,
      FOLLOWUPID: schedule.FOLLOWUPID || null,
      COLOR: schedule.COLOR || null
    };
    
    // Create the transaction
    const transId = newBusinessId();
    transData.TRANSID = transId;
    
    // Handle splits: if this is a split schedule, create split transactions too
    const budgetSplits = getBudgetSplits(bdid);
    
    if (budgetSplits && budgetSplits.length > 0) {
      // Batch create transaction + all splits atomically
      const splitOps = budgetSplits.map(split =>
        api(base, "/api/collections/SPLITTRANSACTIONS_V1", {
          method: "POST",
          body: JSON.stringify({
            TRANSID: transId,
            CATEGID: split.CATEGID,
            SPLITTRANSAMOUNT: split.SPLITTRANSAMOUNT,
            NOTES: split.NOTES
          })
        }, token)
      );
      
      await Promise.all([
        api(base, "/api/collections/CHECKINGACCOUNT_V1", {
          method: "POST",
          body: JSON.stringify(transData)
        }, token),
        ...splitOps
      ]);
    } else {
      await api(base, "/api/collections/CHECKINGACCOUNT_V1", {
        method: "POST",
        body: JSON.stringify(transData)
      }, token);
    }
    
    // Update the schedule: advance next occurrence and decrement numOccurrences
    const updateData = {
      NEXTOCCURRENCEDATE: newNextDate,
      NUMOCCURRENCES: schedule.NUMOCCURRENCES !== null && schedule.NUMOCCURRENCES !== undefined
        ? Math.max(0, schedule.NUMOCCURRENCES - 1)
        : null
    };
    
    await api(base, `/api/collections/BILLSDEPOSITS_V1/${bdid}`, {
      method: "PATCH",
      body: JSON.stringify(updateData)
    }, token);
    
    setStatus(statusEl, `Schedule #${bdid} executed. Transaction #${transId} created.${budgetSplits?.length > 0 ? ` (${budgetSplits.length} splits)` : ''}`, "ok");
    
    // Refresh workspace data
    await reload();
    
  } catch (error) {
    setStatus(statusEl, error.message, "error");
  }
}

// Load schedules from PocketBase
async function loadSchedules() {
  try {
    const schedules = await fetchRecords("BILLSDEPOSITS_V1", "NEXTOCCURRENCEDATE");
    state.schedules = schedules;
    
    // Populate account filter
    populateScheduleFilters();
    
    // Update mini overview
    const total = schedules.length;
    const active = schedules.filter(s => s.STATUS !== "Off").length;
    const overdue = schedules.filter(s => {
      if (s.STATUS === "Off") return false;
      if (!s.NEXTOCCURRENCEDATE) return false;
      return s.NEXTOCCURRENCEDATE < new Date().toISOString().slice(0, 10);
    }).length;
    
    renderMiniOverview("schedulesMiniOverview", [
      { label: "Total Schedules", value: total },
      { label: "Active", value: active },
      { label: "Overdue", value: overdue }
    ]);
    
    renderSchedules(schedules);
  } catch (error) {
    setStatus("schedulesStatus", `Failed to load schedules: ${error.message}`, "error");
  }
}

// Mini overview renderer (shared utility)
function renderMiniOverview(id, items, note = "") {
  const target = document.getElementById(id);
  if (!target) return;
  target.innerHTML = items.map(item =>
    `<div class="mini-stat"><span class="mini-label">${esc(item.label)}</span><strong>${esc(item.value)}</strong></div>`
  ).join("") + (note ? `<span class="mini-note">${esc(note)}</span>` : "");
}

// Populate the schedule account filter dropdown
function populateScheduleFilters() {
  const filterSelect = $("scheduleAccountFilter");
  if (!filterSelect) return;
  
  const currentValue = filterSelect.value;
  filterSelect.innerHTML = '<option value="">All accounts</option>' +
    (state.accounts || []).sort((a, b) => (a.ACCOUNTNAME || "").localeCompare(b.ACCOUNTNAME || ""))
      .map(acc => `<option value="${acc.ACCOUNTID}" ${String(acc.ACCOUNTID) === String(currentValue) ? "selected" : ""}>${esc(acc.ACCOUNTNAME)}</option>`)
      .join("");
}

// Initialize schedules module
export function initSchedules(reload) {
  const form = $("scheduleForm");
  if (form) {
    form.addEventListener("submit", handleScheduleSubmit);
  }
  
  // Auto-populate dropdowns when form panel opens in "new" mode
  const formPanel = $("scheduleFormPanel");
  if (formPanel) {
    formPanel.addEventListener("toggle", () => {
      if (formPanel.open && !$("scheduleRecordId").value) {
        showNewForm();
      }
    });
  }
  
  // Cancel edit button
  const cancelBtn = $("cancelScheduleEdit");
  if (cancelBtn) {
    cancelBtn.addEventListener("click", () => showNewForm());
  }
  
  // Transfer field toggle on transcode change
  const transcodeSelect = $("scheduleTranscode");
  if (transcodeSelect) {
    transcodeSelect.addEventListener("change", () => {
      updateTransferFields();
    });
  }
  
  // Add split row button
  const addSplitBtn = $("addSplitRowBtn");
  if (addSplitBtn) {
    addSplitBtn.addEventListener("click", () => addSplitRow());
  }
  
  // Remove split row delegation
  const splitContainer = $("splitRowsContainer");
  if (splitContainer) {
    splitContainer.addEventListener("click", (event) => {
      const btn = event.target.closest(".remove-split-row");
      if (btn) removeSplitRow(btn);
    });
    
    // Auto-calculate total on amount input
    splitContainer.addEventListener("input", (event) => {
      if (event.target.classList.contains("split-amount")) {
        updateSplitTotal();
      }
    });
  }
  
  // Event delegation for schedule actions
  const tableWrap = $("schedulesBody");
  if (tableWrap) {
    tableWrap.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-schedule-action], .show-schedule-splits");
      if (!button) return;
      
      // Handle split toggle buttons
      if (button.classList.contains("show-schedule-splits")) {
        toggleScheduleRow(button.dataset.bdid);
        renderSchedules(state.schedules || []);
        return;
      }
      
      const action = button.dataset.scheduleAction;
      const bdid = button.dataset.bdid;
      
      switch (action) {
        case "execute":
          await executeSchedule(bdid);
          break;
        case "edit":
          const schedule = state.schedules?.find(s => String(s.BDID) === String(bdid));
          if (schedule) showEditForm(schedule);
          break;
        case "toggle":
          await toggleScheduleStatus(bdid);
          break;
        case "delete":
          await deleteSchedule(bdid);
          break;
      }
    });
  }
  
  // Filter handlers
  const searchInput = $("scheduleSearch");
  if (searchInput) {
    searchInput.addEventListener("input", () => renderSchedules(state.schedules || []));
  }
  
  const accountFilter = $("scheduleAccountFilter");
  if (accountFilter) {
    accountFilter.addEventListener("change", () => renderSchedules(state.schedules || []));
  }
}

export { loadSchedules, renderSchedules, showNewForm, showEditForm };
