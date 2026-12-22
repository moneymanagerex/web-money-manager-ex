import { state,$,setStatus,esc,indexBy,fmtDate,setView,FEATURE_FLAGS } from "./core.mjs";
import { fetchRecords } from "./api.mjs?v=20261230-reports-v1";
import { initAccounts,renderAccounts,populateAccountCurrencies } from "./accounts.mjs?v=20261230-reports-v1";
import { initTransactions,renderTransactions,populateNewTx } from "./transactions.mjs?v=20261230-reports-v1";
import { initPayees,renderReferenceData } from "./payees.mjs?v=20261230-reports-v1";
import { initCurrencies,renderCurrencies,baseCurrencyText } from "./currencies.mjs?v=20261230-reports-v1";
import { accountBalance,decimalToNumber,formatDecimal,localToday,transactionAmountParts } from "./balances.mjs?v=20261230-reports-v1";
import { initInvestments,renderInvestments,loadStockHistory,stockPositions } from "./investments.mjs?v=20261230-reports-v1";
import { renderAssets,initAssets } from "./assets.mjs?v=20261230-reports-v1";
import { baseCurrencyId,toBase } from "./currencies.mjs?v=20261230-reports-v1";
import { initSchedules,loadSchedules,scheduleOverview } from "./schedules.mjs?v=20261230-reports-v1";
import { initReports,onReportsViewActive } from "./reports.mjs?v=20261230-reports-v1";
import { categoryName } from "./categories.mjs?v=20261230-reports-v1";
import { resolveTransactionDisplay,buildTransactionDisplayIndexes } from "./transaction-display.mjs?v=20261230-reports-v1";
import { initBudget,refreshBudgetCategories } from "./budget.mjs?v=20261230-reports-v1";
async function loadWorkspace() {
  setStatus("recentStatus","Loading MMEX data…");
  let data;
  try {
    data=await Promise.all([fetchRecords("ACCOUNTLIST_V1","ACCOUNTID"),fetchRecords("CHECKINGACCOUNT_V1","-TRANSDATE"),fetchRecords("CATEGORY_V1","CATEGNAME"),fetchRecords("PAYEE_V1","PAYEENAME"),fetchRecords("CURRENCYFORMATS_V1","CURRENCYNAME"),fetchRecords("ASSETS_V1","ASSETNAME"),fetchRecords("STOCK_V1","STOCKNAME"),fetchRecords("SPLITTRANSACTIONS_V1"),fetchRecords("TRANSLINK_V1"),fetchRecords("SHAREINFO_V1"),fetchRecords("BILLSDEPOSITS_V1","NEXTOCCURRENCEDATE"),fetchRecords("BUDGETSPLITTRANSACTIONS_V1"),fetchRecords("INFOTABLE_V1","",`INFONAME = "BASECURRENCYID"`)]);
  }
  catch(err) {
    setStatus("recentStatus","Refresh failed; displayed data may be out of date. "+err.message,"error");
    throw err;
  }
  const [accounts,transactions,categories,payees,currencies,assets,stocks,splits,links,shares,billsDeposits,budgetSplits,baseCurrency]=data;
  state.accounts=accounts;
  state.transactions=transactions;
  state.categories=categories;
  refreshBudgetCategories();
  state.payees=payees;
  state.currencies=currencies;
  state.assets=assets;
  state.stocks=stocks;
  state.transactionLinks=links;
  state.shareInfo=shares;
  state.schedules=billsDeposits;
  state.baseCurrencyInfo=baseCurrency;
  const splitsByTransaction=new Map();
  for(const split of splits) {
    const key=String(split.TRANSID);
    if(!splitsByTransaction.has(key))
      splitsByTransaction.set(key,[]);
    splitsByTransaction.get(key).push(split);
  }
  for(const list of splitsByTransaction.values())
    list.sort((a,b) => Number(a.SPLITTRANSID??0)-Number(b.SPLITTRANSID??0));
  state.splitTransactions=splitsByTransaction;
  const budgetSplitsBySchedule=new Map();
  for(const split of budgetSplits) {
    const key=String(split.TRANSID);
    if(!budgetSplitsBySchedule.has(key))
      budgetSplitsBySchedule.set(key,[]);
    budgetSplitsBySchedule.get(key).push(split);
  }
  for(const list of budgetSplitsBySchedule.values())
    list.sort((a,b) => Number(a.SPLITTRANSID??0)-Number(b.SPLITTRANSID??0));
  state.budgetSplitTransactions=budgetSplitsBySchedule;
  const protectedReasons=new Map();
  for(const x of links) { const k=String(x.CHECKINGACCOUNTID); protectedReasons.set(k,[...(protectedReasons.get(k)??[]),"linked asset/stock"]); }
  for(const x of shares) { const k=String(x.CHECKINGACCOUNTID); protectedReasons.set(k,[...(protectedReasons.get(k)??[]),"linked stock"]); }
  state.protectedTransactions=new Map([...protectedReasons].map(([k,reasons]) => [k,reasons.join(" + ")]));
  const active=transactions.filter(t => !t.DELETEDTIME);
  renderAccounts();
  renderReferenceData();
  renderCurrencies();
  renderInvestments();
  renderAssets();
  const baseCurrencyValue = $("statBaseCurrency");
  if (baseCurrencyValue) baseCurrencyValue.textContent = baseCurrencyText();
  const accountCurrencies=indexBy(currencies,"CURRENCYID");
  const baseCur=accountCurrencies.get(String(baseCurrencyId(state.baseCurrencyInfo)));
  const aidx=indexBy(accounts,"ACCOUNTID"),pidx=indexBy(payees,"PAYEEID"),cidx=indexBy(categories,"CATEGID");
  const today=localToday();
  const formatBase=value => baseCur
    ? `${baseCur.CURRENCY_SYMBOL||baseCur.CURRENCYNAME} ${value.toLocaleString(undefined,{ minimumFractionDigits:2, maximumFractionDigits:2 })}`
    : value.toLocaleString(undefined,{ minimumFractionDigits:2, maximumFractionDigits:2 });

  const openAccounts=accounts.filter(account => account.STATUS!=="Closed");
  $("overviewOpenAccounts").textContent=openAccounts.length;
  $("overviewClosedAccounts").textContent=accounts.length-openAccounts.length;
  const positions=stockPositions();
  $("overviewSecurities").textContent=positions.length;
  $("overviewSecurities").title=`${positions.filter(position => position.quantity>0).length} open position(s)`;
  $("overviewAssets").textContent=assets.length;

  let cashTotal=0,cashExcluded=0;
  for(const account of openAccounts) {
    const currency=accountCurrencies.get(String(account.CURRENCYID));
    let raw;
    try {
      raw=decimalToNumber(accountBalance(account,transactions));
    }
    catch {
      cashExcluded++;
      continue;
    }
    const converted=baseCur? toBase(raw,currency):NaN;
    if(Number.isFinite(converted))
      cashTotal+=converted;
    else
      cashExcluded++;
  }
  $("overviewCashTotal").textContent=baseCur&&cashExcluded<openAccounts.length? formatBase(cashTotal):"—";
  $("overviewCashNote").textContent=!baseCur
    ? "No base currency is set, so account balances cannot be combined. Set one in Currencies."
    : cashExcluded
      ? `${cashExcluded} open account(s) could not be converted and are excluded. Investment holdings and asset values are not included.`
      : "Open accounts, cash balances through today. Investment holdings and asset values are excluded.";

  let moneyIn=0,moneyOut=0,flowExcluded=0;
  for(const t of active) {
    if(t.STATUS==="V"||(t.TRANSCODE!=="Deposit"&&t.TRANSCODE!=="Withdrawal"))
      continue;
    const date=fmtDate(t.TRANSDATE);
    if(date&&date>today)
      continue;
    const account=aidx.get(String(t.ACCOUNTID));
    const currency=account? accountCurrencies.get(String(account.CURRENCYID)):null;
    const converted=baseCur? toBase(Number(t.TRANSAMOUNT??0),currency):NaN;
    if(!Number.isFinite(converted)) {
      flowExcluded++;
      continue;
    }
    if(t.TRANSCODE==="Deposit")
      moneyIn+=converted;
    else
      moneyOut+=converted;
  }
  $("overviewMoneyIn").textContent=baseCur? formatBase(moneyIn):"—";
  $("overviewMoneyOut").textContent=baseCur? formatBase(moneyOut):"—";
  $("overviewNetFlow").textContent=baseCur? formatBase(moneyIn-moneyOut):"—";
  $("overviewFlowNote").textContent=!baseCur
    ? "Set a base currency to compare activity across accounts."
    : flowExcluded
      ? `${flowExcluded} transaction(s) could not be converted and are excluded. Non-void deposits and withdrawals through today.`
      : "Non-void deposits and withdrawals through today, converted to the base currency. Transfers, void and future-dated transactions are excluded.";

  const scheduleSummary=scheduleOverview(5);
  $("overviewScheduleNote").textContent=!scheduleSummary.total
    ? "No active schedules."
    : [scheduleSummary.overdue? `${scheduleSummary.overdue} overdue`:"",scheduleSummary.dueToday? `${scheduleSummary.dueToday} due today`:"",`${scheduleSummary.items.length} of ${scheduleSummary.total} shown`].filter(Boolean).join(" · ");
  $("overviewScheduleList").innerHTML=scheduleSummary.items.length? scheduleSummary.items.map(schedule => {
    const account=aidx.get(String(schedule.ACCOUNTID));
    const destination=schedule.TRANSCODE==="Transfer"? aidx.get(String(schedule.TOACCOUNTID)):null;
    const payee=pidx.get(String(schedule.PAYEEID));
    const date=fmtDate(schedule.NEXTOCCURRENCEDATE);
    const overdue=date<today;
    const label=destination
      ? `${account?.ACCOUNTNAME??schedule.ACCOUNTID} → ${destination.ACCOUNTNAME??schedule.TOACCOUNTID}`
      : payee?.PAYEENAME??(Number(schedule.PAYEEID)<=0? schedule.TRANSCODE: schedule.PAYEEID);
    const accountText=destination||!account? "":` · ${account.ACCOUNTNAME}`;
    const currency=account? accountCurrencies.get(String(account.CURRENCYID)):null;
    const sym=currency? `${currency.CURRENCY_SYMBOL||currency.CURRENCYNAME} `:"";
    const amount=Math.abs(Number(schedule.TRANSAMOUNT??0)).toLocaleString(undefined,{ minimumFractionDigits:2, maximumFractionDigits:2 });
    return `<li${overdue? ' class="dash-overdue"':''}><time datetime="${esc(date)}">${esc(date)}</time><span class="dash-item-text">${esc(label)}${accountText? `<span class="dash-item-sub">${esc(accountText)}</span>`:""}</span><span class="num">${esc(sym+amount)}</span></li>`;
  }).join(""): '<li class="dash-empty muted">No upcoming or overdue schedules.</li>';

  const overviewAccounts=openAccounts.slice(0,6);
  $("overviewAccountNote").textContent=openAccounts.length>overviewAccounts.length
    ? `Showing ${overviewAccounts.length} of ${openAccounts.length} open accounts, each in its own currency. Investment holdings and asset values are not included.`
    : "Cash balances through today, shown in each account’s currency. Investment holdings and asset values are not included.";
  $("overviewAccountGrid").innerHTML=overviewAccounts.length? overviewAccounts.map(account => {
    const currency=accountCurrencies.get(String(account.CURRENCYID));
    let balance;
    try {
      balance=formatDecimal(accountBalance(account,transactions),currency);
    }
    catch {
      balance="Unavailable";
    }
    const sym=currency? `${currency.CURRENCY_SYMBOL||currency.CURRENCYNAME} `:"";
    return `<article class="account-tile"><div class="account-tile-head"><span class="account-type">${esc(account.ACCOUNTTYPE||"Account")}</span><span class="account-currency">${esc(currency?.CURRENCY_SYMBOL||currency?.CURRENCYNAME||"")}</span></div><h4>${esc(account.ACCOUNTNAME)}</h4><div class="account-balance">${sym}${esc(balance)}</div><div class="account-subtitle">Current balance</div><button type="button" class="account-activity" data-account-id="${esc(account.ACCOUNTID)}">View activity</button></article>`;
  }).join(""): `<p class="muted hint empty-state">No open accounts yet. Create an account to start tracking your balances.</p>`;
  populateNewTx();
  renderTransactions();
  populateAccountCurrencies();
  // Build transaction display indexes for resolving business activity types
  const displayIndexes=buildTransactionDisplayIndexes(
    state.transactionLinks||[],
    state.shareInfo||[],
    state.stocks||[],
    state.assets||[]
  );
  const recent=[...active].sort((a,b) => String(b.TRANSDATE||"").localeCompare(String(a.TRANSDATE||""))).slice(0,10);
  $("recentBody").innerHTML=recent.length? recent.map(t => {
    const txAccount=aidx.get(String(t.ACCOUNTID));
    const txCurrency=txAccount? accountCurrencies.get(String(txAccount.CURRENCYID)):null;
    const amounts=transactionAmountParts(t).map(part => `<span class="money-${part.tone}">${txCurrency? `${txCurrency.CURRENCY_SYMBOL||txCurrency.CURRENCYNAME} `:""}${esc(part.text)}</span>`).join(" ");
    const transfer=t.TRANSCODE==="Transfer",account=esc(aidx.get(String(t.ACCOUNTID))?.ACCOUNTNAME??t.ACCOUNTID);
    // Resolve display type from linked business activities
    const displayInfo=resolveTransactionDisplay(t,displayIndexes);
    const typeClass=displayInfo.cssClass;
    const displayType=displayInfo.displayType;
    const displayContext=displayInfo.context? ` <small class="muted">${esc(displayInfo.context)}</small>`:"";
    const payee=transfer? `> ${aidx.get(String(t.TOACCOUNTID))?.ACCOUNTNAME??t.TOACCOUNTID}`:pidx.get(String(t.PAYEEID))?.PAYEENAME??(Number(t.PAYEEID)<=0? "":t.PAYEEID);
    const catDisplay=categoryName(t.CATEGID,state.categories,"");
    const catText=catDisplay||(Number(t.CATEGID)<=0? "":String(t.CATEGID));
    return `<tr><td>${esc(fmtDate(t.TRANSDATE))}</td><td>${esc(payee)}</td><td>${esc(catText)}</td><td>${account}</td><td><span class="type-badge ${typeClass}">${esc(displayType)}</span>${displayContext}</td><td class="num amount-cell">${amounts}</td></tr>`;
  }).join(""): `<tr><td colspan="6"><div class="empty-state muted">No transactions yet. Add a withdrawal, deposit or transfer from Transactions.</div></td></tr>`;
  $("recentStatus").textContent=`Latest ${recent.length} of ${active.length} active transactions`;
  await loadSchedules();
}
function initSidebar() {
  const nav=$("workspaceNav"),toggle=$("sidebarToggle");
  if(!nav||!toggle)
    return;
  const apply=collapsed => {
    nav.classList.toggle("collapsed",collapsed);
    toggle.setAttribute("aria-expanded",String(!collapsed));
    const label=collapsed? "Expand navigation":"Collapse navigation";
    toggle.setAttribute("aria-label",label);
    toggle.title=label;
    toggle.firstElementChild.textContent=collapsed? "»":"«";
    try {
      localStorage.setItem("mmex_nav_collapsed",collapsed? "1":"0");
    }
    catch {
      // Navigation state is a convenience; storage may be unavailable.
    }
  };
  let collapsed=false;
  try {
    collapsed=localStorage.getItem("mmex_nav_collapsed")==="1";
  }
  catch {
    collapsed=false;
  }
  apply(collapsed);
  toggle.addEventListener("click",() => apply(!nav.classList.contains("collapsed")));
}

