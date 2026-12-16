import { state,$,INSTANCE_KEY,showScreen,setView,setStatus,clearWorkspace } from "./core.mjs";
import { initAmplitude,resetAnalytics } from "./analytics.mjs?v=20261210-asset-type-align";
import { readStoredToken,saveStoredToken,clearStoredToken } from "./auth.mjs?v=20261210-asset-type-align";
import { api,normalizeUrl } from "./api.mjs?v=20261210-asset-type-align";
import { resetBatchLimit } from "./batch.mjs?v=20261210-asset-type-align";
import { initWorkspace,loadWorkspace } from "./workspace.mjs?v=20261210-asset-type-align";
import { requireCompatibleSchema } from "./schema.mjs?v=20261210-asset-type-align";
import { resetCurrencyForm } from "./currencies.mjs?v=20261210-asset-type-align";
import { resetTransactionForm,clearSplitExpansion } from "./transactions.mjs?v=20261210-asset-type-align";
import { resetScheduleForm } from "./schedules.mjs?v=20261210-asset-type-align";
import { getCurrentState,checkHealth,resetConnectionState,CONNECTION_STATES,setActiveBase,incrementSessionToken } from "./connection.mjs?v=20261210-asset-type-align";
import "./setup.mjs?v=20261210-asset-type-align";

// Initialize Amplitude analytics: try immediately, also retry when SDK finishes loading.
initAmplitude();
window.addEventListener("amplitude-ready", initAmplitude);

initWorkspace();

