/**
 * Category hierarchy utilities for PocketMMEX.
 *
 * MMEX uses a parent:child category model where CATEGORY_V1.PARENTID references
 * the parent category's CATEGID (-1 for top-level). This module provides helpers
 * to build hierarchical display names and option lists that show the full path.
 */

import { esc } from "./core.mjs";

/**
 * Build a map of CATEGID -> category for quick parent lookup.
 * @param {Array<object>} categories
 * @returns {Map<string, object>}
 */
function categoryIndex(categories) {
  return new Map(categories.map(c => [String(c.CATEGID), c]));
}

/**
 * Get the full hierarchical path for a category (e.g., "Bills > Electricity").
 * @param {number|string} categoryId
 * @param {Map<string, object>} categoryIndex - From categoryIndex()
 * @param {string} separator - Path separator (default " > ")
 * @returns {string}
 */
function categoryPath(categoryId, categoryIndex, separator = " > ") {
  const id = String(categoryId);
  const category = categoryIndex.get(id);
  if (!category) return "";
  
  const parts = [category.CATEGNAME];
  let current = category;
  let depth = 0;
  const maxDepth = 10; // Prevent infinite loops from circular references
  
  while (Number(current.PARENTID) > 0 && depth < maxDepth) {
    current = categoryIndex.get(String(current.PARENTID));
    if (!current) break;
    parts.unshift(current.CATEGNAME);
    depth++;
  }
  
  return parts.join(separator);
}

/**
 * Build sorted option list for category dropdowns with hierarchical display.
 * Top-level categories come first, then their children indented.
 * @param {Array<object>} categories - All categories
 * @param {object} options
 * @param {string} [options.emptyLabel] - Label for empty option (not included)
 * @param {string} [options.emptyValue] - Value for empty option (not included)
 * @param {boolean} [options.includeInactive] - Include inactive categories (default false)
 * @param {boolean} [options.showId] - Append ID to display (default false)
 * @returns {Array<{value: string, label: string, raw: object}>}
 */
function categoryOptions(categories, { includeInactive = false, showId = false } = {}) {
  const index = categoryIndex(categories);
  const result = [];
  
  // Filter active categories if needed
  const active = includeInactive 
    ? categories 
    : categories.filter(c => Number(c.ACTIVE) !== 0);
  
  // Sort: top-level first (by name), then children grouped by parent
  const topLevel = active
    .filter(c => Number(c.PARENTID) <= 0)
    .sort((a, b) => String(a.CATEGNAME).localeCompare(String(b.CATEGNAME)));
  
  const byParent = new Map();
  for (const cat of active) {
    const parentId = Number(cat.PARENTID) > 0 ? String(cat.PARENTID) : "0";
    if (!byParent.has(parentId)) byParent.set(parentId, []);
    byParent.get(parentId).push(cat);
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => String(a.CATEGNAME).localeCompare(String(b.CATEGNAME)));
  }
  
  // Build recursive list
  function addCategory(cat, depth) {
    const id = String(cat.CATEGID);
    const path = categoryPath(cat.CATEGID, index);
    const indent = "　".repeat(depth); // Full-width spaces for visual indent
    const label = depth > 0 ? `${indent}└ ${path}` : path;
    const displayLabel = showId ? `${label} (${id})` : label;
    
    result.push({
      value: id,
      label: displayLabel,
      raw: cat
    });
    
    // Add children
    const children = byParent.get(id) || [];
    for (const child of children) {
      addCategory(child, depth + 1);
    }
  }
  
  for (const cat of topLevel) {
    addCategory(cat, 0);
  }
  
  return result;
}

/**
 * Render category options as HTML <option> elements.
 * @param {Array<object>} categories
 * @param {string} selectedValue - Currently selected CATEGID
 * @param {object} options - Passed to categoryOptions()
 * @returns {string} HTML for all <option> elements
 */
function categoryOptionHtml(categories, selectedValue = "", options = {}) {
  const opts = categoryOptions(categories, options);
  const selected = String(selectedValue || "");
  
  return opts.map(opt => 
    `<option value="${esc(opt.value)}"${opt.value === selected ? " selected" : ""}>${esc(opt.label)}</option>`
  ).join("");
}

/**
 * Fill a select element with hierarchical category options.
 * @param {string} selectId - DOM element ID
 * @param {Array<object>} categories - All categories
 * @param {object} config
 * @param {string} config.emptyLabel - Label for empty option
 * @param {string} [config.emptyValue] - Value for empty option (default "")
 * @param {boolean} [config.includeInactive] - Include inactive categories
 * @param {boolean} [config.showId] - Show category IDs
 */
function populateCategorySelect(selectId, categories, { emptyLabel, emptyValue = "", includeInactive = false, showId = false } = {}) {
  const select = document.getElementById(selectId);
  if (!select) return;
  
  const selected = select.value;
  const opts = categoryOptions(categories, { includeInactive, showId });
  
  let html = `<option value="${esc(emptyValue)}">${esc(emptyLabel)}</option>`;
  html += opts.map(opt => 
    `<option value="${esc(opt.value)}">${esc(opt.label)}</option>`
  ).join("");
  
  select.innerHTML = html;
  
  // Preserve selection if still valid
  if (selected && [...select.options].some(o => o.value === selected)) {
    select.value = selected;
  }
}

/**
 * Get display name for a category (hierarchical path).
 * @param {number|string} categoryId
 * @param {Array<object>} categories - All categories
 * @param {string} [fallback] - Fallback text if category not found
 * @returns {string}
 */
function categoryName(categoryId, categories, fallback = "") {
  const index = categoryIndex(categories);
  const path = categoryPath(categoryId, index);
  return path || fallback || String(categoryId ?? "");
}

export {
  categoryIndex,
  categoryPath,
  categoryOptions,
  categoryOptionHtml,
  populateCategorySelect,
  categoryName
};