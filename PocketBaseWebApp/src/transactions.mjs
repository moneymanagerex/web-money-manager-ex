import { state,$,esc,setStatus,indexBy,fmtDate,newBusinessId } from "./core.mjs";
import { api,fetchRecords } from "./api.mjs?v=20261205-netbase";
import { localToday,decimal,formatDecimal,formatTransactionAmount,transactionAmountParts,parseStoredNumber,sumDecimals } from "./balances.mjs?v=20261205-netbase";
import { renderMiniOverview } from "./summary.mjs?v=20261205-netbase";
import { baseCurrencyId } from "./currencies.mjs?v=20261205-netbase";

function toBase(value,currency) {
  if(!Number.isFinite(value)||!currency)
    return NaN;
  const baseId=baseCurrencyId(state.baseCurrencyInfo);
  if(!baseId||Number(currency.CURRENCYID)===baseId)
    return value;
  const rate=Number(currency.BASECONVRATE??0);
  return rate>0? value/rate:NaN;
}

let reloadWorkspace,pendingCreate=null,receivedManually=false,priorSameCurrency=false;
function filteredNetBase(transactions,accounts,currencies,today=localToday()) {
  const aidx=indexBy(accounts,"ACCOUNTID"),cidx=indexBy(currencies,"CURRENCYID");
  let total=0;
  for(const t of transactions) {
    if(t.DELETEDTIME||t.STATUS==="V")
      continue;
    const date=fmtDate(t.TRANSDATE);
    if(date&&date>today)
      continue;
    const a=aidx.get(String(t.ACCOUNTID));
    const c=a? cidx.get(String(a.CURRENCYID)):null;
    const raw=Number(t.TRANSAMOUNT??0);
    const converted=t.TRANSCODE==="Deposit"? toBase(raw,c):t.TRANSCODE==="Withdrawal"? -toBase(raw,c):0;
    if(Number.isFinite(converted))
      total+=converted;
  }
  return total;
}
function toggleSplitRow(id) {
  const key=String(id);
  if(state.expandedSplitRows.has(key)) state.expandedSplitRows.delete(key); else state.expandedSplitRows.add(key);
}
function clearSplitExpansion() {
  state.expandedSplitRows.clear();
}
const statuses={ "": "Unreconciled",R: "Reconciled",V: "Void",F: "Follow up",D: "Duplicate" };
const timestamp=() => new Date().toISOString().replace("T"," ").slice(0,19);
const txPath=id => "/api/collections/CHECKINGACCOUNT_V1/records"+(id? "/"+encodeURIComponent(id):"");