export function initWorkspace() {
  initAccounts(loadWorkspace);
  initTransactions(loadWorkspace);
  initPayees(loadWorkspace);
  initCurrencies(loadWorkspace);
  initSchedules(loadWorkspace);
  loadSchedules();
  initInvestments();
  initAssets();
  initBudget();
  if(FEATURE_FLAGS.reports) {
    initReports();
    // Register callback for when reports view becomes active
    window.__onReportsViewActive = onReportsViewActive;
  }
  else {
    // Feature flag off: hide the Reports nav item; setView() also refuses the view.
    const reportsNav=document.querySelector('[data-view="reports"]');
    if(reportsNav) reportsNav.classList.add("hidden");
  }
  document.querySelectorAll("[data-view]").forEach(b => b.addEventListener("click",() => setView(b.dataset.view)));
  initSidebar();
  document.querySelectorAll("[data-go]").forEach(b => b.addEventListener("click",() => setView(b.dataset.go)));
  $("overviewAccountGrid").addEventListener("click",event => {
    const button=event.target.closest(".account-activity");
    if(!button)
      return;
    $("txSearch").value="";
    $("txType").value="";
    $("txFrom").value="";
    $("txThrough").value="";
    $("txShowDeleted").checked=false;
    $("txFilterAccount").value=button.dataset.accountId;
    renderTransactions();
    setView("transactions");
  });
  $("investmentsBody").addEventListener("click",event => {
    const button=event.target.closest(".investment-account-link");
    if(!button)
      return;
    $("txSearch").value="";
    $("txType").value="";
    $("txFrom").value="";
    $("txThrough").value="";
    $("txShowDeleted").checked=false;
    $("txFilterAccount").value=button.dataset.accountId;
    renderTransactions();
    setView("transactions");
  });
  $("assetsBody").addEventListener("click",event => {
    const button=event.target.closest(".investment-account-link");
    if(!button)
      return;
    $("txSearch").value="";
    $("txType").value="";
    $("txFrom").value="";
    $("txThrough").value="";
    $("txShowDeleted").checked=false;
    $("txFilterAccount").value=button.dataset.accountId;
    renderTransactions();
    setView("transactions");
  });
  $("investmentSearch").addEventListener("input",renderInvestments);
  $("investmentAccountFilter").addEventListener("change",renderInvestments);
  $("refreshInvestments").addEventListener("click",async event => {
    const button=event.currentTarget;
    button.disabled=true;
    setStatus("investmentsStatus","Refreshing investment data…");
    try {
      await loadWorkspace();
      await loadStockHistory(true);
      setStatus("investmentsStatus","Investment data refreshed.","ok");
    }
    catch(error) {
      setStatus("investmentsStatus","Refresh failed; displayed data may be out of date. "+error.message,"error");
    }
    finally {
      button.disabled=false;
    }
  });
  document.querySelectorAll("[data-refresh]").forEach(button => button.addEventListener("click", async () => {
    const status = button.closest(".view")?.querySelector(".list-head .hint") ?? $("recentStatus");
    const show = (message, kind = "muted") => {
      if (!status) return;
      status.textContent = message;
      status.className = "hint status " + kind;
    };
    button.disabled = true;
    show("Refreshing MMEX data…");
    try {
      await loadWorkspace();
      show("Data refreshed.", "ok");
    } catch (error) {
      show("Refresh failed; displayed data may be out of date. " + error.message, "error");
    } finally {
      button.disabled = false;
    }
  }));
}
export { loadWorkspace };
