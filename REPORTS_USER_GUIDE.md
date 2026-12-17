# PocketMMEX Reports — User Guide

## Getting Started

1. Open PocketMMEX in your browser
2. Click the **Reports** tab in the left sidebar (under "Money")
3. The **Summary** report loads by default, showing:
   - Total Income and Expenses for the current month
   - Net Cash Flow
   - Transaction count
   - Monthly Income vs Expenses chart

## Available Reports

### Summary (Default)
Overview of income, expenses and cash flow for the selected period.

**Use when**: You want a quick snapshot of your financial activity.

### Income vs Expenses
Compare income and expenses over time with a monthly breakdown.

**Use when**: You want to see the relationship between what you earn and what you spend.

**Features**:
- Monthly bar chart (Income vs Expenses)
- Monthly detail table with Net column
- Excludes transfers and investment-linked transactions

### Cash Flow
Track cash movements including transfers between accounts.

**Use when**: You want to understand the flow of money in and out of your accounts.

**Features**:
- Shows transfers separately (not as income/expense)
- In "All Accounts" view: internal transfers cancel in net flow
- In single account view: shows transfer direction relative to that account
- Monthly breakdown table

### Expenses by Category
Breakdown of expenses by category with a donut chart.

**Use when**: You want to see where your money is going.

**Features**:
- Donut chart showing top 10 categories + "Other"
- Detailed table with percentages
- Handles split transactions correctly (uses split-level categories)
- Category filter available

### Income by Category
Breakdown of income by category.

**Use when**: You want to see the sources of your income.

**Features**:
- Same as Expenses by Category but for deposits
- Category filter available

### Account Summary
Balance and activity summary for all accounts.

**Use when**: You want to see the current state of all your accounts.

**Features**:
- Shows balance in original currency AND base currency
- Period income and expense per account
- Counts distinct currencies
- Total balance across all accounts in base currency

## Using Filters

All reports support shared filters:

### Date Range
- **From**: Start date (inclusive)
- **Through**: End date (inclusive)
- Default: Current month (1st to last day)
- Clear both fields to see all time

### Account
- Select a specific account to filter
- Leave as "All accounts" to see everything
- Some reports show different behavior based on account selection:
  - **Cash Flow**: Shows transfer direction relative to selected account
  - **Account Summary**: Shows all accounts regardless of filter

### Category
- Only available for category reports (Expenses/Income by Category)
- Filters to show only that category
- For split transactions: only matching split amounts are included

### Clear Filters
Click "Clear filters" to reset all filters to default.

## Understanding the Results

### KPI Cards
The colored cards at the top show key metrics:
- **Green (in)**: Income, positive values
- **Red (out)**: Expenses, negative values
- **Neutral**: Counts, balances

### Charts
Hover over chart elements to see exact values in tooltips.

**Bar Charts**: Compare values across months  
**Donut Charts**: See category proportions  
**Line Charts**: Track trends over time

### Tables
Detailed breakdowns with exact numbers. Numeric columns are right-aligned for easy comparison.

### Notes
The gray box at the bottom explains:
- What's included/excluded
- Any data quality issues (missing conversion rates, etc.)
- Current filter settings

## Currency Handling

### Multi-Currency Support
- Each account has its own currency
- Reports convert to base currency using current exchange rates
- Account Summary shows both original and base currency balances

### Exchange Rates
- Uses static BASECONVRATE from your currency settings
- Set in Currencies tab
- To change base currency: use MMEX desktop (see Currencies tab for details)

### Missing Conversion Rates
If a transaction can't be converted (no rate set), it's excluded and counted in the notes.

## CSV Export

Click "Export CSV" to download the current report as a CSV file.

**Features**:
- Includes all table data
- Formula injection protection (values starting with `=`, `+`, `-`, `@` are escaped)
- Filename includes report ID and date range
- Opens in Excel, Google Sheets, or any spreadsheet application

**Example filename**: `income-expenses-2024-01-01-2024-01-31.csv`

## Tips and Best Practices

### 1. Use Date Ranges Wisely
- For monthly reports: set From/Through to the month
- For quarterly: use first/last day of quarter
- For year-to-date: set From to Jan 1st, leave Through empty

### 2. Understanding Transfers
- Transfers are NOT income or expenses
- They're shown separately in Cash Flow report
- In "All Accounts" view, internal transfers cancel out
- In single account view, transfers show as incoming/outgoing

### 3. Split Transactions
- If a transaction has splits, reports use split-level amounts
- Category filters apply to individual splits
- No double-counting of parent + split amounts

### 4. Investment Transactions
- Linked to assets/stocks via TRANSLINK_V1
- Excluded from Income/Expense by default
- Shown in Account Summary and Cash Flow
- To include them: would need code modification

### 5. Void and Deleted Transactions
- Always excluded from reports
- Void: STATUS = "V"
- Deleted: DELETEDTIME is set
- Future-dated: TRANSDATE > today

## Troubleshooting

### "No base currency set"
**Solution**: Go to Currencies tab and set a base currency, or use MMEX desktop.

### "Missing conversion rate"
**Solution**: Check that all account currencies have BASECONVRATE set in Currencies tab.

### Numbers don't match Account Balances
**Possible reasons**:
- Reports exclude void/deleted/future transactions
- Account balances include all transactions through today
- Reports use date range filters
- Investment transactions may be excluded

### Charts look wrong
**Possible reasons**:
- Browser zoom level
- Very large numbers (check axis labels)
- Missing data points

### CSV won't open
**Solution**: Make sure you're opening it in a spreadsheet application, not a text editor.

## Keyboard Shortcuts

None specific to Reports yet — use standard browser navigation.

## Mobile Usage

The Reports view is fully responsive:
- Report list becomes horizontal tabs
- Filters stack vertically
- Charts scale to fit screen
- Tables scroll horizontally if needed

## Privacy

- All calculations run in your browser
- No financial data is sent to any server
- Analytics only record which report you viewed (not filters or results)
- Data stays in your PocketBase instance

## Future Enhancements

Planned but not yet implemented:
- Budget comparison reports
- Custom date presets
- Report scheduling
- PDF export
- Drill-down from charts to transactions
- Report saving/sharing

## Support

For issues or questions:
1. Check the Notes section at the bottom of each report
2. Review the data in Transactions and Accounts tabs
3. Check Currencies tab for conversion rates
4. Consult PocketMMEX documentation

---

**Version**: 1.0 (Reports v1, release `20261217-reports-v1`)  
**Last Updated**: 2026-12-17  

### Release Notes

- Deployment status: prepared and browser-verified on a local staging instance;
  production deployment pending approval (see `RELEASE_READINESS.md`).
- **Feature flag**: administrators can disable Reports without touching data by setting
  `FEATURE_FLAGS.reports = false` in `src/core.mjs` and redeploying (hides the nav item
  and blocks the view; rollback = flip the flag back).
- **Known limitations**: Account Summary balances are current (not as-of the Through
  date); category filters hide uncategorized transactions (the Uncategorized KPI shows
  0.00 while filtered); investment transactions are always excluded from income/expense
  category reports; currency conversion uses the static BASECONVRATE.
- **Analytics**: only `report_viewed` and `report_exported` events are sent, each with
  the report ID only — never amounts, filters, or account/category/payee names.