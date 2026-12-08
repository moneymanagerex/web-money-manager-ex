import { state,$,esc,fmtDate,indexBy } from "./core.mjs";
import { transactionAmountParts,decimal,formatDecimal } from "./balances.mjs?v=20261208-asset-type";
import { renderMiniOverview } from "./summary.mjs?v=20261208-asset-type";
import { baseCurrencyId,toBase } from "./currencies.mjs?v=20261208-asset-type";

function assetAccount(asset,accounts) {
  const name=String(asset.ASSETNAME??"").trim().toLowerCase();
  if(!name)
    return null;
  return accounts.find(account=>String(account.ACCOUNTTYPE??"").trim().toLowerCase()==="asset"&&String(account.ACCOUNTNAME??"").trim().toLowerCase()===name)??null;
}
function assetCurrency(asset,accounts,currencies) {
  const account=assetAccount(asset,accounts);
  return account? currencies.get(String(account.CURRENCYID))??null:null;
}

function formatAssetValue(value,currency) {
  if(value===null||value===undefined||value==="")
    return "—";
  try {
    return formatDecimal(decimal(value),currency);
  } catch {
    return String(value);
  }
}
function valueChangeHtml(asset,currency) {
  const change=String(asset.VALUECHANGE??"").trim();
  if(!change||change.toLowerCase()==="none")
    return '<span class="muted">No change</span>';
  const mode=String(asset.VALUECHANGEMODE??"").trim().toLowerCase();
  const rate=Number(asset.VALUECHANGERATE);
  if(!Number.isFinite(rate)||rate===0)
    return `<span class="muted">${esc(change)}</span>`;
  const sym=currency?.CURRENCY_SYMBOL||"";
  const isUp=change.toLowerCase()==="appreciates";
  const arrow=isUp? "↑":"↓";
  const cls=isUp? "asset-change-up":"asset-change-down";
  const label=mode==="linear"? `${arrow} ${sym}${Math.abs(rate).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2})}/yr`:`${arrow} ${Math.abs(rate)}%/yr`;
  return `<span class="${cls}" title="${esc(change)} · ${esc(asset.VALUECHANGEMODE??"")}">${esc(label)}</span>`;
}

function assetActivity(asset,transactions,accounts,payees,categories,currencies) {
  const links=state.transactionLinks.filter(link=>String(link.LINKTYPE).toLowerCase()==="asset"&&String(link.LINKRECORDID)===String(asset.ASSETID));
  const rows=links.map(link=>transactions.get(String(link.CHECKINGACCOUNTID))).filter(Boolean)
    .sort((a,b)=>String(b.TRANSDATE??"").localeCompare(String(a.TRANSDATE??""))||Number(b.TRANSID)-Number(a.TRANSID));
  if(!rows.length)
    return '<span class="muted">No linked transactions</span>';
  const items=rows.slice(0,8).map(transaction=>{
    const account=accounts.get(String(transaction.ACCOUNTID)),currency=currencies.get(String(account?.CURRENCYID));
    const payee=transaction.TRANSCODE==="Transfer"
      ? `> ${accounts.get(String(transaction.TOACCOUNTID))?.ACCOUNTNAME??transaction.TOACCOUNTID}`
      : payees.get(String(transaction.PAYEEID))?.PAYEENAME??"";
    const category=categories.get(String(transaction.CATEGID))?.CATEGNAME;
    const amount=transactionAmountParts(transaction,String(transaction.ACCOUNTID))[0];
    const status=transaction.DELETEDTIME?"Deleted":transaction.STATUS==="V"?"Void":transaction.STATUS==="R"?"Reconciled":"";
    return `<li><time>${esc(fmtDate(transaction.TRANSDATE))}</time><span class="trade-action">${esc(transaction.TRANSCODE)}${status?` · ${esc(status)}`:""}</span><span>${esc(payee||category||account?.ACCOUNTNAME||"Transaction")}</span><span class="money-${amount.tone}">${esc(amount.text)} ${esc(currency?.CURRENCY_SYMBOL||currency?.CURRENCYNAME||"")}</span></li>`;
  });
  return `<details class="investment-details"><summary>Transactions · ${rows.length}</summary><ul class="asset-transaction-list">${items.join("")}</ul>${rows.length>8?`<small>Latest 8 of ${rows.length} linked transactions shown.</small>`:""}</details>`;
}

