# SpendWise India

SpendWise India is an envelope-budgeting web app that brings financial discipline to young earners and households. Each month you record the salary, set a limit per envelope (Groceries, Rent, Eating out…) and log every spend. The app shows what's left in each envelope, flags overspends, and charts month-on-month trends. It installs to the home screen on Android and iPhone and keeps working offline.

- **Hosting:** GitHub Pages (static files in this repo)
- **Accounts and data:** Firebase Authentication (email + password, password-reset emails) and Cloud Firestore
- **Sharing:** one person creates a household and gets a 6-character code; the other signs up and joins with it

## Files

| File | Purpose |
|---|---|
| `index.html`, `styles.css`, `app.js` | The app |
| `config.js` | Firebase web settings for your project |
| `firestore.rules` | Security rules: paste into Firebase → Firestore → Rules |
| `sw.js`, `manifest.webmanifest`, `icons/` | Home-screen install and offline support |

## Setup

1. Create a Firebase project. Enable **Authentication → Email/Password** and create a **Firestore** database (production mode).
2. Register a web app and put its `firebaseConfig` in `config.js`.
3. In **Firestore → Rules**, replace the contents with `firestore.rules` and click **Publish**.
4. Enable GitHub Pages: **Settings → Pages → Deploy from a branch → main / (root)**.

## Data model

```
users/{uid}                         { householdId, name, email }
invites/{code}                      { householdId }
households/{hid}                    { inviteCode, members[], memberNames{} }
households/{hid}/months/{YYYY-MM}   { salary, envelopes: [{id, name, limit}] }
households/{hid}/txns/{id}          { month, date, envelopeId, envelopeName, amount, note, by, at }
```

## Envelope suggestions from bank statements

Account → "Suggest limits from my bank statement" (also on the empty-month screen and in the envelope editor).
Add one or more statements (PDF, Excel or CSV; password-protected PDFs are supported). They are read on the phone with
pdf.js and SheetJS (in `vendor/`, Apache-2.0); nothing from the statement is uploaded. `statement.js` rebuilds the
transaction table, works out debits and credits from the running balance, spots the salary, sorts spends into
categories, and suggests a monthly limit for each. Self-transfers and big one-off payments are kept out of the limits.
Payee categories the user picks are remembered in localStorage on that phone only.

Fixed monthly payments (same amount around the same date, 5+ months) become their own envelopes: rent, maintenance,
loan EMIs, chits, gold schemes, SIPs. A chit paid to a different account in some months (or to a new account every month)
is still matched by amount and date. The user can correct each one's kind; the choice is remembered on that phone.

## Reserve, month-end review, downloads (Nov 2026)

- **Reserve**: each month, salary + money in − spends − savings ± bank matches. What's left carries into Reserve.
  "Set bank balance" anchors it to the real balance (counted from the first month); later "Match with bank" records the difference.
  Using Reserve (invest / spend / prepay a loan) needs the partner's approval; solo users give a reason, and spending also uses an override.
  Spends paid from Reserve are marked `fromReserve` and don't count against the envelope's monthly limit.
  Money in, bank matches and loan prepayments are stored in `txns` with a `kind` field and kept apart from envelope spends.
- **Month-end review**: re-sorts each spend by its description and payee (statement.js keyword engine), flags spends logged in the
  wrong envelope, and suggests next month's limits and new envelopes; one tap fills the envelope editor.
- **Downloads**: Excel (SheetJS) and PDF (jsPDF + autotable, in `vendor/`), made on the phone.
- **Net worth** (Reserve + savings at amount invested − loans owed), **tax tracker** (Income-tax Act 2025: Sections 123, 124(3), 126;
  old regime only), **streaks and badges**.
- **Where the income goes** (home screen): loans & EMIs, rent & other fixed, savings and everyday spending as % of income.
  Savings below the agreed goal (Account → Rules, default 40%) turns red. Changing the goal needs the partner's approval;
  solo, lowering it waits until next month.
- **Download a month**: "Download <month>" on the month screen. On phones the file is made first, then "Save or share the file"
  opens the share sheet (phones only allow it straight after a tap).
- **Month review engine** (Dec 2026): each spend is read by its description, payee and override reason and sorted into
  regular / trip-or-occasion / yearly-or-one-time. Only regular spends set next month's limits. A trip's own envelope, and
  spends naming it elsewhere (typo-tolerant), are not carried forward. Envelopes named like RDs, gold schemes or chits are
  suggested as savings. Trips/occasions and yearly payments get savings suggestions (total ÷ 12) unless one already exists.
- **Savings-goal engine** (Dec 2026): only chits, RDs, gold, MFs and NPS count towards the agreed goal (% of each month's income;
  earlier Reserve never counts). The month review starts from the goal: put unallocated money into savings, then suggested
  cuts (wants down to ~75% of real spend, needs down to real spend; fixed payments never cut), then what's still short.
  Plan editor warns below the goal (never blocks). Home shows "On track for X%" and "Safe to spend today"; overrides that
  break the goal mark the month red. "Create envelopes based on past transactions" reads every month logged so far.
