/**
 * Shared split logic for PocketMMEX transaction and schedule modules.
 *
 * Contains pure functions used by both transactions.mjs and schedules.mjs:
 *   - sameAmount(): decimal scale comparison
 *   - splitDetailHtml(): read-only split detail table rendering
 *   - collectSplitData(): DOM row collection with validation
 *   - splitDiffRequests(): CRUD request diff generation
 *   - splitRowHtml(): single split editor row HTML generation
 *
 * Does NOT contain:
 *   - checkSplitsUnchanged() — stays in business modules (different collections/labels)
 *   - updateSplitTotal() — stays in business modules (DOM-specific element ids)
 *   - Transaction-specific transfer/parent-category validation
 *   - Schedule execution batch logic
 */

import { esc } from "./core.mjs";
import { decimal,formatDecimal,sumDecimals,parseStoredNumber } from "./balances.mjs?v=20261210-asset-type-align";
import { newBusinessId } from "./core.mjs";
import { categoryOptions,categoryName } from "./categories.mjs?v=20261210-asset-type-align";

const recordPath=(collection,id) => `/api/collections/${collection}/records${id? "/"+encodeURIComponent(id):""}`;

/**
 * Compare two BigInt decimal values at matching scale.
 * @param {{ units: bigint, scale: number }} left
 * @param {{ units: bigint, scale: number }} right
 * @returns {boolean}
 */
function sameAmount(left,right) {
  const scale=Math.max(left.scale,right.scale);
  return left.units*10n**BigInt(scale-left.scale)===right.units*10n**BigInt(scale-right.scale);
}

/**
 * Render a read-only split detail table with total and match indicator.
 * Used in expanded transaction rows and expanded schedule rows.
 *
 * @param {object} parentRecord - Object with TRANSAMOUNT field (transaction or schedule)
 * @param {Array<object>} splits - Split records to display
 * @param {object} [options]
 * @param {Map<string,object>} [options.categoryById] - Category lookup by CATEGID string key
 * @param {Array<object>} [options.categories] - All categories for hierarchical path display
 * @param {string} [options.symbol] - Currency symbol prefix for amounts
 * @returns {string} HTML string, or empty string if no splits
 */
function splitDetailHtml(parentRecord,splits,{ categoryById=new Map(),categories=[],symbol="" }={}) {
  if(!splits||!splits.length)
    return "";
  const fmtAmount=value => symbol+formatDecimal(value);
  const rows=splits.map(split => {
    const catId=Number(split.CATEGID);
    const hasCategory=Number.isSafeInteger(catId)&&catId>0;
    const category=hasCategory? categoryById.get(String(split.CATEGID)):null;
    let amount=null;
    try { amount=decimal(split.SPLITTRANSAMOUNT); } catch { amount=null; }
    return { split,hasCategory,category,amount };
  });
  const invalidCount=rows.filter(row => row.amount===null).length;
  let total=null;
  if(!invalidCount) {
    try { total=sumDecimals(splits.map(split => split.SPLITTRANSAMOUNT)); } catch { total=null; }
  }
  let txDecimal=null;
  try { txDecimal=decimal(parentRecord.TRANSAMOUNT); } catch { txDecimal=null; }
  let match="unknown";
  if(total!==null&&txDecimal!==null) {
    const scale=Math.max(total.scale,txDecimal.scale);
    const same=total.units*10n**BigInt(scale-total.scale)===txDecimal.units*10n**BigInt(scale-txDecimal.scale);
    match=same? "match":"mismatch";
  }
  const body=rows.map(({ split,hasCategory,category,amount }) => {
    // Use hierarchical path for category display if categories array is available
    let catName;
    if(!hasCategory) {
      catName="—";
    } else if(category) {
      // Try hierarchical path first, then fall back to category name
      const path=categories.length? (categoryName(category.CATEGID,categories,"")||category.CATEGNAME):category.CATEGNAME;
      catName=esc(path);
    } else {
      catName=`Missing category <span class="split-missing">(${esc(String(split.CATEGID))})</span>`;
    }
    const amountText=amount!==null? esc(fmtAmount(amount)):'<span class="split-invalid" title="Invalid amount">Invalid amount</span>';
    const idTag=split.SPLITTRANSID!=null&&split.SPLITTRANSID!==""? ` <span class="split-id">#${esc(String(split.SPLITTRANSID))}</span>`:"";
    return `<tr><td>${catName}${idTag}</td><td class="num">${amountText}</td><td>${esc(split.NOTES??"")}</td></tr>`;
  }).join("");
  const totalText=total!==null? fmtAmount(total):"Unavailable";
  let matchHtml;
  if(match==="match")
    matchHtml='<span class="split-match split-match-ok">matches the transaction amount</span>';
  else if(match==="mismatch")
    matchHtml=`<span class="split-match split-match-warn">does not match the transaction amount (${esc(fmtAmount(txDecimal))})</span>`;
  else if(invalidCount)
    matchHtml=`<span class="split-match split-match-warn">total unavailable (${invalidCount} invalid amount${invalidCount>1? "s":""})</span>`;
  else
    matchHtml='<span class="split-match split-match-warn">transaction amount unavailable</span>';
  return `<div class="split-detail"><table class="split-table"><thead><tr><th>Category</th><th class="num">Amount</th><th>Notes</th></tr></thead><tbody>${body}</tbody></table><div class="split-total"><span>Total <strong>${esc(totalText)}</strong></span>${matchHtml}</div></div>`;
}