function filterTransactions(transactions,{ query="",type="",account="",from="",through="",showDeleted=false },accounts,payees,categories) {
  const aidx=indexBy(accounts,"ACCOUNTID"),pidx=indexBy(payees,"PAYEEID"),cidx=indexBy(categories,"CATEGID"),q=query.trim().toLowerCase();
  return transactions.filter(t => {
    if((!showDeleted&&t.DELETEDTIME)||(type&&t.TRANSCODE!==type))
      return false;
    if(account&&String(t.ACCOUNTID)!==account&&String(t.TOACCOUNTID)!==account)
      return false;
    const date=fmtDate(t.TRANSDATE);
    if((from&&date<from)||(through&&date>through))
      return false;
    return !q||[t.TRANSID,t.TRANSDATE,t.TRANSCODE,t.NOTES,t.TRANSAMOUNT,aidx.get(String(t.ACCOUNTID))?.ACCOUNTNAME,aidx.get(String(t.TOACCOUNTID))?.ACCOUNTNAME,pidx.get(String(t.PAYEEID))?.PAYEENAME,cidx.get(String(t.CATEGID))?.CATEGNAME].some(x => String(x??"").toLowerCase().includes(q));
  });
}
function splitDetailHtml(t,splits,{ categoryById=new Map(),symbol="" }={}) {
  if(!splits||!splits.length)
    return "";
  const fmtAmount=value => symbol+formatDecimal(value);
  const rows=splits.map(split => {
    const catId=Number(split.CATEGID);
    const hasCategory=Number.isSafeInteger(catId)&&catId>0;
    const category=hasCategory? categoryById.get(String(split.CATEGID)):null;
    let amount=null;
    try { amount=decimal(split.SPLITTRANSAMOUNT); } catch { amount=null; }
    return { split,hasCategory,category,amount };
  });
  const invalidCount=rows.filter(row => row.amount===null).length;
  let total=null;
  if(!invalidCount) {
    try { total=sumDecimals(splits.map(split => split.SPLITTRANSAMOUNT)); } catch { total=null; }
  }
  let txDecimal=null;
  try { txDecimal=decimal(t.TRANSAMOUNT); } catch { txDecimal=null; }
  let match="unknown";
  if(total!==null&&txDecimal!==null) {
    const scale=Math.max(total.scale,txDecimal.scale);
    const same=total.units*10n**BigInt(scale-total.scale)===txDecimal.units*10n**BigInt(scale-txDecimal.scale);
    match=same? "match":"mismatch";
  }
  const body=rows.map(({ split,hasCategory,category,amount }) => {
    const catName=!hasCategory? "—":category? esc(category.CATEGNAME):`Missing category <span class="split-missing">(${esc(String(split.CATEGID))})</span>`;
    const amountText=amount!==null? esc(fmtAmount(amount)):'<span class="split-invalid" title="Invalid amount">Invalid amount</span>';
    const idTag=split.SPLITTRANSID!=null&&split.SPLITTRANSID!==""? ` <span class="split-id">#${esc(String(split.SPLITTRANSID))}</span>`:"";
    return `<tr><td>${catName}${idTag}</td><td class="num">${amountText}</td><td>${esc(split.NOTES??"")}</td></tr>`;
  }).join("");
  const totalText=total!==null? fmtAmount(total):"Unavailable";
  let matchHtml;
  if(match==="match")
    matchHtml='<span class="split-match split-match-ok">matches the transaction amount</span>';
  else if(match==="mismatch")
    matchHtml=`<span class="split-match split-match-warn">does not match the transaction amount (${esc(fmtAmount(txDecimal))})</span>`;
  else if(invalidCount)
    matchHtml=`<span class="split-match split-match-warn">total unavailable (${invalidCount} invalid amount${invalidCount>1? "s":""})</span>`;
  else
    matchHtml='<span class="split-match split-match-warn">transaction amount unavailable</span>';
  return `<div class="split-detail"><table class="split-table"><thead><tr><th>Category</th><th class="num">Amount</th><th>Notes</th></tr></thead><tbody>${body}</tbody></table><div class="split-total"><span>Total <strong>${esc(totalText)}</strong></span>${matchHtml}</div></div>`;
}
function renderTransactions() {
  const filters={ query: $("txSearch").value,type: $("txType").value,account: $("txFilterAccount").value,from: $("txFrom").value,through: $("txThrough").value,showDeleted: $("txShowDeleted").checked };
  const rows=filterTransactions(state.transactions,filters,state.accounts,state.payees,state.categories);
  const currencies=indexBy(state.currencies,"CURRENCYID");
  const baseCur=currencies.get(String(baseCurrencyId(state.baseCurrencyInfo)));
  const baseTotal=filteredNetBase(rows,state.accounts,state.currencies);
  renderMiniOverview("transactionsMiniOverview",[
    { label:"Withdrawals",value:rows.filter(transaction => transaction.TRANSCODE==="Withdrawal").length },
    { label:"Deposits",value:rows.filter(transaction => transaction.TRANSCODE==="Deposit").length },
    { label:"Transfers",value:rows.filter(transaction => transaction.TRANSCODE==="Transfer").length },
    { label:"Voided",value:rows.filter(transaction => transaction.STATUS==="V").length },
    { label:"Net (base)",value:Number.isFinite(baseTotal)? `${baseCur?.CURRENCY_SYMBOL||""} ${baseTotal.toLocaleString(undefined,{ minimumFractionDigits:2, maximumFractionDigits:2 })}`:"—"}
  ],"Counts follow the current filters; net excludes void, deleted and future-dated transactions and is converted to base currency.");
  const accounts=indexBy(state.accounts,"ACCOUNTID"),payees=indexBy(state.payees,"PAYEEID"),cats=indexBy(state.categories,"CATEGID");
  $("txBody").innerHTML=rows.length? rows.map(t => {
    const a=accounts.get(String(t.ACCOUNTID)),dest=accounts.get(String(t.TOACCOUNTID)),p=payees.get(String(t.PAYEEID)),c=cats.get(String(t.CATEGID));
    const txCurrency=a? currencies.get(String(a.CURRENCYID)):null;
    const sym=txCurrency? `${txCurrency.CURRENCY_SYMBOL||txCurrency.CURRENCYNAME} `:"";
    const protectedReason=state.protectedTransactions.get(String(t.TRANSID));
    const splits=state.splitTransactions.get(String(t.TRANSID))||[];
    const splitCount=splits.length;
    const expandedSplits=state.expandedSplitRows.has(String(t.id));
    const unsupported=!["Withdrawal","Deposit","Transfer"].includes(t.TRANSCODE)||!Object.hasOwn(statuses,t.STATUS??"");
    const toggleBtn=splitCount? ` <button type="button" class="showSplits" data-id="${esc(t.id)}" aria-expanded="${expandedSplits}">${expandedSplits? "Hide splits":`Show splits (${splitCount})`}</button>`:"";
    const actions=protectedReason? `${esc(protectedReason)} (read-only)${toggleBtn}`:unsupported? "Unsupported (read-only)"+toggleBtn:t.DELETEDTIME? `<button type="button" class="restoreTx" data-id="${esc(t.id)}">Restore</button>${toggleBtn}`:`<button type="button" class="editTx" data-id="${esc(t.id)}">Edit</button> <button type="button" class="duplicateTx" data-id="${esc(t.id)}">Duplicate</button> <button type="button" class="deleteTx" data-id="${esc(t.id)}">Delete</button>${toggleBtn}`;
    const transfer=t.TRANSCODE==="Transfer";
    const selectedAccount=$("txFilterAccount").value;
    const account=transfer&&selectedAccount? esc(accounts.get(selectedAccount)?.ACCOUNTNAME??selectedAccount):esc(a?.ACCOUNTNAME??t.ACCOUNTID);
    const parts=transactionAmountParts(t,selectedAccount);
    const amounts=parts.map(part => `<span class="money-${part.tone}">${sym}${esc(part.text)}</span>`).join(" ");
    const statusClass=t.DELETEDTIME? "state-deleted":t.STATUS==="R"? "state-reconciled":t.STATUS==="V"? "state-void":"state-open";
    const incomingTransfer=transfer&&selectedAccount&&String(t.TOACCOUNTID)===selectedAccount;
    const typeClass=transfer?(incomingTransfer? "type-deposit":"type-withdrawal"):t.TRANSCODE==="Deposit"? "type-deposit":t.TRANSCODE==="Withdrawal"? "type-withdrawal":"type-other";
    const displayType=transfer? `Transfer · ${incomingTransfer? "In":"Out"}`:t.TRANSCODE;
    const payee=transfer? (incomingTransfer? `< ${a?.ACCOUNTNAME??t.ACCOUNTID}`:`> ${dest?.ACCOUNTNAME??t.TOACCOUNTID}`):p?.PAYEENAME??(Number(t.PAYEEID)<=0? "":t.PAYEEID);
    const chip=splitCount? `<br><span class="split-chip" title="${splitCount} split ${splitCount===1? "entry":"entries"}">Split ×${splitCount}</span>`:"";
    const mainRow=`<tr><td>${esc(t.TRANSID)}</td><td>${esc(fmtDate(t.TRANSDATE))}</td><td><span class="type-badge ${typeClass}">${esc(displayType)}</span><br><span class="state-label ${statusClass}">${esc(t.DELETEDTIME? "Deleted":statuses[t.STATUS??""]??t.STATUS)}</span>${chip}</td><td>${account}</td><td>${esc(payee)}</td><td>${esc(c?.CATEGNAME??(Number(t.CATEGID)<=0? "":t.CATEGID))}</td><td class="num amount-cell">${amounts}</td><td>${esc(t.NOTES)}</td><td>${actions}</td></tr>`;
    const detailRow=splitCount&&expandedSplits? `<tr class="split-detail-row"><td colspan="9">${splitDetailHtml(t,splits,{ categoryById:cats,symbol:sym })}</td></tr>`:"";
    return mainRow+detailRow;
  }).join("") : `<tr><td colspan="9" class="muted">No transactions match the current filters.</td></tr>`;
  $("txStatus").textContent=filters.from&&filters.through&&filters.from>filters.through? "The start date must not be after the end date.":`${rows.length} shown / ${state.transactions.length} loaded (including deleted)`;
  document.querySelectorAll(".editTx").forEach(b => b.addEventListener("click",() => selectTxById(b.dataset.id)));
  document.querySelectorAll(".duplicateTx").forEach(b => b.addEventListener("click",() => selectTxById(b.dataset.id,true)));
  document.querySelectorAll(".deleteTx").forEach(b => b.addEventListener("click",() => setDeleted(b.dataset.id,true)));
  document.querySelectorAll(".restoreTx").forEach(b => b.addEventListener("click",() => setDeleted(b.dataset.id,false)));
  document.querySelectorAll(".showSplits").forEach(b => b.addEventListener("click",() => {
    toggleSplitRow(b.dataset.id);
    renderTransactions();
  }));
}
function setOptions(id,rows,key,name,empty="") {
  const select=$(id),selected=select.value;
  select.innerHTML=empty+rows.map(x => `<option value="${esc(x[key])}">${esc(x[name])}</option>`).join("");
  if(selected&&![...select.options].some(o => o.value===selected)) {
    const option=document.createElement("option");
    option.value=selected;
    option.textContent=`Missing reference (${selected})`;
    select.append(option);
  }
  if(selected)
    select.value=selected;
}
function selectValue(id,value,label) {
  const select=$(id),v=String(value??"");
  if(v&&![...select.options].some(o => o.value===v)) {
    const option=document.createElement("option");
    option.value=v;
    option.textContent=`Missing ${label} (${v})`;
    select.append(option);
  }
  select.value=v;
}
function updateTransferFields() {
  const transfer=$("newTxCode").value==="Transfer";
  $("txDestinationLabel").classList.toggle("hidden",!transfer);
  $("txSourceAccountCaption").textContent=transfer? "From account":"Account";
  $("txPayeeLabel").classList.toggle("hidden",transfer);
  $("txReceivedLabel").classList.toggle("hidden",!transfer);
  $("txAmountCaption").textContent=transfer? "Amount sent":"Amount";
  $("newTxDestination").required=transfer;
  if(transfer)
    $("newTxPayee").value="-1";
  const a=state.accounts.find(x => String(x.ACCOUNTID)===$("newTxAccount").value),b=state.accounts.find(x => String(x.ACCOUNTID)===$("newTxDestination").value);
  const sameCurrency=transfer&&a&&b&&String(a.CURRENCYID)===String(b.CURRENCYID);
  $("newTxReceived").required=transfer;
  if(sameCurrency&&!receivedManually)
    $("newTxReceived").value=$("newTxAmount").value;
  else if(transfer&&!sameCurrency&&priorSameCurrency&&!receivedManually)
    $("newTxReceived").value="";
  priorSameCurrency=Boolean(sameCurrency);
}
function populateNewTx() {
  setOptions("newTxAccount",state.accounts,"ACCOUNTID","ACCOUNTNAME",'<option value="">Select an account</option>');
  setOptions("newTxDestination",state.accounts,"ACCOUNTID","ACCOUNTNAME",'<option value="">Select an account</option>');
  setOptions("txFilterAccount",state.accounts,"ACCOUNTID","ACCOUNTNAME",'<option value="">All accounts</option>');
  setOptions("newTxCategory",state.categories,"CATEGID","CATEGNAME",'<option value="">No category</option>');
  setOptions("newTxPayee",state.payees,"PAYEEID","PAYEENAME",'<option value="-1">(No payee)</option>');
  if(!$("newTxDate").value)
    $("newTxDate").value=localToday();
  updateTransferFields();
}
function resetTransactionForm() {
  state.selected=null;
  pendingCreate=null;
  receivedManually=false;
  priorSameCurrency=false;
  $("newTxForm").reset();
  $("transactionFormPanel").open=false;
  $("newTxDate").value=localToday();
  $("txFormTitle").textContent="New transaction";
  $("createTxButton").textContent="Create transaction";
  $("clearEdit").classList.add("hidden");
  populateNewTx();
  setStatus("createTxStatus","");
}
function selectTxById(id,duplicate=false) {
  const t=state.transactions.find(x => x.id===id);
  if(!t||t.DELETEDTIME||state.protectedTransactions.has(String(t.TRANSID))||
    !["Withdrawal","Deposit","Transfer"].includes(t.TRANSCODE)||!Object.hasOwn(statuses,t.STATUS??""))
    return;
  $("transactionFormPanel").open=true;
  if(pendingCreate) {
    setStatus("createTxStatus","Resolve or cancel the unconfirmed creation before selecting another transaction.","error");
    return;
  }
  state.selected=duplicate? null:t;
  $("newTxCode").value=t.TRANSCODE;
  $("newTxDate").value=fmtDate(t.TRANSDATE);
  selectValue("newTxAccount",t.ACCOUNTID,"account");
  selectValue("newTxDestination",t.TOACCOUNTID||"","account");
  selectValue("newTxCategory",Number(t.CATEGID)>0? t.CATEGID:"","category");
  selectValue("newTxPayee",Number(t.PAYEEID)>0? t.PAYEEID:-1,"payee");
  $("newTxAmount").value=t.TRANSAMOUNT??"";
  $("newTxReceived").value=t.TOTRANSAMOUNT??"";
  receivedManually=true;
  $("newTxStatus").value=t.STATUS??"";
  $("newTxNotes").value=t.NOTES??"";
  $("txFormTitle").textContent=duplicate? `Duplicate transaction ${t.TRANSID}`:`Edit transaction ${t.TRANSID}`;
  $("createTxButton").textContent=duplicate? "Create duplicate":"Save changes";
  $("clearEdit").classList.remove("hidden");
  updateTransferFields();
  setStatus("createTxStatus",duplicate? "Review the copied fields before creating a new transaction; the original is unchanged.":"Editing existing transaction; other fields are preserved.");
  $("txFormTitle").scrollIntoView({ behavior: "smooth",block: "start" });
}
function defaultCategoryForPayee(payeeId,payees,categories) {
  const payee=payees.find(item => String(item.PAYEEID)===String(payeeId));
  const category=payee&&categories.find(item => Number(item.CATEGID)>0&&String(item.CATEGID)===String(payee.CATEGID));
  return category? String(category.CATEGID):null;
}
function transactionPayload() {
  const code=$("newTxCode").value,account=Number($("newTxAccount").value),destination=Number($("newTxDestination").value),amount=parseStoredNumber($("newTxAmount").value),received=code==="Transfer"? parseStoredNumber($("newTxReceived").value):null;
  if(!["Withdrawal","Deposit","Transfer"].includes(code)||!Object.hasOwn(statuses,$("newTxStatus").value))
    throw Error("Choose a supported transaction type and status.");
  if(!state.accounts.some(a => Number(a.ACCOUNTID)===account))
    throw Error("Choose an existing account.");
  if(!Number.isFinite(amount)||amount<=0)
    throw Error("Enter an amount greater than zero.");
  if(code==="Transfer"&&(!state.accounts.some(a => Number(a.ACCOUNTID)===destination)||account===destination))
    throw Error("Choose a different destination account.");
  if(code==="Transfer"&&(!Number.isFinite(received)||received<=0))
    throw Error("Enter an amount received greater than zero.");
  const payee=Number($("newTxPayee").value),category=$("newTxCategory").value? Number($("newTxCategory").value):null;
  if(payee!==-1&&!state.payees.some(p => Number(p.PAYEEID)===payee))
    throw Error("Choose an existing payee.");
  if(category!==null&&!state.categories.some(c => Number(c.CATEGID)===category))
    throw Error("Choose an existing category.");
  return { ACCOUNTID: account,TOACCOUNTID: code==="Transfer"? destination:null,PAYEEID: payee,TRANSCODE: code,TRANSAMOUNT: amount,TOTRANSAMOUNT: code==="Transfer"? received:null,STATUS: $("newTxStatus").value,NOTES: $("newTxNotes").value,CATEGID: category,TRANSDATE: $("newTxDate").value };
}
function changedFields(payload,selected) {
  const original={ ...selected,
    TOACCOUNTID: selected.TRANSCODE==="Transfer"? Number(selected.TOACCOUNTID):null,
    TOTRANSAMOUNT: selected.TRANSCODE==="Transfer"? Number(selected.TOTRANSAMOUNT):null,
    PAYEEID: Number(selected.PAYEEID)>0? Number(selected.PAYEEID):-1,
    CATEGID: Number(selected.CATEGID)>0? Number(selected.CATEGID):null,
    STATUS: selected.STATUS??"",
    NOTES: selected.NOTES??"",
    TRANSDATE: fmtDate(selected.TRANSDATE)
  };
  return Object.fromEntries(Object.entries(payload).filter(([field,value]) => value!==original[field]));
}
async function checkEditable(t) {
  const key=Number(t.TRANSID);
  if(!Number.isSafeInteger(key)||key<=0)
    throw Error("Invalid transaction ID; cannot verify related records.");
  const [current,splits,links,shares]=await Promise.all([api(state.base,txPath(t.id),{},state.token),fetchRecords("SPLITTRANSACTIONS_V1","",`TRANSID = ${key}`),fetchRecords("TRANSLINK_V1","",`CHECKINGACCOUNTID = ${key}`),fetchRecords("SHAREINFO_V1","",`CHECKINGACCOUNTID = ${key}`)]);
  if(splits.length||links.length||shares.length)
    throw Error("Split or asset/stock-linked transactions are read-only in this app.");
  const fields=["TRANSID","ACCOUNTID","TOACCOUNTID","PAYEEID","TRANSCODE","TRANSAMOUNT","TOTRANSAMOUNT","STATUS","NOTES","CATEGID","TRANSDATE","LASTUPDATEDTIME","DELETEDTIME"];
  if(fields.some(field => String(current[field]??"")!==String(t[field]??"")))
    throw Error("This transaction changed since loading. Refresh and review it before editing.");
}
async function reloadAfterMutation(message,statusId="createTxStatus") {
  try {
    await reloadWorkspace();
    setStatus(statusId,message,"ok");
  }
  catch(err) {
    setStatus(statusId,`${message} Refresh failed: ${err.message}. Use Refresh data before making further changes.`,"error");
  }
}
async function setDeleted(id,deleting) {
  const t=state.transactions.find(x => x.id===id);
  if(!t||!confirm(`${deleting? "Delete":"Restore"} transaction ${t.TRANSID}?`))
    return;
  try {
    await checkEditable(t);
    try {
      await api(state.base,txPath(id),{ method: "PATCH",body: JSON.stringify({ DELETEDTIME: deleting? timestamp():"",LASTUPDATEDTIME: timestamp() }) },state.token);
    }
    catch(err) {
      if(err.uncertain)
        throw Error(`The result is unknown. Refresh and check transaction ${t.TRANSID} before retrying. ${err.message}`);
      throw err;
    }
    if(state.selected?.id===id)
      resetTransactionForm();
    await reloadAfterMutation(`Transaction ${t.TRANSID} ${deleting? "deleted":"restored"}.`,"txActionStatus");
  }
  catch(err) {
    setStatus("txActionStatus",err.message,"error");
  }
}
export function initTransactions(reload) {
  reloadWorkspace=reload;
  ["txSearch","txType","txFilterAccount","txFrom","txThrough","txShowDeleted"].forEach(id => $(id).addEventListener(id==="txSearch"? "input":"change",renderTransactions));
  $("clearTxFilters").addEventListener("click",() => {
    $("txSearch").value="";
    $("txType").value="";
    $("txFilterAccount").value="";
    $("txFrom").value="";
    $("txThrough").value="";
    $("txShowDeleted").checked=false;
    renderTransactions();
    $("txSearch").focus();
  });
  ["newTxCode","newTxAmount"].forEach(id => $(id).addEventListener(id==="newTxAmount"? "input":"change",updateTransferFields));
  ["newTxAccount","newTxDestination"].forEach(id => $(id).addEventListener("change",() => {
    receivedManually=false;
    $("newTxReceived").value="";
    updateTransferFields();
  }));
  $("newTxReceived").addEventListener("input",() => { receivedManually=true; });
  $("newTxPayee").addEventListener("change",() => {
    const category=defaultCategoryForPayee($("newTxPayee").value,state.payees,state.categories);
    if(category)
      $("newTxCategory").value=category;
  });
  $("clearEdit").addEventListener("click",() => {
    if(pendingCreate&&!confirm("The previous creation may have succeeded. Check the transaction list before creating another. Cancel this pending form?"))
      return;
    resetTransactionForm();
  });
  $("refreshTransactions").addEventListener("click",async () => {
    try {
      await reloadWorkspace();
      if(pendingCreate&&state.transactions.some(t => Number(t.TRANSID)===pendingCreate.id)) {
        const id=pendingCreate.id;
        resetTransactionForm();
        setStatus("createTxStatus",`The previous creation of transaction ${id} succeeded. Review it before creating another.`,"ok");
      }
      else
        setStatus("createTxStatus",pendingCreate? `Transaction ${pendingCreate.id} was not found; the earlier request may still be processing. Retry only with the same form.`:"Data refreshed.","ok");
    }
    catch(err) {
      setStatus("createTxStatus","Refresh failed: "+err.message,"error");
    }
  });
  $("newTxForm").addEventListener("submit",async e => {
    e.preventDefault();
    const button=$("createTxButton");
    button.disabled=true;
    try {
      const payload=transactionPayload(),selected=state.selected;
      if(selected) {
        await checkEditable(selected);
        const changes=changedFields(payload,selected);
        try {
          await api(state.base,txPath(selected.id),{ method: "PATCH",body: JSON.stringify({ ...changes,LASTUPDATEDTIME: timestamp() }) },state.token);
        }
        catch(err) {
          if(err.uncertain)
            throw Error(`The save result is unknown. Refresh and check transaction ${selected.TRANSID} before retrying. ${err.message}`);
          throw err;
        }
        resetTransactionForm();
        await reloadAfterMutation(`Transaction ${selected.TRANSID} saved.`);
      }
      else {
        const fingerprint=JSON.stringify(payload);
        const retrying=Boolean(pendingCreate);
        if(pendingCreate&&pendingCreate.fingerprint!==fingerprint)
          throw Error("The earlier creation is unconfirmed. Restore the original form or cancel it after checking the transaction list.");
        if(pendingCreate) {
          const existing=await fetchRecords("CHECKINGACCOUNT_V1","",`TRANSID = ${pendingCreate.id}`);
          if(existing.length) {
            const id=pendingCreate.id;
            resetTransactionForm();
            await reloadAfterMutation(`The previous creation of transaction ${id} succeeded; review it before creating another.`);
            return;
          }
        }
        const id=pendingCreate?.id??newBusinessId();
        pendingCreate={ id,fingerprint };
        try {
          await api(state.base,txPath(),{ method: "POST",body: JSON.stringify({ ...payload,TRANSID: id,TRANSACTIONNUMBER: "",LASTUPDATEDTIME: timestamp(),DELETEDTIME: "",FOLLOWUPID: null,COLOR: null }) },state.token);
        }
        catch(err) {
          if(err.uncertain||retrying||err.message.toLowerCase().includes("transid")) {
            $("clearEdit").classList.remove("hidden");
            throw Error(`The creation result is unknown for transaction ${id}. Refresh and check before retrying; the same ID will be reused. ${err.message}`);
          }
          pendingCreate=null;
          throw err;
        }
        resetTransactionForm();
        await reloadAfterMutation(`Transaction ${id} created.`);
      }
    }
    catch(err) {
      setStatus("createTxStatus",err.message,"error");
    }
    finally {
      button.disabled=false;
    }
  });
}
export { renderTransactions,populateNewTx,resetTransactionForm,filterTransactions,filteredNetBase,transactionPayload,changedFields,defaultCategoryForPayee,splitDetailHtml,toggleSplitRow,clearSplitExpansion };
