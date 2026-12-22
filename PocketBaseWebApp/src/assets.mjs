import { state,$,esc,fmtDate,indexBy } from "./core.mjs";
import { transactionAmountParts,decimal,formatDecimal,sumDecimals,decimalToNumber } from "./balances.mjs?v=20261230-reports-v1";
import { renderMiniOverview } from "./summary.mjs?v=20261230-reports-v1";
import { baseCurrencyId,toBase } from "./currencies.mjs?v=20261230-reports-v1";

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
  const num=Number(value);
  if(!Number.isFinite(num))
    return String(value);
  // Determine decimal places from currency SCALE (100→2, 1000→3, etc.) or default to 2
  const scale=Number(currency?.SCALE);
  const places=Number.isSafeInteger(scale)&&scale>0&&/^10*$/.test(String(scale))? String(scale).length-1:2;
  const factor=Math.pow(10,places);
  const rounded=Math.round(num*factor)/factor;
  try {
    return formatDecimal(decimal(rounded),currency);
  } catch {
    return String(value);
  }
}

// Build assetId → sorted linked transactions index (call once per render)
function buildAssetLinkIndex(transactions,today) {
  const index=new Map();
  for(const link of state.transactionLinks) {
    if(String(link.LINKTYPE).toLowerCase()!=="asset")
      continue;
    const key=String(link.LINKRECORDID);
    if(!index.has(key))
      index.set(key,[]);
    const trx=transactions.get(String(link.CHECKINGACCOUNTID));
    if(trx&&!trx.DELETEDTIME&&trx.STATUS!=="V"&&String(trx.TRANSDATE??"")<=today)
      index.get(key).push(trx);
  }
  // Sort each asset's transactions by date
  for(const list of index.values())
    list.sort((a,b)=>String(a.TRANSDATE??"").localeCompare(String(b.TRANSDATE??""))||Number(a.TRANSID)-Number(b.TRANSID));
  return index;
}

// Compute current market value following MMEX AssetModel::get_data_value_date()
function computeCurrentValue(asset,linkIndex) {
  const startStr=String(asset.STARTDATE??"");
  if(!/^\d{4}-\d{2}-\d{2}$/.test(startStr))
    return null;
  const storedValue=Number(asset.VALUE);
  if(!Number.isFinite(storedValue))
    return null;
  const change=String(asset.VALUECHANGE??"").trim().toLowerCase();
  const mode=String(asset.VALUECHANGEMODE??"").trim().toLowerCase();
  const rate=Number(asset.VALUECHANGERATE)||0;
  const dailyRate=rate/36500;
  const sign=change==="appreciates"? 1:change==="depreciates"? -1:0;
  const today=new Date().toISOString().slice(0,10);
  const daysBetween=(from,to)=>Math.round((new Date(to).getTime()-new Date(from).getTime())/86400000);
  const applyChange=(value,fromDate,toDate)=>{
    if(sign===0||!Number.isFinite(value)||value===0)
      return value;
    const days=daysBetween(fromDate,toDate);
    if(days<=0)
      return value;
    if(mode==="linear")
      return value+sign*rate*(days/365);
    return value*Math.exp(sign*dailyRate*days);
  };
  const trxRows=linkIndex.get(String(asset.ASSETID))??[];
  if(!trxRows.length)
    return applyChange(storedValue,startStr,today);
  // Full simulation following MMEX AssetModel::get_data_value_date():
  // When transactions exist, balance starts at 0 (storedValue is NOT used as base
  // because MMEX update_asset_value() keeps VALUE synced with linked transactions;
  // the VALUE field already reflects all transaction contributions).
  // Value change only applies from the FIRST transaction date forward.
  let costBasis=0,marketValue=0;
  let lastDate=null;
  for(const trx of trxRows) {
    const trxDate=String(trx.TRANSDATE??"");
    if(lastDate!==null) {
      if(trxDate>lastDate) {
        marketValue=applyChange(marketValue,lastDate,trxDate);
        lastDate=trxDate;
      }
    } else {
      lastDate=trxDate;
    }
    const accountId=String(trx.ACCOUNTID),toAccountId=String(trx.TOACCOUNTID??"");
    const amount=Number(trx.TRANSAMOUNT)||0;
    const isSelfTransfer=trx.TRANSCODE==="Transfer"&&accountId===toAccountId;
    if(isSelfTransfer) {
      // Self-transfer revaluation: set market value to TOTRANSAMOUNT
      const toAmount=Number(trx.TOTRANSAMOUNT);
      if(Number.isFinite(toAmount))
        marketValue=toAmount;
    } else if(trx.TRANSCODE==="Withdrawal") {
      // Withdrawal from checking account → money flows into asset
      costBasis+=amount;
      marketValue+=amount;
    } else if(trx.TRANSCODE==="Deposit") {
      // Deposit to checking account → money flows out of asset
      costBasis-=amount;
      marketValue-=amount;
    }
  }
  if(lastDate!==null)
    marketValue=applyChange(marketValue,lastDate,today);
  return marketValue;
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
  const label=mode==="linear"? `${arrow} ${sym}${Math.abs(rate).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2})}/yr`:`${arrow} ${Math.abs(rate).toLocaleString(undefined,{maximumFractionDigits:2})}%/yr`;
  return `<span class="${cls}" title="${esc(change)} · ${esc(asset.VALUECHANGEMODE??"")}">${esc(label)}</span>`;
}

