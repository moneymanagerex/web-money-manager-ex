import { state } from "./core.mjs";
import { api } from "./api.mjs?v=20261205-schedules";

// PocketBase runs every batch request in one database transaction: a failing
// request rolls back the whole batch. Callers rely on that for atomic writes.
export async function runBatch(requests) {
  if(!Array.isArray(requests)||requests.length===0)
    return [];
  return api(state.base,"/api/batch",{ method:"POST",body:JSON.stringify({ requests }) },state.token);
}

export async function ensureBatchEnabled(base,token) {
  const settings=await api(base,"/api/settings",{},token);
  if(!settings.batch||typeof settings.batch.enabled!=="boolean")
    throw Error("Cannot inspect PocketBase batch settings.");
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
  }
  catch(error) {
    throw Error(`Batch API may have been enabled, but verification failed. Inspect PocketBase settings before retrying. ${error.message}`);
  }
}