function populateAccountFilter() {
  const select=$("assetAccountFilter");
  if(!select)
    return;
  const selected=select.value;
  const assetAccounts=state.accounts.filter(account=>String(account.ACCOUNTTYPE??"").trim().toLowerCase()==="asset");
  select.innerHTML='<option value="">All asset accounts</option>'+assetAccounts.map(account=>`<option value="${esc(account.ACCOUNTID)}">${esc(account.ACCOUNTNAME)}</option>`).join("");
  if([...select.options].some(option=>option.value===selected))
    select.value=selected;
  else
    select.value="";
}
function renderAssets() {
  const currencies=indexBy(state.currencies,"CURRENCYID");
  const transactions=indexBy(state.transactions,"TRANSID"),accounts=indexBy(state.accounts,"ACCOUNTID"),payees=indexBy(state.payees,"PAYEEID"),categories=indexBy(state.categories,"CATEGID");
  const accountList=[...state.accounts];
  populateAccountFilter();
  const query=$("assetsSearch")?.value?.trim().toLowerCase()??"",accountId=$("assetAccountFilter")?.value??"";
  const all=[...state.assets].sort((a,b)=>String(a.ASSETNAME??"").localeCompare(String(b.ASSETNAME??"")));
  const rows=all.filter(asset=>{
    const account=assetAccount(asset,accountList);
    if(accountId&&String(account?.ACCOUNTID)!==accountId)
      return false;
    if(!query)
      return true;
    return [asset.ASSETNAME,asset.ASSETTYPE,asset.ASSETSTATUS,asset.NOTES,account?.ACCOUNTNAME].some(value=>String(value??"").toLowerCase().includes(query));
  });
  const open=rows.filter(asset=>asset.ASSETSTATUS==="Open");
  const orphanCount=rows.filter(asset=>!assetAccount(asset,accountList)).length;
  const activityCount=rows.reduce((total,asset)=>total+state.transactionLinks.filter(link=>String(link.LINKTYPE).toLowerCase()==="asset"&&String(link.LINKRECORDID)===String(asset.ASSETID)).length,0);
  const baseTotal=rows.reduce((sum,asset)=>{
    const currency=assetCurrency(asset,accountList,currencies);
    const converted=toBase(Number(asset.VALUE),currency);
    return sum+(Number.isFinite(converted)? converted:0);
  },0);
  const baseCur=currencies.get(String(baseCurrencyId(state.baseCurrencyInfo)));
  renderMiniOverview("assetsMiniOverview",[
    {label:"Assets",value:rows.length},
    {label:"Open",value:open.length},
    {label:"Closed",value:rows.length-open.length},
    {label:"Orphan",value:orphanCount},
    {label:"Linked transactions",value:activityCount},
    {label:"Total (base)",value:Number.isFinite(baseTotal)? `${baseCur?.CURRENCY_SYMBOL||""} ${baseTotal.toLocaleString(undefined,{ minimumFractionDigits:2, maximumFractionDigits:2 })}`:"—"}
  ],"Summaries follow the current search.");
  const emptyMessage=state.assets.length? "No assets match these filters.":"No assets in this PocketBase dataset.";
  $("assetsBody").innerHTML=rows.length? rows.map(asset=>{
    const account=assetAccount(asset,accountList);
    const currency=account? currencies.get(String(account.CURRENCYID))??null:null;
    const orphan=!account;
    const origin=orphan? '<span class="position-origin orphan-badge">Orphan</span>':"";
    const accountRef=account? `<div class="asset-account-ref"><span class="muted">${esc(account.ACCOUNTNAME)}</span><button type="button" class="investment-account-link" data-account-id="${esc(account.ACCOUNTID)}">Cash activity</button></div>`:"";
    return `<tr><td><strong>${esc(asset.ASSETNAME)}</strong>${origin}${accountRef}</td><td>${esc(asset.ASSETTYPE)}</td><td>${esc(asset.ASSETSTATUS)}</td><td>${esc(fmtDate(asset.STARTDATE))}</td><td>${esc(currency?.CURRENCY_SYMBOL||currency?.CURRENCYNAME||"—")}</td><td class="num amount-cell">${esc(formatAssetValue(asset.VALUE,currency))}</td><td>${valueChangeHtml(asset,currency)}</td><td>${esc(asset.NOTES)}</td><td>${assetActivity(asset,transactions,accounts,payees,categories,currencies)}</td></tr>`;
  }).join(""):`<tr><td colspan="9" class="muted">${esc(emptyMessage)}</td></tr>`;
  const status=$("assetsStatus");
  if(status)
    status.textContent=`${rows.length} shown / ${state.assets.length} loaded`;
}
function initAssets() {
  $("assetsSearch").addEventListener("input",renderAssets);
  $("assetAccountFilter").addEventListener("change",renderAssets);
}
export { renderAssets,initAssets,assetAccount,assetCurrency };
