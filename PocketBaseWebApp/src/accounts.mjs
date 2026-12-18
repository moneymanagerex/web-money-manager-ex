import { state,$,esc,setStatus,fmtDate,newBusinessId,indexBy } from "./core.mjs";
import { api } from "./api.mjs?v=20261218-initial-date-v1";
import { accountBalance,decimalToNumber,formatDecimal,localToday,parseStoredNumber } from "./balances.mjs?v=20261218-initial-date-v1";
import { renderMiniOverview } from "./summary.mjs?v=20261218-initial-date-v1";
import { baseCurrencyId,toBase } from "./currencies.mjs?v=20261218-initial-date-v1";

let reloadWorkspace;
function renderAccounts() {
  const cur=indexBy(state.currencies,"CURRENCYID");
  const query=$("accountSearch")?.value.trim().toLowerCase()??"";
  const rows=state.accounts.filter(a => {
    const c=cur.get(String(a.CURRENCYID));
    const currency=c? (c.CURRENCY_SYMBOL||c.CURRENCYNAME):a.CURRENCYID;
    return !query||[a.ACCOUNTID,a.ACCOUNTNAME,a.ACCOUNTTYPE,a.STATUS,a.ACCOUNTNUM,currency].some(v => String(v??"").toLowerCase().includes(query));
  });
  const open=state.accounts.filter(account => account.STATUS!=="Closed").length;
  const usedCurrencies=new Set(state.accounts.filter(account => account.STATUS!=="Closed").map(account => String(account.CURRENCYID)).filter(Boolean));
  const baseCur=cur.get(String(baseCurrencyId(state.baseCurrencyInfo)));
  let baseTotal=0;
  for(const a of rows) {
    const c=cur.get(String(a.CURRENCYID));
    let bal;
    try { bal=accountBalance(a,state.transactions); }
    catch { continue; }
    const raw=decimalToNumber(bal);
    const converted=toBase(raw,c);
    if(Number.isFinite(converted)) baseTotal+=converted;
  }
  renderMiniOverview("accountsMiniOverview",[
    { label:"Open",value:open },
    { label:"Closed",value:state.accounts.length-open },
    { label:"Currencies in use",value:usedCurrencies.size },
    { label:"Total (base)",value:Number.isFinite(baseTotal)? `${baseCur?.CURRENCY_SYMBOL||""} ${baseTotal.toLocaleString(undefined,{ minimumFractionDigits:2, maximumFractionDigits:2 })}`:"—"}
  ]);
  $("accountsBody").innerHTML=rows.length? rows.map(a => {
    const c=cur.get(String(a.CURRENCYID));
    const currency=c? (c.CURRENCY_SYMBOL||c.CURRENCYNAME):a.CURRENCYID;
    let balance;
    try {
      balance=formatDecimal(accountBalance(a,state.transactions),c);
    }
    catch(err) {
      balance="Unavailable: "+err.message;
    }
    return `<tr><td>${esc(a.ACCOUNTID)}</td><td>${esc(a.ACCOUNTNAME)}</td><td>${esc(a.ACCOUNTTYPE)}</td><td>${esc(a.STATUS)}</td><td>${esc(a.ACCOUNTNUM)}</td><td>${esc(currency)}</td><td class="num">${esc(baseCur? `${baseCur.CURRENCY_SYMBOL} ${balance}`:balance)}</td><td><button type="button" class="editAccount" data-id="${esc(a.id)}">Edit</button> <button type="button" class="deleteAccount" data-id="${esc(a.id)}">Delete</button></td></tr>`;
  }).join("") : `<tr><td colspan="8" class="muted">No accounts match the search.</td></tr>`;
  $("accountsStatus").textContent=`${rows.length} shown / ${state.accounts.length} loaded (all pages)`;
  document.querySelectorAll(".editAccount").forEach(b => b.addEventListener("click",() => editAccount(b.dataset.id)));
  document.querySelectorAll(".deleteAccount").forEach(b => b.addEventListener("click",() => deleteAccount(b.dataset.id)));
}
function populateAccountCurrencies() {
  const sel=$("accountCurrency");
  const selected=sel.value;
  sel.innerHTML=state.currencies.map(c => `<option value="${esc(c.CURRENCYID)}">${esc(c.CURRENCYNAME)}${c.CURRENCY_SYMBOL? ` (${esc(c.CURRENCY_SYMBOL)})`:""}</option>`).join("");
  if(selected&&state.currencies.some(c => String(c.CURRENCYID)===selected))
    sel.value=selected;
  else if(state.currencies.some(c => Number(c.CURRENCYID)===Number(state.accounts[0]?.CURRENCYID)))
    sel.value=String(state.accounts[0].CURRENCYID);
}
const DEPRECATED_ACCOUNT_TYPES=new Set(["shares"]);

