import { trackTabViewed } from "./analytics.mjs?v=20261218-initial-date-v1";
const state={ base: "",token: "",user: null,accounts: [],transactions: [],categories: [],payees: [],currencies: [],assets: [],stocks: [],stockHistory: [],stockHistoryLoaded: false,transactionLinks: [],shareInfo: [],baseCurrencyInfo: [],protectedTransactions: new Map(),splitTransactions: new Map(),expandedSplitRows: new Set(),selected: null,view: "dashboard",batchMaxRequests: 0 };
// Simple feature flags. Set reports to false and redeploy to roll back the Reports
// module without touching data: the nav item is hidden and the view cannot be activated.
const FEATURE_FLAGS={ reports: true };
const $=id => document.getElementById(id),INSTANCE_KEY="mmex_pb_instance";
function setStatus(id,msg,kind="muted") {
  $(id).className="hint status "+kind;
  $(id).textContent=msg;
}
function esc(v) {
  return String(v??"").replace(/[&<>\'"]/g,c => ({ "&": "&amp;","<": "&lt;",">": "&gt;","'": "&#39;",'"': "&quot;" }[c]));
}
function safeHttpUrl(v) {
  try {
    const u=new URL(String(v));
    return ["http:","https:"].includes(u.protocol)? u.href:"";
  }
  catch {
    return "";
  }
}
function tokenKey() {
  return "mmex_pb_token:"+state.base;
}
function showScreen(name) {
  ["instanceScreen","loginScreen","adminScreen","workspace"].forEach(id => $(id).classList.toggle("hidden",id!==name));
  if(name==="loginScreen") {
    $("loginInstance").textContent=state.base||"No instance selected";
    // Show connection indicator on login screen
    const connEl = document.getElementById("loginConnectionStatus");
    if (connEl) {
      connEl.textContent = state.base ? "Connected to " + state.base : "";
    }
  }
  if(name==="adminScreen")
    $("adminInstance").textContent=state.base||"No instance selected";
}
function setView(view) {
  // Feature-flag guard: never activate a disabled view.
  if(view==="reports" && !FEATURE_FLAGS.reports)
    view="dashboard";
  state.view=view;
  document.querySelectorAll("[data-view]").forEach(b => b.setAttribute("aria-current",b.dataset.view===view? "page":"false"));
  document.querySelectorAll(".view").forEach(v => v.classList.toggle("active",v.id==="view-"+view));
  if(window.scrollY>0)
    window.scrollTo(0,0);
  trackTabViewed(view);
  // Notify reports module when its view becomes active
  if(view==="reports" && window.__onReportsViewActive) {
    window.__onReportsViewActive();
  }
}
function clearWorkspace() {
  state.accounts=[];
  state.transactions=[];
  state.categories=[];
  state.payees=[];
  state.currencies=[];
  state.assets=[];
  state.stocks=[];
  state.stockHistory=[];
  state.stockHistoryLoaded=false;
  state.transactionLinks=[];
  state.shareInfo=[];
  state.protectedTransactions=new Map();
  state.splitTransactions=new Map();
  state.budgetSplitTransactions=new Map();
  state.schedules=[];
  state.baseCurrencyInfo=[];
  state.expandedSplitRows=new Set();
  state.selected=null;
  $("accountsBody").innerHTML=$("txBody").innerHTML=$("categoriesBody").innerHTML=$("payeesBody").innerHTML=$("currenciesBody").innerHTML=$("recentBody").innerHTML="";
}
function indexBy(rows,key) {
  return new Map(rows.map(x => [String(x[key]),x]));
}
function fmtDate(v) {
  if(!v)
    return "";
  return String(v).slice(0,10);
}
function fmtAmount(v) {
  const n=Number(v);
  return Number.isFinite(n)? n.toLocaleString(undefined,{ maximumFractionDigits: 20 }):String(v??"");
}
const issuedBusinessIds=new Set();
function newBusinessId() {
  const splitIds=[...(state.splitTransactions?.values()??[]),...(state.budgetSplitTransactions?.values()??[])].flat().map(x => x.SPLITTRANSID);
  const used=new Set([...state.accounts.map(x => x.ACCOUNTID),...state.transactions.map(x => x.TRANSID),...state.categories.map(x => x.CATEGID),...state.payees.map(x => x.PAYEEID),...state.currencies.map(x => x.CURRENCYID),...(state.schedules??[]).map(x => x.BDID),...splitIds].map(String));
  let id;
  do {
    id=Date.now()*1000+crypto.getRandomValues(new Uint16Array(1))[0]%1000;
  } while(used.has(String(id))||issuedBusinessIds.has(String(id)));
  // Ids issued in this session stay reserved so one batch never repeats a key.
  issuedBusinessIds.add(String(id));
  return id;
}
export { state,$,INSTANCE_KEY,FEATURE_FLAGS,setStatus,esc,safeHttpUrl,tokenKey,showScreen,setView,clearWorkspace,indexBy,fmtDate,fmtAmount,newBusinessId };