function assetActivity(asset,transactions,accounts,payees,categories,currencies) {
  const links=state.transactionLinks.filter(link=>String(link.LINKTYPE).toLowerCase()==="asset"&&String(link.LINKRECORDID)===String(asset.ASSETID));
  const rows=links.map(link=>transactions.get(String(link.CHECKINGACCOUNTID))).filter(Boolean)
    .sort((a,b)=>String(b.TRANSDATE??"").localeCompare(String(a.TRANSDATE??""))||Number(b.TRANSID)-Number(a.TRANSID));
  if(!rows.length)
    return '<span class="muted">No linked transactions</span>';
  const active=rows.filter(t=>!t.DELETEDTIME&&t.STATUS!=="V");
  const account=accounts.get(String(rows[0]?.ACCOUNTID)),currency=currencies.get(String(account?.CURRENCYID));
  // Detect self-transfer revaluation events (MMEX: ACCOUNTID==TOACCOUNTID + Transfer = manual reval)
  const isSelfTransfer=t=>t.TRANSCODE==="Transfer"&&String(t.ACCOUNTID)===String(t.TOACCOUNTID);
  const revalCount=active.filter(isSelfTransfer).length;
  // Net cost summary (guarded — don't let arithmetic errors kill the list)
  let netText="";
  try {
    const validAmount=t=>t.TRANSAMOUNT!=null&&t.TRANSAMOUNT!==""&&Number.isFinite(Number(t.TRANSAMOUNT));
    const costs=sumDecimals(active.filter(t=>t.TRANSCODE==="Withdrawal"&&validAmount(t)).map(t=>decimal(t.TRANSAMOUNT)));
    const refunds=sumDecimals(active.filter(t=>t.TRANSCODE==="Deposit"&&validAmount(t)).map(t=>decimal(t.TRANSAMOUNT)));
    const net={ units:costs.units-refunds.units,scale:Math.max(costs.scale,refunds.scale) };
    netText=formatDecimal(net,currency);
  } catch { /* skip net-cost if amounts are unparseable */ }
  const items=rows.slice(0,8).map(transaction=>{
    const acct=accounts.get(String(transaction.ACCOUNTID)),cur=currencies.get(String(acct?.CURRENCYID));
    const selfTrx=isSelfTransfer(transaction);
    const payee=selfTrx? "Revaluation":transaction.TRANSCODE==="Transfer"
      ? `> ${accounts.get(String(transaction.TOACCOUNTID))?.ACCOUNTNAME??transaction.TOACCOUNTID}`
      : payees.get(String(transaction.PAYEEID))?.PAYEENAME??"";
    const category=categories.get(String(transaction.CATEGID))?.CATEGNAME;
    const amount=transactionAmountParts(transaction,String(transaction.ACCOUNTID))[0];
    const status=transaction.DELETEDTIME?"Deleted":transaction.STATUS==="V"?"Void":transaction.STATUS==="R"?"Reconciled":"";
    const label=selfTrx? "Reval":transaction.TRANSCODE==="Withdrawal"? "Acquire":transaction.TRANSCODE==="Deposit"? "Dispose":"Transfer";
    return `<li><time>${esc(fmtDate(transaction.TRANSDATE))}</time><span class="trade-action">${esc(label)}${status?` · ${esc(status)}`:""}</span><span>${esc(payee||category||acct?.ACCOUNTNAME||"Transaction")}</span><span class="money-${amount.tone}">${esc(amount.text)} ${esc(cur?.CURRENCY_SYMBOL||cur?.CURRENCYNAME||"")}</span></li>`;
  });
  // Build summary: net cost + revaluation context
  const summaryParts=[];
  if(active.length&&netText)
    summaryParts.push(`<span title="Withdrawals − Deposits (excl. deleted/void)">Net cost: <strong>${esc(netText)}</strong></span>`);
  if(revalCount)
    summaryParts.push(`<span title="Self-transfer transactions used as manual revaluation events">${revalCount} manual reval${revalCount>1?"s":""}</span>`);
  const change=String(asset.VALUECHANGE??"").trim();
  if(change&&change.toLowerCase()!=="none") {
    const mode=String(asset.VALUECHANGEMODE??"").trim().toLowerCase();
    const rate=Number(asset.VALUECHANGERATE);
    const sym=currency?.CURRENCY_SYMBOL||"";
    const isUp=change.toLowerCase()==="appreciates";
    const arrow=isUp? "↑":"↓";
    const cls=isUp? "asset-change-up":"asset-change-down";
    const rateText=mode==="linear"? `${sym}${Math.abs(rate).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2})}/yr`:`${Math.abs(rate).toLocaleString(undefined,{maximumFractionDigits:2})}%/yr`;
    summaryParts.push(`<span class="${cls}" title="Auto-revaluation since ${esc(fmtDate(asset.STARTDATE))}">Reval: ${arrow} ${esc(rateText)}</span>`);
  }
  const netLabel=summaryParts.length? `<div class="asset-net-cost">${summaryParts.join(" · ")}</div>`:"";
  return `<details class="investment-details"><summary>Transactions · ${rows.length}</summary>${netLabel}<ul class="asset-transaction-list">${items.join("")}</ul>${rows.length>8?`<small>Latest 8 of ${rows.length} linked transactions shown.</small>`:""}</details>`;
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
  const today=new Date().toISOString().slice(0,10);
  const assetLinkIndex=buildAssetLinkIndex(transactions,today);
  const baseTotal=rows.reduce((sum,asset)=>{
    const currency=assetCurrency(asset,accountList,currencies);
    const cv=computeCurrentValue(asset,assetLinkIndex);
    const converted=toBase(cv??Number(asset.VALUE),currency);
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
    const sym=currency?.CURRENCY_SYMBOL||currency?.CURRENCYNAME||"";
    const currentValue=computeCurrentValue(asset,assetLinkIndex);
    const currentText=currentValue!==null? (sym? `${sym} `:"")+formatAssetValue(currentValue,currency):"—";
    const storedText=(sym? `${sym} `:"")+formatAssetValue(asset.VALUE,currency);
    return `<tr><td><strong>${esc(asset.ASSETNAME)}</strong>${origin}${accountRef}</td><td>${esc(asset.ASSETTYPE)}</td><td>${esc(asset.ASSETSTATUS)}</td><td>${esc(fmtDate(asset.STARTDATE))}</td><td class="num amount-cell">${esc(storedText)}</td><td class="num amount-cell">${esc(currentText)}</td><td>${valueChangeHtml(asset,currency)}</td><td>${esc(asset.NOTES)}</td><td>${assetActivity(asset,transactions,accounts,payees,categories,currencies)}</td></tr>`;
  }).join(""):`<tr><td colspan="9" class="muted">${esc(emptyMessage)}</td></tr>`;
  const status=$("assetsStatus");
  if(status)
    status.textContent=`${rows.length} shown / ${state.assets.length} loaded`;
}
function initAssets() {
  $("assetsSearch").addEventListener("input",renderAssets);
  $("assetAccountFilter").addEventListener("change",renderAssets);
}
export { renderAssets,initAssets,assetAccount,assetCurrency,buildAssetLinkIndex,computeCurrentValue };
