/**
 * Presentation-layer resolver for transaction display types in investment accounts.
 *
 * Resolves the actual business activity (Buy, Sell, Asset Purchase, etc.) from
 * existing transaction relationships rather than the underlying cash transaction type.
 *
 * This module does NOT modify CHECKINGACCOUNT_V1.TRANSCODE or any database records.
 * It only determines how to DISPLAY transactions in the UI.
 */

/**
 * Resolve the display type for a transaction based on linked business activities.
 * 
 * @param {object} transaction - The transaction record
 * @param {object} options
 * @param {Map<string,object>} [options.linksByTransaction] - TRANSLINK records indexed by CHECKINGACCOUNTID
 * @param {Map<string,object>} [options.shareInfoByTransaction] - SHAREINFO records indexed by CHECKINGACCOUNTID
 * @param {Map<string,object>} options.stocks - STOCK records indexed by STOCKID
 * @param {Map<string,object>} options.assets - ASSETS records indexed by ASSETID
 * @returns {object} Display info with type, cssClass, context, and underlying type
 */
function resolveTransactionDisplay(transaction, {
  linksByTransaction = new Map(),
  shareInfoByTransaction = new Map(),
  stocks = new Map(),
  assets = new Map()
} = {}) {
  const transId = String(transaction.TRANSID);
  const links = linksByTransaction.get(transId) || [];
  const shareInfo = shareInfoByTransaction.get(transId);
  
  // Fallback to raw TRANSCODE if no links
  const fallback = () => {
    const code = transaction.TRANSCODE;
    const cssClass = code === "Deposit" ? "type-deposit" :
                     code === "Withdrawal" ? "type-withdrawal" :
                     code === "Transfer" ? "type-transfer" : "type-other";
    return {
      displayType: code,
      cssClass,
      context: null,
      underlyingType: code
    };
  };
  
  if (!links.length) {
    return fallback();
  }
  
  // Check for stock trades
  const stockLinks = links.filter(l => String(l.LINKTYPE).toLowerCase() === "stock");
  if (stockLinks.length > 0) {
    // Get the first stock link to identify the security
    const stockLink = stockLinks[0];
    const stock = stocks.get(String(stockLink.LINKRECORDID));
    const symbol = stock?.SYMBOL || stock?.STOCKNAME || "";
    
    // Determine Buy vs Sell from SHAREINFO
    if (shareInfo) {
      const sharesMoved = Number(shareInfo.SHARENUMBER);
      if (!Number.isFinite(sharesMoved)) return fallback();
      if (sharesMoved > 0) {
        return {
          displayType: "Buy",
          cssClass: "type-withdrawal", // Cash going out
          context: symbol ? `${symbol}` : null,
          underlyingType: transaction.TRANSCODE
        };
      } else if (sharesMoved < 0) {
        return {
          displayType: "Sell",
          cssClass: "type-deposit", // Cash coming in
          context: symbol ? `${symbol}` : null,
          underlyingType: transaction.TRANSCODE
        };
      } else {
        // sharesMoved === 0: corporate action, split, etc.
        return {
          displayType: "Stock Adjustment",
          cssClass: "type-other",
          context: symbol ? `${symbol}` : null,
          underlyingType: transaction.TRANSCODE
        };
      }
    } else {
      // No share info available - legacy or incomplete record
      // Use TRANSCODE as hint but mark it clearly
      const isWithdrawal = transaction.TRANSCODE === "Withdrawal";
      if (!isWithdrawal && transaction.TRANSCODE !== "Deposit") return fallback();
      return {
        displayType: isWithdrawal ? "Stock Purchase" : "Stock Sale",
        cssClass: isWithdrawal ? "type-withdrawal" : "type-deposit",
        context: symbol ? `${symbol} (no trade details)` : "No trade details",
        underlyingType: transaction.TRANSCODE
      };
    }
  }
  
  // Check for asset activities
  const assetLinks = links.filter(l => String(l.LINKTYPE).toLowerCase() === "asset");
  if (assetLinks.length > 0) {
    const assetLink = assetLinks[0];
    const asset = assets.get(String(assetLink.LINKRECORDID));
    const assetName = asset?.ASSETNAME || "";
    
    // Detect self-transfer revaluation (ACCOUNTID === TOACCOUNTID)
    const isSelfTransfer = transaction.TRANSCODE === "Transfer" &&
                           String(transaction.ACCOUNTID) === String(transaction.TOACCOUNTID);
    
    if (isSelfTransfer) {
      return {
        displayType: "Reval",
        cssClass: "type-other",
        context: assetName ? `${assetName}` : null,
        underlyingType: transaction.TRANSCODE
      };
    }
    
    // Determine activity type from TRANSCODE
    if (transaction.TRANSCODE === "Withdrawal") {
      return {
        displayType: "Acquire",
        cssClass: "type-withdrawal",
        context: assetName ? `${assetName}` : null,
        underlyingType: transaction.TRANSCODE
      };
    } else if (transaction.TRANSCODE === "Deposit") {
      return {
        displayType: "Dispose",
        cssClass: "type-deposit",
        context: assetName ? `${assetName}` : null,
        underlyingType: transaction.TRANSCODE
      };
    } else {
      // Transfer to another account (not self-transfer)
      return {
        displayType: "Transfer",
        cssClass: "type-transfer",
        context: assetName ? `${assetName}` : null,
        underlyingType: transaction.TRANSCODE
      };
    }
  }
  
  // Multiple link types: provide safe fallback
  if (links.length > 1) {
    return {
      displayType: "Linked Transaction",
      cssClass: "type-other",
      context: `${links.length} linked records`,
      underlyingType: transaction.TRANSCODE
    };
  }
  
  return fallback();
}

/**
 * Build lookup indexes for transaction display resolution.
 * 
 * @param {Array} transactionLinks - All TRANSLINK records
 * @param {Array} shareInfo - All SHAREINFO records
 * @param {Array} stocks - All STOCK records
 * @param {Array} assets - All ASSETS records
 * @returns {object} Indexes ready for resolveTransactionDisplay
 */
function buildTransactionDisplayIndexes(transactionLinks, shareInfo, stocks, assets) {
  const linksByTransaction = new Map();
  for (const link of transactionLinks) {
    const key = String(link.CHECKINGACCOUNTID);
    if (!linksByTransaction.has(key)) {
      linksByTransaction.set(key, []);
    }
    linksByTransaction.get(key).push(link);
  }
  
  const shareInfoByTransaction = new Map();
  for (const share of shareInfo) {
    shareInfoByTransaction.set(String(share.CHECKINGACCOUNTID), share);
  }
  
  const stocksById = new Map(stocks.map(s => [String(s.STOCKID), s]));
  const assetsById = new Map(assets.map(a => [String(a.ASSETID), a]));
  
  return {
    linksByTransaction,
    shareInfoByTransaction,
    stocks: stocksById,
    assets: assetsById
  };
}

export { resolveTransactionDisplay, buildTransactionDisplayIndexes };