// Password visibility toggles
function initPasswordToggles() {
  document.querySelectorAll(".password-toggle").forEach(btn => {
    btn.addEventListener("click", () => {
      const input = btn.parentElement.querySelector("input");
      if (!input) return;
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      btn.classList.toggle("revealed", show);
      btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
      btn.title = show ? "Hide password" : "Show password";
    });
  });
}
initPasswordToggles();
const HEALTH_TIMEOUT = 5000;
async function chooseInstance(value) {
  const base=normalizeUrl(value);
  const controller=new AbortController();
  const timeoutId=setTimeout(()=>controller.abort(),HEALTH_TIMEOUT);
  try {
    await api(base,"/api/health",{signal:controller.signal});
  }
  catch(e) {
    if(e.name==="AbortError")
      throw Error("PocketBase health check timed out. Check URL and network.");
    throw e;
  }
  finally {
    clearTimeout(timeoutId);
  }
  state.base=base;
  resetBatchLimit(); // Different instance may have a different batch limit.
  clearSplitExpansion();
  localStorage.setItem(INSTANCE_KEY,base);
  $("instanceUrl").value=base;
  showScreen("loginScreen");
  setStatus("loginStatus","PocketBase connection verified. Sign in with your MMEX user account.","ok");
}
$("instanceUrl").value=localStorage.getItem(INSTANCE_KEY)||"https://ab0yt2hi73hitsy.pwz5.pocketbasecloud.com";
$("instanceForm").addEventListener("submit",async (e)=>{
  e.preventDefault();
  const b=$("connectButton");
  b.disabled=true;
  try {
    setStatus("instanceStatus","Checking PocketBase…");
    await chooseInstance($("instanceUrl").value);
  }
  catch(err) {
    setStatus("instanceStatus",err.message,"error");
  }
  finally {
    b.disabled=false;
  }
});
$("cancelInstance").addEventListener("click",()=>showScreen("loginScreen"));
$("openChangeInstance").addEventListener("click",()=>{
  $("instanceUrl").value=state.base;
  $("cancelInstance").classList.remove("hidden");
  showScreen("instanceScreen");
  setStatus("instanceStatus","");
});
$("workspaceChangeInstance").addEventListener("click",()=>{
  logout(false);
  $("instanceUrl").value=state.base;
  $("cancelInstance").classList.remove("hidden");
  showScreen("instanceScreen");
});
$("openAdmin").addEventListener("click",()=>{
  showScreen("adminScreen");
  setStatus("setupStatus","");
  $("schemaReport").textContent="Authenticate as a PocketBase Superuser to inspect the schema.";
});
$("adminBack").addEventListener("click",()=>showScreen("loginScreen"));
async function signIn() {
  incrementSessionToken();
  const a=await api(state.base,"/api/collections/users/auth-with-password",{ method: "POST",body: JSON.stringify({ identity: $("email").value.trim(),password: $("password").value }) });
  $("password").value="";
  await requireCompatibleSchema(state.base,a.token);
  state.token=a.token;
  state.user=a.record;
  saveStoredToken(a.token,$("rememberLogin").checked);
  $("userEmail").textContent=a.record.email;
  $("connectedInstance").textContent=state.base;
  showScreen("workspace");
  setView("dashboard");
  setActiveBase(state.base);
  startBackgroundHealthCheck(state.base);
  resetBatchLimit(); // Reset on each login — limit is only known during superuser setup.
  try {
    await loadWorkspace();
  }
  catch(err) {
    setStatus("recentStatus",err.message,"error");
  }
}
$("loginForm").addEventListener("submit",async (e)=>{
  e.preventDefault();
  const b=$("loginButton");
  b.disabled=true;
  try {
    await signIn();
  }
  catch(err) {
    setStatus("loginStatus",err.message,"error");
  }
  finally {
    b.disabled=false;
  }
});
function logout(showLogin=true) {
  if(state.base)
    clearStoredToken();
  state.token="";
  state.user=null;
  incrementSessionToken();
  resetBatchLimit();
  resetConnectionState();
  resetAnalytics();
  clearWorkspace();
  resetTransactionForm();
  $("txSearch").value=$("txFrom").value=$("txThrough").value="";
  $("txType").value=$("txFilterAccount").value="";
  $("txShowDeleted").checked=false;
  setStatus("txActionStatus","");
  resetCurrencyForm();
  resetScheduleForm(false);
  setStatus("scheduleActionStatus","");
  setStatus("scheduleFormStatus","");
  $("password").value="";
  if(showLogin) {
    showScreen("loginScreen");
    setStatus("loginStatus","Signed out. Your PocketBase instance is unchanged.");
  }
}
$("logout").addEventListener("click",()=>logout(true));
function copyInstanceUrl(btn) {
  if(!state.base) return;
  navigator.clipboard.writeText(state.base).then(() => {
    btn.textContent="Copied";
    setTimeout(()=>{btn.textContent=btn.id==="loginCopyInstance"?"Copy":"Copy URL"},1500);
  }).catch(()=>{});
}
$("copyInstanceUrl").addEventListener("click",function(){copyInstanceUrl(this)});
$("loginCopyInstance").addEventListener("click",function(){copyInstanceUrl(this)});
function showCheckingFeedback() {
  $("connectionStatus").textContent="Checking…";
  $("connectionStatus").className="hint status muted";
  $("connectionRetry").classList.add("hidden");
}
function updateConnectionStatusUI(connected) {
  if(connected) {
    $("connectionStatus").textContent="Connected";
    $("connectionStatus").className="hint muted";
    $("connectionRetry").classList.add("hidden");
  } else {
    const s=getCurrentState();
    if(s===CONNECTION_STATES.TIMEOUT) {
      $("connectionStatus").textContent="Connection timed out";
      $("connectionStatus").className="hint status muted";
      $("connectionRetry").classList.remove("hidden");
    } else if(s===CONNECTION_STATES.UNREACHABLE) {
      $("connectionStatus").textContent="Unreachable";
      $("connectionStatus").className="hint status muted";
      $("connectionRetry").classList.remove("hidden");
    }
  }
}
async function updateConnectionStatus(base) {
  // Capture identity before awaiting so we can detect stale sessions
  const guardBase = state.base;
  setActiveBase(base);
  showCheckingFeedback();
  const connected=await checkHealth(base,HEALTH_TIMEOUT);
  // Guard: only update UI if the session/base still matches
  if (state.base !== guardBase) return;
  updateConnectionStatusUI(connected);
}
function startBackgroundHealthCheck(base) {
  if (!base || !state.base || base !== state.base) return;
  updateConnectionStatus(base).catch(()=>{});
}
function retryConnectionCheck() {
  if(!state.base) return;
  showCheckingFeedback();
  updateConnectionStatus(state.base).catch(() => {
    // Prevent unhandled rejection and stale "Checking…" UI
    if ($("connectionStatus").textContent.includes("Checking")) {
      $("connectionStatus").textContent="Connection error";
      $("connectionStatus").className="hint status muted";
    }
    $("connectionRetry").classList.remove("hidden");
  });
}
$("connectionRetry").addEventListener("click",retryConnectionCheck);
(async ()=>{
  const saved=localStorage.getItem(INSTANCE_KEY)||$("instanceUrl").value;
  $("instanceUrl").value=saved;
  try {
    state.base=normalizeUrl(saved);
    showScreen("loginScreen");
    const savedToken=readStoredToken();
    if(savedToken) {
      incrementSessionToken();
      let me;
      try {
        me=await api(state.base,"/api/collections/users/auth-refresh",{ method: "POST" },savedToken.token);
      }
      catch(e) {
        if(e.status===401||e.status===403)
          clearStoredToken();
        setStatus("loginStatus","Session or schema check failed: "+e.message,"error");
        return;
      }
      try {
        await requireCompatibleSchema(state.base,me.token);
      }
      catch(e) {
        setStatus("loginStatus","Session or schema check failed: "+e.message,"error");
        return;
      }
      state.token=me.token;
      saveStoredToken(me.token,savedToken.remember);
      state.user=me.record;
      $("userEmail").textContent=me.record.email;
      $("connectedInstance").textContent=state.base;
      showScreen("workspace");
      setView("dashboard");
      setActiveBase(state.base);
      startBackgroundHealthCheck(state.base);
      try {
        await loadWorkspace();
      }
      catch(e) {
        setStatus("recentStatus",e.message,"error");
      }
    }
  }
  catch(e) {
    showScreen("instanceScreen");
    setStatus("instanceStatus",e.message,"error");
  }
})();