/**
 * Generate HTML for a single split editor row.
 *
 * @param {object} split - Split data (id, CATEGID, SPLITTRANSAMOUNT, NOTES)
 * @param {object} options
 * @param {number} options.counter - Current counter value (will be incremented)
 * @param {string} options.idPrefix - DOM id prefix for the split row (e.g. "tx-split-" or "split-row-")
 * @param {Array<object>} options.categories - All categories for the select dropdown
 * @returns {{ html: string, nextCounter: number }}
 */
function splitRowHtml(split={},{ counter,idPrefix,categories }) {
  const id=split.id??"";
  const categoryId=split.CATEGID??"";
  const cats=categories??[];
  const hasCategory=cats.some(c => String(c.CATEGID)===String(categoryId));
  // Build hierarchical category options
  const opts=categoryOptions(cats,{ includeInactive:false });
  const selected=String(categoryId);
  const options=opts.map(opt =>
    `<option value="${esc(opt.value)}"${opt.value===selected? " selected":""}>${esc(opt.label)}</option>`
  ).join("");
  const missing=categoryId!==""&&!hasCategory? `<option value="${esc(categoryId)}" selected>Missing category (${esc(categoryId)})</option>`:"";
  const amount=split.SPLITTRANSAMOUNT??"";
  const html=`<div class="schedule-split-row" data-split-id="${idPrefix}${counter}" data-record-id="${esc(id)}">
    <select class="split-category" aria-label="Category">${missing}<option value="">No category</option>${options}</select>
    <input type="number" min="0" step="any" inputmode="decimal" class="split-amount" placeholder="Amount" value="${esc(amount)}">
    <input type="text" class="split-notes" placeholder="Notes" value="${esc(split.NOTES??"")}">
    <button type="button" class="remove-split-row" title="Remove this split">&times;</button>
  </div>`;
  return { html,nextCounter:counter };
}

/**
 * Collect and validate split data from a DOM container.
 *
 * @param {Element} container - DOM element containing .schedule-split-row children
 * @returns {Array<{ id: string|null, CATEGID: number|null, SPLITTRANSAMOUNT: number, _rawAmount: string, NOTES: string }>}
 */
function collectSplitData(container) {
  if(!container) return [];
  const rows=[];
  for(const row of container.querySelectorAll(".schedule-split-row")) {
    const amountValue=row.querySelector(".split-amount")?.value??"";
    const categoryValue=row.querySelector(".split-category")?.value??"";
    const notes=row.querySelector(".split-notes")?.value??"";
    // Skip completely blank rows (no amount, no category, no notes).
    if(!amountValue.trim()&&!categoryValue&&!notes.trim()) continue;
    // A row with a category but no amount is incomplete.
    if(!amountValue.trim()&&categoryValue)
      throw Error("Every split row needs an amount.");
    // Notes without amount or category: treat as incomplete to avoid losing input.
    if(!amountValue.trim()&&!categoryValue&&notes.trim())
      throw Error("A split row with only notes is incomplete — add an amount and category or remove the row.");
    // Validate that the amount can be stored without precision loss.
    parseStoredNumber(amountValue);
    // Empty category value → null (schema allows nullable CATEGID).
    // Non-empty but non-numeric → reject (avoids NaN leaking to server).
    const catId = categoryValue.trim()
      ? (Number.isSafeInteger(Number(categoryValue)) ? Number(categoryValue) : (() => { throw Error("Split category must be a valid integer ID or empty."); })())
      : null;
    rows.push({
      id:row.dataset.recordId||null,
      CATEGID:catId,
      SPLITTRANSAMOUNT:parseStoredNumber(amountValue),
      _rawAmount:amountValue.trim(),
      NOTES:notes
    });
  }
  return rows;
}

/**
 * Compute PATCH/POST/DELETE requests to reconcile original vs desired splits.
 *
 * @param {Array<object>} original - Current persisted split records (with PocketBase `id`)
 * @param {Array<object>} desired - Desired split state from the form
 * @param {number|string} foreignKeyId - The parent record's business key (TRANSID or BDID)
 * @param {string} collection - PocketBase collection name for the split records
 * @returns {Array<{ method: string, url: string, body?: object }>}
 */
function splitDiffRequests(original,desired,foreignKeyId,collection) {
  const byId=new Map(original.filter(s => s.id).map(s => [s.id,s]));
  const kept=new Set(),requests=[];
  for(const split of desired) {
    const body={ CATEGID:split.CATEGID,SPLITTRANSAMOUNT:split.SPLITTRANSAMOUNT,NOTES:split.NOTES };
    const existing=split.id? byId.get(split.id):null;
    if(existing) {
      kept.add(existing.id);
      const changed=Number(existing.CATEGID??0)!==Number(body.CATEGID??0)||
        Number(existing.SPLITTRANSAMOUNT??0)!==Number(body.SPLITTRANSAMOUNT??0)||
        String(existing.NOTES??"")!==String(body.NOTES??"");
      if(changed)
        requests.push({ method:"PATCH",url:recordPath(collection,existing.id),body });
    } else {
      requests.push({
        method:"POST",
        url:recordPath(collection),
        body:{ SPLITTRANSID:newBusinessId(),TRANSID:foreignKeyId,...body }
      });
    }
  }
  for(const split of original)
    if(split.id&&!kept.has(split.id))
      requests.push({ method:"DELETE",url:recordPath(collection,split.id) });
  return requests;
}

export { sameAmount,splitDetailHtml,splitRowHtml,collectSplitData,splitDiffRequests };