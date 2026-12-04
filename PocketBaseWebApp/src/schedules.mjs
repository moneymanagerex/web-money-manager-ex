import { state,$,setStatus,esc,newBusinessId,fmtDate } from "./core.mjs";
import { api,fetchRecords } from "./api.mjs?v=20261202-schedules";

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

function getTypeBadge(transcode) {
  if (transcode === TRANSCODE_DEPOSIT) return '<span class="type-badge type-deposit">Deposit</span>';
  if (transcode === TRANSCODE_WITHDRAWAL) return '<span class="type-badge type-withdrawal">Withdrawal</span>';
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
    
    const nextDate = schedule.NEXTOCCURRENCEDATE || schedule.TRANSDATE || "—";
    const amountParts = getAmountParts(schedule.TRANSAMOUNT);
    const isOverdue = schedule.NEXTOCCURRENCEDATE && schedule.NEXTOCCURRENCEDATE < todayStr && schedule.STATUS !== "Off";
    
    return `<tr>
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
  $("scheduleNotes").value = schedule.NOTES || "";
  $("scheduleStatus").value = schedule.STATUS || "";
  $("scheduleRepeat").value = schedule.REPEATS ?? "";
  $("scheduleNumOccurrences").value = schedule.NUMOCCURRENCES ?? "";
  
  // Toggle to account (for transfers - not commonly used in schedules but support it)
  const toAccountLabel = $("scheduleToAccountLabel");
  if (toAccountLabel) toAccountLabel.classList.add("hidden");
  const toAccountSelect = $("scheduleToAccount");
  if (toAccountSelect) toAccountSelect.classList.add("hidden");
  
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
  $("scheduleNotes").value = "";
  $("scheduleStatus").value = "";
  $("scheduleRepeat").value = 3; // Default: Monthly
  $("scheduleNumOccurrences").value = "";
  
  const toAccountLabel = $("scheduleToAccountLabel");
  if (toAccountLabel) toAccountLabel.classList.add("hidden");
  const toAccountSelect = $("scheduleToAccount");
  if (toAccountSelect) toAccountSelect.classList.add("hidden");
  
  $("scheduleFormTitle").textContent = "New scheduled transaction";
  $("saveScheduleButton").textContent = "Create schedule";
  $("cancelScheduleEdit").classList.add("hidden");
  
  const panel = $("scheduleFormPanel");
  if (panel) panel.open = true;
}

// Handle form submission (create or update)
async function handleScheduleSubmit(event) {
  event.preventDefault();
  const panel = $("scheduleFormPanel");
  const statusEl = $("scheduleFormStatus");
  
  try {
    const recordId = $("scheduleRecordId").value;
    const transcode = $("scheduleTranscode").value;
    const date = $("scheduleDate").value;
    const accountId = $("scheduleAccount").value;
    const payeeId = $("schedulePayee").value;
    const categoryId = $("scheduleCategory").value;
    const amount = $("scheduleAmount").value;
    const notes = $("scheduleNotes").value.trim();
    const status = $("scheduleStatus").value || "";
    const repeats = $("scheduleRepeat").value ? Number($("scheduleRepeat").value) : null;
    const numOccurrences = $("scheduleNumOccurrences").value ? Number($("scheduleNumOccurrences").value) : null;
    
    // Validation
    if (!date) throw Error("Date is required");
    if (!accountId && !["Deposit", "Withdrawal"].includes(transcode)) throw Error("Account is required");
    if (!payeeId || Number(payeeId) < 0) throw Error("Payee is required");
    if (!amount || isNaN(Number(amount))) throw Error("Valid amount is required");
    if (!["", "Off", "Activated"].includes(status)) throw Error("Invalid status");
    
    const base = state.pbUrl;
    const token = state.token;
    
    if (recordId) {
      // Update existing schedule
      const record = await api(base, `/api/collections/BILLSDEPOSITS_V1/${recordId}`, {
        method: "PATCH",
        body: JSON.stringify({
          BDID: Number(recordId),
          TRANSCODE: transcode,
          ACCOUNTID: Number(accountId),
          TOACCOUNTID: null,
          PAYEEID: Number(payeeId),
          CATEGID: categoryId ? Number(categoryId) : null,
          TRANSAMOUNT: Number(amount),
          NOTES: notes,
          STATUS: status,
          REPEATS: repeats,
          NUMOCCURRENCES: numOccurrences,
          NEXTOCCURRENCEDATE: null
        })
      }, token);
      
      setStatus(statusEl, `Schedule #${recordId} updated.`, "ok");
    } else {
      // Create new schedule
      const bdid = newBusinessId();
      const today = new Date().toISOString().slice(0, 10);
      
      const record = await api(base, "/api/collections/BILLSDEPOSITS_V1", {
        method: "POST",
        body: JSON.stringify({
          BDID: bdid,
          TRANSCODE: transcode,
          ACCOUNTID: Number(accountId),
          TOACCOUNTID: null,
          PAYEEID: Number(payeeId),
          CATEGID: categoryId ? Number(categoryId) : null,
          TRANSAMOUNT: Number(amount),
          NOTES: notes,
          STATUS: status || "Activated",
          REPEATS: repeats,
          NUMOCCURRENCES: numOccurrences,
          TRANSDATE: date,
          NEXTOCCURRENCEDATE: calculateNextOccurrence(date, repeats, numOccurrences) || date
        })
      }, token);
      
      setStatus(statusEl, `Schedule #${bdid} created.`, "ok");
    }
    
    // Refresh workspace data
    await loadWorkspace();
    
    // Reset form
    showNewForm();
    
  } catch (error) {
    setStatus(statusEl, error.message, "error");
  }
}

// Execute a schedule: create actual transaction and update schedule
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
    
    await api(base, "/api/collections/CHECKINGACCOUNT_V1", {
      method: "POST",
      body: JSON.stringify(transData)
    }, token);
    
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
    
    setStatus(statusEl, `Schedule #${bdid} executed. Transaction #${transId} created.`, "ok");
    
    // Refresh workspace data
    await loadWorkspace();
    
  } catch (error) {
    setStatus(statusEl, error.message, "error");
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
    await loadWorkspace();
    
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
    await loadWorkspace();
    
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
export function initSchedules() {
  const form = $("scheduleForm");
  if (form) {
    form.addEventListener("submit", handleScheduleSubmit);
  }
  
  // Cancel edit button
  const cancelBtn = $("cancelScheduleEdit");
  if (cancelBtn) {
    cancelBtn.addEventListener("click", () => showNewForm());
  }
  
  // New schedule button (opens form panel)
  const newBtn = $("scheduleFormPanel")?.querySelector("summary");
  if (newBtn && !newBtn.hasAttribute("data-listened")) {
    newBtn.setAttribute("data-listened", "true");
    // The details element handles opening/closing automatically
  }
  
  // Event delegation for schedule actions
  const tableWrap = $("schedulesBody");
  if (tableWrap) {
    tableWrap.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-schedule-action]");
      if (!button) return;
      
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
