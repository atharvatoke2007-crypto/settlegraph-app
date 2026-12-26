# SettleGraph

A real-time group trip expense tracker and debt-simplification web app built with **React**, **Vite**, and **Firebase**.

**Live Demo:** [settlegraph-app.vercel.app](https://settlegraph-app.vercel.app)

---

## Key Features

- **Minimum-Transaction Debt Simplification:** Computes net balances across all trip expenses and uses a greedy two-pointer settlement algorithm to minimize the number of payments needed to settle the group.
- **Private Groups & Join Codes:** Trips are scoped to authenticated Google accounts (`memberUids`). Every trip generates a 6-character join code and direct invite link (`/?join=CODE`) so friends can join right after signing in.
- **Real-Time Sync:** Uses Firestore `onSnapshot` listeners so new expenses, edits, member changes, and settlements update live across devices without refreshing.
- **Custom Splits & Expense Categories:** Split any expense among all members or a custom subset, tag expenses across categories (Food, Stay, Transport, Activities, Shopping, Other), and view a visual category breakdown.
- **Multi-Currency Support:** Supports all browser-available ISO 4217 currencies via the `Intl` API with localized formatting.
- **Trip Head Admin Controls:** Trip creators can add/remove members, edit or delete expenses, and lock/unlock trips to freeze changes after returning home.
- **UPI Quick-Pay (INR Trips):** Save member UPI IDs inside INR trips to unlock one-tap `upi://pay` deep links with pre-filled amounts and trip notes, plus one-click UPI ID copy.
- **WhatsApp Summary & CSV Export:** Copy a cleanly formatted trip summary (total spend, category breakdown, settlements, and UPI IDs) for group chats or export the full expense ledger as CSV.

---

## How Debt Simplification Works

1. For each expense, the payer is credited the full amount and each participant in `splitAmong` is debited their share.
2. Members are split into **debtors** (negative net balance) and **creditors** (positive net balance), ignoring rounding dust (`< 0.01`).
3. A greedy two-pointer loop matches each debtor against the current creditor for `min(debt, credit)` until all balances clear—turning complex multi-way tabs into the fewest transfers needed.

---

## Tech Stack

- **Frontend:** React, Vite, JavaScript (`Intl.NumberFormat` / `Intl.supportedValuesOf`)
- **Backend & Security:** Firebase Authentication (Google Sign-In), Cloud Firestore (real-time listeners + member-scoped Security Rules)
- **Deployment:** Vercel (auto-deployed from GitHub)

---

## Run Locally

```bash
# 1. Clone the repository
git clone [https://github.com/atharvatoke2007-crypto/settlegraph-app.git](https://github.com/atharvatoke2007-crypto/settlegraph-app.git)
cd settlegraph-app

# 2. Install dependencies
npm install

# 3. Configure Firebase
# Add your Firebase web app config inside src/firebase.js
# Enable Google Sign-In and Cloud Firestore in Firebase Console

# 4. Start the development server
npm run dev
```

---

## Author

Built by **Atharva Toke**