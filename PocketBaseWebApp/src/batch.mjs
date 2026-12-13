import { state } from "./core.mjs";
import { api } from "./api.mjs?v=20261210-asset-type-align";

// PocketBase runs every batch request in one database transaction: a failing
// request rolls back the whole batch. Callers rely on that for atomic writes.
export async function runBatch(requests) {
  if(!Array.isArray(requests)||requests.length===0)
    return [];
  return api(state.base,"/api/batch",{ method:"POST",body:JSON.stringify({ requests }) },state.token);
}

/**
 * Validates that a batch fits within the deployment's configured limit.
 * Reads the limit from state.batchMaxRequests (set during superuser setup only).
 * For regular users the limit is unknown (0), so validation is skipped and
 * the server enforces its own limit — errors are surfaced by the caller.
 */
export function assertBatchFits(requests) {
  const limit=state.batchMaxRequests;
  if(limit&&requests.length>limit)
    throw Error(`Too many operations for a single batch (${requests.length}/${limit}). Reduce the number of splits or contact your administrator to increase the batch limit.`);
}

/**
 * Resets the cached batch limit. Call on logout or instance switch to prevent
 * stale values from leaking across sessions.
 */
export function resetBatchLimit() {
  state.batchMaxRequests = 0;
}

export async function ensureBatchEnabled(base,token) {
  const settings=await api(base,"/api/settings",{},token);
  if(!settings.batch||typeof settings.batch.enabled!=="boolean")
    throw Error("Cannot inspect PocketBase batch settings.");
  // Store the deployment's actual limit regardless of enabled state.
  const max=settings.batch.maxRequests;
  if(Number.isSafeInteger(max)&&max>0)
    state.batchMaxRequests=max;
  if(settings.batch.enabled)
    return;
  try {
    await api(base,"/api/settings",{
      method: "PATCH",body: JSON.stringify({ batch: { ...settings.batch,enabled: true } })
    },token);
  }
  catch(error) {
    throw Error(`Could not confirm that batch API was enabled. Inspect PocketBase settings before retrying. ${error.message}`);
  }
  try {
    const verified=await api(base,"/api/settings",{},token);
    if(verified.batch?.enabled!==true)
      throw Error("PocketBase did not report batch as enabled.");
    const vMax=verified.batch?.maxRequests;
    if(Number.isSafeInteger(vMax)&&vMax>0)
      state.batchMaxRequests=vMax;
  }
  catch(error) {
    throw Error(`Batch API may have been enabled, but verification failed. Inspect PocketBase settings before retrying. ${error.message}`);
  }
}
