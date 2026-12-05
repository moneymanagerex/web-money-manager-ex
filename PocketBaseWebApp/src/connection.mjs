const CONNECTION_STATES = Object.freeze({
  UNKNOWN: "unknown",
  CHECKING: "checking",
  CONNECTED: "connected",
  UNREACHABLE: "unreachable",
  TIMEOUT: "timeout"
});

const DEFAULT_TIMEOUT = 5000;
const HEALTH_PATH = "/api/health";

let currentState = CONNECTION_STATES.UNKNOWN;
let lastStatusTime = null;
let activeChecks = new Map();
let currentRequestId = 0;
let activeBase = null;
let sessionToken = 0;

function getCurrentState() {
  return currentState;
}

function getLastStatusTime() {
  return lastStatusTime;
}

function setActiveBase(base) {
  if (base !== activeBase) {
    clearActiveCheck(activeBase);
    activeBase = base;
  }
}

function setStatus(state) {
  currentState = state;
  // Only record timestamp for meaningful completed results
  if (state !== CONNECTION_STATES.CHECKING) {
    lastStatusTime = Date.now();
  }
}

function clearActiveCheck(base) {
  const checkBase = base || activeBase;
  if (checkBase) {
    const entry = activeChecks.get(checkBase);
    if (entry && entry.controller) {
      entry.intentionalAbort = true;
      entry.controller.abort();
    }
    activeChecks.delete(checkBase);
  } else {
    for (const [, entry] of activeChecks) {
      if (entry.controller) entry.intentionalAbort = true;
    }
    activeChecks.clear();
  }
}

async function performHealthCheck(base, timeoutMs) {
  if (!base) {
    setStatus(CONNECTION_STATES.UNREACHABLE);
    return false;
  }

  // Capture session and request ID at start - these must not change during the check
  const session = sessionToken;
  const myRequestId = ++currentRequestId;
  const controller = new AbortController();
  let timedOut = false;
  activeChecks.set(base, { controller, promise: null, requestId: myRequestId, intentionalAbort: false });

  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort("timeout");
  }, timeoutMs);

  try {
    setStatus(CONNECTION_STATES.CHECKING);
    let r;
    try {
      r = await fetch(base + HEALTH_PATH, { signal: controller.signal });
    } catch (e) {
      clearTimeout(timeoutId);

      // Guard: require activeBase matches this base
      if (activeBase !== base || sessionToken !== session) {
        return false;
      }

      const entry = activeChecks.get(base);
      // Only update state if this entry still belongs to us
      if (!entry || entry.requestId !== myRequestId) {
        return false;
      }

      // Intentional cancellation never updates state
      if (entry.intentionalAbort) {
        activeChecks.delete(base);
        return false;
      }

      // Genuine timeout produces TIMEOUT; network errors produce UNREACHABLE
      if (timedOut) {
        setStatus(CONNECTION_STATES.TIMEOUT);
      } else {
        setStatus(CONNECTION_STATES.UNREACHABLE);
      }
      activeChecks.delete(base);
      return false;
    }

    clearTimeout(timeoutId);

    // Guard: require activeBase matches this base
    if (activeBase !== base || sessionToken !== session) {
      return false;
    }

    const entry = activeChecks.get(base);
    // Only update state if this entry still belongs to us
    if (!entry || entry.requestId !== myRequestId) {
      return false;
    }

    if (!r.ok) {
      setStatus(CONNECTION_STATES.UNREACHABLE);
      activeChecks.delete(base);
      return false;
    }

    setStatus(CONNECTION_STATES.CONNECTED);
    activeChecks.delete(base);
    return true;
  } finally {
    clearTimeout(timeoutId);
    // Only delete our own entry - stale requests won't match requestId
    const entry = activeChecks.get(base);
    if (entry && entry.requestId === myRequestId) {
      activeChecks.delete(base);
    }
  }
}

async function checkHealth(base, timeoutMs = DEFAULT_TIMEOUT) {
  if (!base) {
    setStatus(CONNECTION_STATES.UNREACHABLE);
    return false;
  }

  setActiveBase(base);

  const entry = activeChecks.get(base);
  if (entry && entry.promise) {
    return entry.promise;
  }

  const promise = performHealthCheck(base, timeoutMs);
  const currentEntry = activeChecks.get(base);
  if (currentEntry) {
    currentEntry.promise = promise;
  }
  return promise;
}

function incrementSessionToken() {
  sessionToken++;
}

function resetConnectionState() {
  for (const [, entry] of activeChecks) {
    if (entry.controller) {
      entry.intentionalAbort = true;
      entry.controller.abort();
    }
  }
  activeChecks.clear();
  activeBase = null;
  currentState = CONNECTION_STATES.UNKNOWN;
  lastStatusTime = null;
  // Never reset sessionToken or currentRequestId - keep incrementing
  // to prevent stale requests from matching new sessions.
}

export {
  CONNECTION_STATES,
  getCurrentState,
  getLastStatusTime,
  checkHealth,
  resetConnectionState,
  clearActiveCheck,
  setActiveBase,
  incrementSessionToken
};