function resetAccountForm() {
  $("accountForm").reset();
  $("accountRecordId").value="";
  delete $("accountRecordId").dataset.originalType;
  $("accountFormTitle").textContent="New account";
  $("saveAccountButton").textContent="Create account";
  $("cancelAccountEdit").classList.add("hidden");
  $("accountType").disabled=false;
  if(state.currencies.length)
    populateAccountCurrencies();
  $("accountInitialBalance").value="0";
  // MMEX desktop defaults the opening date to today (wxDefaultDateTime).
  $("accountInitialDate").value=localToday();
  setStatus("accountFormStatus","");
}
// Mirrors the MMEX desktop checks in AccountDialog::OnOk: no records may exist
// for the account before its opening date.
function openingDateIssues(account,initialDate) {
  const key=String(account.ACCOUNTID);
  const before=v=>{ const d=fmtDate(v); return !!d&&d<initialDate; };
  if(state.transactions.some(t => (String(t.ACCOUNTID)===key||String(t.TOACCOUNTID)===key)&&before(t.TRANSDATE)))
    return "Transactions for this account already exist before the opening date.";
  if(state.stocks.some(s => String(s.HELDAT)===key&&before(s.PURCHASEDATE)))
    return "Stock purchases for this account already exist before the opening date.";
  if(state.schedules.some(s => (String(s.ACCOUNTID)===key||String(s.TOACCOUNTID)===key)&&before(s.TRANSDATE)))
    return "Scheduled transactions for this account are scheduled before the opening date.";
  return null;
}
function editAccount(id) {
  const a=state.accounts.find(x => x.id===id);
  if(!a)
    return;
  $("accountFormPanel").open=true;
  $("accountFormPanel").scrollIntoView({ behavior:"smooth",block:"start" });
  $("accountRecordId").value=a.id;
  $("accountRecordId").dataset.originalType=String(a.ACCOUNTTYPE??"");
  $("accountName").value=a.ACCOUNTNAME??"";
  const typeVal=String(a.ACCOUNTTYPE??"").trim();
  const deprecated=DEPRECATED_ACCOUNT_TYPES.has(typeVal.toLowerCase());
  const typeMatch=[...$("accountType").options].find(o => o.value.toLowerCase()===typeVal.toLowerCase());
  $("accountType").value=typeMatch? typeMatch.value:(a.ACCOUNTTYPE??"Checking");
  $("accountType").disabled=deprecated;
  $("accountStatus").value=a.STATUS??"Open";
  $("accountNumber").value=a.ACCOUNTNUM??"";
  $("accountCurrency").value=String(a.CURRENCYID??"");
  $("accountInitialBalance").value=a.INITIALBAL??0;
  $("accountInitialDate").value=fmtDate(a.INITIALDATE);
  $("accountNotes").value=a.NOTES??"";
  $("accountFormTitle").textContent=`Edit account · ${a.ACCOUNTNAME}`;
  $("saveAccountButton").textContent="Save account";
  $("cancelAccountEdit").classList.remove("hidden");
  setStatus("accountFormStatus",deprecated? `Editing MMEX account ${a.ACCOUNTID}. Account type "${a.ACCOUNTTYPE}" is deprecated and cannot be changed here — manage it in MMEX desktop.`:`Editing MMEX account ${a.ACCOUNTID}. The existing primary key will not change.`);
}
async function deleteAccount(id) {
  const a=state.accounts.find(x => x.id===id);
  if(!a)
    return;
  if(!confirm(`Delete account “${a.ACCOUNTNAME}”? This cannot be undone.`))
    return;
  try {
    const key=Number(a.ACCOUNTID);
    const filter=encodeURIComponent(`ACCOUNTID = ${key} || TOACCOUNTID = ${key}`);
    const [tx,scheduled,stocks]=await Promise.all([api(state.base,`/api/collections/CHECKINGACCOUNT_V1/records?filter=${filter}&perPage=1`,{},state.token),api(state.base,`/api/collections/BILLSDEPOSITS_V1/records?filter=${filter}&perPage=1`,{},state.token),api(state.base,`/api/collections/STOCK_V1/records?filter=${encodeURIComponent(`HELDAT = ${key}`)}&perPage=1`,{},state.token)]);
    const refs=tx.totalItems+scheduled.totalItems+stocks.totalItems;
    if(refs)
      throw Error(`Cannot delete: ${refs} transaction, scheduled transaction or stock record(s) reference this account. Reassign or remove those records first.`);
    await api(state.base,"/api/collections/ACCOUNTLIST_V1/records/"+encodeURIComponent(id),{ method: "DELETE" },state.token);
    await reloadWorkspace();
    resetAccountForm();
    setStatus("accountFormStatus",`Deleted account ${a.ACCOUNTNAME}.`,"ok");
  }
  catch(err) {
    setStatus("accountFormStatus",err.message,"error");
  }
}
export function initAccounts(reload) {
  reloadWorkspace=reload;
  $("accountInitialDate").max=localToday();
  $("accountInitialDate").value=localToday();
  $("accountSearch").addEventListener("input",renderAccounts);
  $("accountForm").addEventListener("submit",async (e) => {
    e.preventDefault();
    const b=$("saveAccountButton");
    b.disabled=true;
    try {
      const recordId=$("accountRecordId").value;
      const accountType=$("accountType").disabled? $("accountRecordId").dataset.originalType||$("accountType").value : $("accountType").value;
      const initialDate=fmtDate($("accountInitialDate").value);
      const payload={ ACCOUNTNAME: $("accountName").value.trim(),ACCOUNTTYPE: accountType,STATUS: $("accountStatus").value,ACCOUNTNUM: $("accountNumber").value.trim(),CURRENCYID: Number($("accountCurrency").value),INITIALBAL: parseStoredNumber($("accountInitialBalance").value||"0"),INITIALDATE: initialDate,NOTES: $("accountNotes").value };
      if(!payload.ACCOUNTNAME)
        throw Error("Account name is required.");
      if(!payload.CURRENCYID)
        throw Error("Choose a currency.");
      if(initialDate&&initialDate>localToday())
        throw Error("Opening date shall not be in the future.");
      if(recordId) {
        const existing=state.accounts.find(a => a.id===recordId);
        const issue=existing&&initialDate? openingDateIssues(existing,initialDate):null;
        if(issue)
          throw Error(issue);
        await api(state.base,"/api/collections/ACCOUNTLIST_V1/records/"+encodeURIComponent(recordId),{ method: "PATCH",body: JSON.stringify(payload) },state.token);
      }
      else {
        payload.ACCOUNTID=newBusinessId();
        payload.HELDAT="";
        payload.WEBSITE="";
        payload.CONTACTINFO="";
        payload.ACCESSINFO="";
        payload.FAVORITEACCT="FALSE";
        payload.STATEMENTLOCKED=0;
        payload.STATEMENTDATE="";
        payload.MINIMUMBALANCE=0;
        payload.CREDITLIMIT=0;
        payload.INTERESTRATE=0;
        payload.PAYMENTDUEDATE="";
        payload.MINIMUMPAYMENT=0;
        await api(state.base,"/api/collections/ACCOUNTLIST_V1/records",{ method: "POST",body: JSON.stringify(payload) },state.token);
      }
      await reloadWorkspace();
      resetAccountForm();
      $("accountFormPanel").open=false;
      setStatus("accountFormStatus",recordId? "Account updated.":"Account created.","ok");
    }
    catch(err) {
      setStatus("accountFormStatus",err.message,"error");
    }
    finally {
      b.disabled=false;
    }
  });
  $("cancelAccountEdit").addEventListener("click",resetAccountForm);
}
export { renderAccounts,populateAccountCurrencies };
