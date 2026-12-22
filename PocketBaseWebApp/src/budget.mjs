import { state,$,esc,newBusinessId } from "./core.mjs";
import { api,fetchRecords } from "./api.mjs?v=20261230-reports-v1";
import { categoryPath } from "./categories.mjs?v=20261230-reports-v1";
import { formatReportAmount } from "./report-format.mjs?v=20261230-reports-v1";
import { toBase,baseCurrencyId } from "./currencies.mjs?v=20261230-reports-v1";
import { fmtDate } from "./core.mjs";

const periods=["None","Weekly","Bi-Weekly","Monthly","Bi-Monthly","Quarterly","Half-Yearly","Yearly","Daily"];
const yearlyTimes={None:0,Weekly:52,"Bi-Weekly":26,Monthly:12,"Bi-Monthly":6,Quarterly:4,"Half-Yearly":2,Yearly:1,Daily:365};
let selectedYear="";
function id(){return newBusinessId();}
function annualAmount(entry){return Number(entry.AMOUNT||0)*(yearlyTimes[entry.PERIOD]||0);}
function actuals(year){
  const totals=new Map(),from=`${year}-01-01`,through=`${year}-12-31`,today=new Date().toISOString().slice(0,10),accounts=new Map(state.accounts.map(a=>[String(a.ACCOUNTID),a])),currencies=new Map(state.currencies.map(c=>[String(c.CURRENCYID),c]));
  for(const tx of state.transactions){
    const date=fmtDate(tx.TRANSDATE);
    if(date<from||date>through||date>today||tx.DELETEDTIME||tx.STATUS==="V"||tx.TRANSCODE!=="Withdrawal")continue;
    const account=accounts.get(String(tx.ACCOUNTID)),currency=account?currencies.get(String(account.CURRENCYID)):null;
    const add=(cat,amount,type)=>{const value=toBase(Number(amount||0),currency);if(!Number.isFinite(value))return;let current=cat;const seen=new Set();while(current&&Number(current)>0&&!seen.has(String(current))){const key=String(current);seen.add(key);const row=totals.get(key)||{income:0,expense:0};row[type]+=value;totals.set(key,row);const category=state.categories.find(c=>String(c.CATEGID)===key);current=category?.PARENTID;}};
    const splits=state.splitTransactions.get(String(tx.TRANSID))||[];
    if(splits.length)for(const split of splits)add(split.CATEGID,split.SPLITTRANSAMOUNT,"expense");else add(tx.CATEGID,tx.TRANSAMOUNT,"expense");
  }
  for(const tx of state.transactions){
    const date=fmtDate(tx.TRANSDATE);
    if(date<from||date>through||date>today||tx.DELETEDTIME||tx.STATUS==="V"||tx.TRANSCODE!=="Deposit")continue;
    const account=accounts.get(String(tx.ACCOUNTID)),currency=account?currencies.get(String(account.CURRENCYID)):null;
    const add=(cat,amount)=>{const value=toBase(Number(amount||0),currency);if(!Number.isFinite(value))return;let current=cat;const seen=new Set();while(current&&Number(current)>0&&!seen.has(String(current))){const key=String(current);seen.add(key);const row=totals.get(key)||{income:0,expense:0};row.income+=value;totals.set(key,row);const category=state.categories.find(c=>String(c.CATEGID)===key);current=category?.PARENTID;}};
    const splits=state.splitTransactions.get(String(tx.TRANSID))||[];
    if(splits.length)for(const split of splits)add(split.CATEGID,split.SPLITTRANSAMOUNT);else add(tx.CATEGID,tx.TRANSAMOUNT);
  }
  return totals;
}
function render(){
  const yearSelect=$("budgetYear"); if(!yearSelect)return;
  const years=[...state.budgetYears].sort((a,b)=>String(b.BUDGETYEARNAME).localeCompare(String(a.BUDGETYEARNAME)));
  yearSelect.innerHTML=years.map(y=>`<option value="${esc(y.BUDGETYEARID)}">${esc(y.BUDGETYEARNAME)}</option>`).join("");
  if(selectedYear&&years.some(y=>String(y.BUDGETYEARID)===selectedYear))yearSelect.value=selectedYear;else {const current=years.find(y=>y.BUDGETYEARNAME===String(new Date().getFullYear()));yearSelect.value=current?String(current.BUDGETYEARID):String(years[0]?.BUDGETYEARID||"");selectedYear=yearSelect.value;}
  const current=years.find(y=>String(y.BUDGETYEARID)===selectedYear);const budgetYear=Number(current?.BUDGETYEARNAME);const actual=actuals(budgetYear);
  const now=new Date(),todayYear=now.getFullYear(),daysInYear=new Date(budgetYear,1,29).getMonth()===1?366:365;
  const daysElapsed=budgetYear<todayYear?daysInYear:budgetYear>todayYear?0:Math.floor((new Date(todayYear,now.getMonth(),now.getDate())-new Date(todayYear,0,1))/86400000)+1;
  const entries=state.budgets.filter(x=>String(x.BUDGETYEARID)===selectedYear&&Number(x.ACTIVE)!==0);
  const cats=new Map(state.categories.map(c=>[String(c.CATEGID),c]));const currency=state.currencies.find(c=>Number(c.CURRENCYID)===baseCurrencyId(state.baseCurrencyInfo));
  const catIndex=new Map(state.categories.map(x=>[String(x.CATEGID),x]));
  const rows=entries.map(e=>{const cat=cats.get(String(e.CATEGID));const annual=annualAmount(e);const budgetToDate=annual*daysElapsed/daysInYear;const value=actual.get(String(e.CATEGID))||{income:0,expense:0};const netActual=value.expense-value.income;return `<tr><td>${esc(cat?categoryPath(Number(e.CATEGID),catIndex):`Missing category ${e.CATEGID}`)}</td><td>${esc(e.PERIOD)}</td><td class="num">${esc(formatReportAmount(budgetToDate,currency))}</td><td class="num">${esc(formatReportAmount(value.income,currency))}</td><td class="num">${esc(formatReportAmount(value.expense,currency))}</td><td class="num">${esc(formatReportAmount(budgetToDate-netActual,currency))}</td><td><button type="button" class="budget-edit" data-id="${esc(e.id)}">Edit</button> <button type="button" class="budget-delete" data-id="${esc(e.id)}">Remove</button></td></tr>`;}).join("");
  $("budgetRows").innerHTML=rows||'<tr><td colspan="6" class="muted">No category budgets for this year.</td></tr>';
  $("budgetStatus").textContent=`${entries.length} category budgets · period amount is annualized; comparison budget is prorated through today`;
}
function refreshBudgetCategories(){
  const select=$("budgetCategory");
  if(!select)return;
  const selected=select.value,catIndex=new Map(state.categories.map(c=>[String(c.CATEGID),c]));
  select.innerHTML=state.categories.filter(c=>Number(c.ACTIVE)!==0).map(c=>`<option value="${esc(c.CATEGID)}">${esc(categoryPath(Number(c.CATEGID),catIndex))}</option>`).join("");
  if(state.categories.some(c=>String(c.CATEGID)===selected))select.value=selected;
}
async function reload(){[state.budgetYears,state.budgets]=await Promise.all([fetchRecords("BUDGETYEAR_V1","BUDGETYEARNAME"),fetchRecords("BUDGETTABLE_V1")]);render();}
function initBudget(){
  $("budgetYear").addEventListener("change",()=>{selectedYear=$("budgetYear").value;render();});
  $("budgetCreateYear").addEventListener("click",async()=>{const year=prompt("Budget year (for example, 2026)");if(!/^\d{4}$/.test(year||""))return;try{const result=await api(state.base,"/api/collections/BUDGETYEAR_V1/records",{method:"POST",body:JSON.stringify({BUDGETYEARID:id(),BUDGETYEARNAME:year})},state.token);selectedYear=String(result.BUDGETYEARID);await reload();}catch(e){alert(e.message);}});
  $("budgetForm").addEventListener("submit",async event=>{event.preventDefault();const cat=Number($("budgetCategory").value),amount=Number($("budgetAmount").value);if(!selectedYear||!cat||!Number.isFinite(amount)||amount<0)return;const edit=$("budgetEntryId").value;const duplicate=state.budgets.find(x=>String(x.BUDGETYEARID)===selectedYear&&Number(x.CATEGID)===cat&&x.id!==edit);if(duplicate){alert("This category already has a budget in the selected year. Edit the existing entry instead.");return;}const payload={BUDGETYEARID:Number(selectedYear),CATEGID:cat,PERIOD:$("budgetPeriod").value,AMOUNT:amount,NOTES:$("budgetNotes").value,ACTIVE:1};try{await api(state.base,`/api/collections/BUDGETTABLE_V1/records${edit?`/${encodeURIComponent(edit)}`:""}`,{method:edit?"PATCH":"POST",body:JSON.stringify(edit?payload:{...payload,BUDGETENTRYID:id()})},state.token);event.target.reset();$("budgetEntryId").value="";await reload();}catch(e){alert(e.message);}});
  $("budgetRows").addEventListener("click",async event=>{const edit=event.target.closest(".budget-edit"),remove=event.target.closest(".budget-delete");if(edit){const row=state.budgets.find(x=>x.id===edit.dataset.id);$("budgetEntryId").value=row.id;$("budgetCategory").value=row.CATEGID;const selectedCategory=state.categories.find(c=>String(c.CATEGID)===String(row.CATEGID));$("budgetCategory").value=String(row.CATEGID);$("budgetPeriod").value=row.PERIOD;$("budgetAmount").value=row.AMOUNT;$("budgetNotes").value=row.NOTES||"";return;}if(remove&&confirm("Remove this category budget?")){try{await api(state.base,`/api/collections/BUDGETTABLE_V1/records/${encodeURIComponent(remove.dataset.id)}`,{method:"DELETE"},state.token);await reload();}catch(e){alert(e.message);}}});
  refreshBudgetCategories();
  document.querySelector('[data-view="budget"]').addEventListener("click",()=>reload().catch(e=>$("budgetStatus").textContent=e.message));
  reload().catch(e=>$("budgetStatus").textContent=e.message);
}
export { initBudget,annualAmount,actuals,refreshBudgetCategories };
