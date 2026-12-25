import { useState, useEffect, useMemo } from "react";
import { signInWithPopup, signOut, onAuthStateChanged } from "firebase/auth";
import {
  collection,
  addDoc,
  getDocs,
  query,
  orderBy
} from "firebase/firestore";
import { auth, googleProvider, db } from "./firebase";

// Loads every ISO 4217 currency supported by the browser
function getAllCurrencies() {
  const codes =
    typeof Intl.supportedValuesOf === "function"
      ? Intl.supportedValuesOf("currency")
      : ["INR", "USD", "EUR", "GBP", "JPY", "AED", "AUD", "CAD", "SGD"];

  const displayNames =
    typeof Intl.DisplayNames === "function"
      ? new Intl.DisplayNames(["en"], { type: "currency" })
      : null;

  return codes.map((code) => ({
    code,
    name: displayNames ? displayNames.of(code) : code
  }));
}

// Formats any amount in the trip's selected currency
function formatMoney(amount, currencyCode = "INR") {
  const value = Number(amount || 0);
  try {
    return new Intl.NumberFormat("en", {
      style: "currency",
      currency: currencyCode,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(value);
  } catch {
    return `${currencyCode} ${value.toFixed(2)}`;
  }
}

// Greedy debt simplification: minimizes the number of transactions
function simplifyDebts(members, expenses) {
  const balances = {};
  members.forEach((m) => (balances[m] = 0));

  expenses.forEach((exp) => {
    const amount = Number(exp.amount);
    if (!amount || !exp.paidBy) return;

    const splitAmong =
      exp.splitAmong && exp.splitAmong.length > 0 ? exp.splitAmong : members;
    const share = amount / splitAmong.length;

    balances[exp.paidBy] = (balances[exp.paidBy] || 0) + amount;
    splitAmong.forEach((person) => {
      balances[person] = (balances[person] || 0) - share;
    });
  });

  const debtors = [];
  const creditors = [];

  Object.entries(balances).forEach(([person, bal]) => {
    const rounded = Math.round(bal * 100) / 100;
    if (rounded < -0.01) debtors.push({ person, amount: -rounded });
    else if (rounded > 0.01) creditors.push({ person, amount: rounded });
  });

  const settlements = [];
  let i = 0;
  let j = 0;

  while (i < debtors.length && j < creditors.length) {
    const debtor = debtors[i];
    const creditor = creditors[j];
    const settled = Math.min(debtor.amount, creditor.amount);

    settlements.push({
      from: debtor.person,
      to: creditor.person,
      amount: Math.round(settled * 100) / 100
    });

    debtor.amount -= settled;
    creditor.amount -= settled;

    if (debtor.amount < 0.01) i++;
    if (creditor.amount < 0.01) j++;
  }

  return { balances, settlements };
}

function App() {
  const allCurrencies = useMemo(() => getAllCurrencies(), []);

  const [user, setUser] = useState(null);
  const [trips, setTrips] = useState([]);
  const [selectedTrip, setSelectedTrip] = useState(null);
  const [expenses, setExpenses] = useState([]);

  // Trip form state
  const [tripName, setTripName] = useState("");
  const [tripCurrency, setTripCurrency] = useState("INR");
  const [membersInput, setMembersInput] = useState("");

  // Expense form state
  const [expTitle, setExpTitle] = useState("");
  const [expAmount, setExpAmount] = useState("");
  const [expPaidBy, setExpPaidBy] = useState("");

  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      if (currentUser) {
        loadTrips();
      } else {
        setTrips([]);
        setSelectedTrip(null);
      }
    });
    return () => unsubscribe();
  }, []);

  const handleLogin = async () => {
    try {
      await signInWithPopup(auth, googleProvider);
      setStatus("");
    } catch (err) {
      setStatus("Login error: " + err.message);
    }
  };

  const handleLogout = async () => {
    await signOut(auth);
    setStatus("Signed out.");
  };

  const loadTrips = async () => {
    try {
      const q = query(collection(db, "trips"), orderBy("createdAt", "desc"));
      const snapshot = await getDocs(q);
      const data = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
      setTrips(data);
    } catch (err) {
      setStatus("Could not load trips: " + err.message);
    }
  };

  const loadExpenses = async (tripId) => {
    try {
      const q = query(
        collection(db, "trips", tripId, "expenses"),
        orderBy("createdAt", "desc")
      );
      const snapshot = await getDocs(q);
      const data = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
      setExpenses(data);
    } catch (err) {
      setStatus("Could not load expenses: " + err.message);
    }
  };

  const openTrip = (trip) => {
    setSelectedTrip(trip);
    setExpPaidBy(trip.members?.[0] || "");
    setStatus("");
    loadExpenses(trip.id);
  };

  const handleCreateTrip = async (e) => {
    e.preventDefault();
    if (!tripName.trim()) return;

    setLoading(true);
    try {
      const extraMembers = membersInput
        .split(",")
        .map((m) => m.trim())
        .filter(Boolean);

      const allMembers = [user.displayName || user.email, ...extraMembers];

      await addDoc(collection(db, "trips"), {
        name: tripName.trim(),
        currency: tripCurrency,
        tripHeadEmail: user.email,
        tripHeadName: user.displayName || user.email,
        members: allMembers,
        createdAt: new Date().toISOString()
      });

      setTripName("");
      setMembersInput("");
      setStatus("Trip created!");
      loadTrips();
    } catch (err) {
      setStatus("Error creating trip: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleAddExpense = async (e) => {
    e.preventDefault();
    const numericAmount = parseFloat(expAmount);
    if (!expTitle.trim() || isNaN(numericAmount) || numericAmount <= 0) return;

    setLoading(true);
    try {
      await addDoc(collection(db, "trips", selectedTrip.id, "expenses"), {
        title: expTitle.trim(),
        amount: numericAmount,
        paidBy: expPaidBy || selectedTrip.members[0],
        splitAmong: selectedTrip.members,
        createdBy: user.email,
        createdAt: new Date().toISOString()
      });

      setExpTitle("");
      setExpAmount("");
      setStatus("Expense added!");
      loadExpenses(selectedTrip.id);
    } catch (err) {
      setStatus("Error adding expense: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleSettleUp = async (settlement) => {
    const activeCurrency = selectedTrip?.currency || "INR";
    try {
      await addDoc(collection(db, "trips", selectedTrip.id, "expenses"), {
        title: `Settlement: ${settlement.from} → ${settlement.to}`,
        amount: settlement.amount,
        paidBy: settlement.from,
        splitAmong: [settlement.to],
        isSettlement: true,
        createdBy: user.email,
        createdAt: new Date().toISOString()
      });
      setStatus(
        `Settled ${formatMoney(settlement.amount, activeCurrency)} between ${settlement.from} and ${settlement.to}!`
      );
      loadExpenses(selectedTrip.id);
    } catch (err) {
      setStatus("Error settling up: " + err.message);
    }
  };

  const styles = {
    page: {
      minHeight: "100vh",
      backgroundColor: "#0f172a",
      color: "#f8fafc",
      fontFamily: "system-ui, -apple-system, sans-serif",
      padding: "2rem 1rem"
    },
    container: {
      maxWidth: "720px",
      margin: "0 auto"
    },
    card: {
      backgroundColor: "#1e293b",
      border: "1px solid #334155",
      borderRadius: "12px",
      padding: "1.5rem",
      marginBottom: "1.5rem"
    },
    buttonPrimary: {
      backgroundColor: "#10b981",
      color: "#0f172a",
      border: "none",
      borderRadius: "8px",
      padding: "10px 18px",
      fontWeight: "600",
      cursor: "pointer"
    },
    buttonSecondary: {
      backgroundColor: "#334155",
      color: "#f8fafc",
      border: "1px solid #475569",
      borderRadius: "8px",
      padding: "8px 14px",
      fontWeight: "500",
      cursor: "pointer"
    },
    input: {
      width: "100%",
      padding: "10px 12px",
      borderRadius: "8px",
      border: "1px solid #475569",
      backgroundColor: "#0f172a",
      color: "#f8fafc",
      marginTop: "6px",
      marginBottom: "14px",
      boxSizing: "border-box"
    },
    tripItem: {
      backgroundColor: "#0f172a",
      border: "1px solid #334155",
      borderRadius: "8px",
      padding: "1rem",
      marginBottom: "0.75rem",
      cursor: "pointer",
      textAlign: "left",
      width: "100%",
      color: "#f8fafc"
    },
    rowItem: {
      backgroundColor: "#0f172a",
      border: "1px solid #334155",
      borderRadius: "8px",
      padding: "0.85rem 1rem",
      marginBottom: "0.6rem",
      display: "flex",
      justifyContent: "space-between",
      alignItems: "center"
    }
  };

  const activeCurrency = selectedTrip?.currency || "INR";

  const { settlements } = selectedTrip
    ? simplifyDebts(selectedTrip.members || [], expenses)
    : { settlements: [] };

  const totalSpent = expenses
    .filter((e) => !e.isSettlement)
    .reduce((sum, e) => sum + Number(e.amount || 0), 0);

  return (
    <div style={styles.page}>
      <div style={styles.container}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: "1.5rem"
          }}
        >
          <div>
            <h1 style={{ margin: 0, fontSize: "2rem" }}>SettleGraph</h1>
            <p style={{ margin: "4px 0 0", color: "#94a3b8" }}>
              Group trip expenses &amp; debt simplification
            </p>
          </div>
          {user && (
            <button onClick={handleLogout} style={styles.buttonSecondary}>
              Sign out
            </button>
          )}
        </div>

        {!user ? (
          <div style={{ ...styles.card, textAlign: "center", padding: "3rem 1.5rem" }}>
            <h2 style={{ marginTop: 0 }}>Welcome to SettleGraph</h2>
            <p style={{ color: "#94a3b8", marginBottom: "1.5rem" }}>
              Sign in with Google to create trips and manage shared expenses.
            </p>
            <button onClick={handleLogin} style={styles.buttonPrimary}>
              Sign in with Google
            </button>
          </div>
        ) : !selectedTrip ? (
          <>
            <div style={styles.card}>
              <p style={{ margin: "0 0 1rem", color: "#cbd5e1" }}>
                Signed in as <strong>{user.displayName}</strong> ({user.email})
              </p>

              <h3 style={{ marginTop: 0 }}>Create a New Trip</h3>
              <form onSubmit={handleCreateTrip}>
                <label style={{ fontSize: "0.9rem", color: "#cbd5e1" }}>
                  Trip Name
                  <input
                    type="text"
                    placeholder="e.g., Kasol - Manali Trip"
                    value={tripName}
                    onChange={(e) => setTripName(e.target.value)}
                    style={styles.input}
                    required
                  />
                </label>

                <label style={{ fontSize: "0.9rem", color: "#cbd5e1" }}>
                  Currency ({allCurrencies.length} supported)
                  <select
                    value={tripCurrency}
                    onChange={(e) => setTripCurrency(e.target.value)}
                    style={styles.input}
                  >
                    {allCurrencies.map(({ code, name }) => (
                      <option key={code} value={code}>
                        {code} — {name}
                      </option>
                    ))}
                  </select>
                </label>

                <label style={{ fontSize: "0.9rem", color: "#cbd5e1" }}>
                  Other Members (comma separated)
                  <input
                    type="text"
                    placeholder="e.g., Suyog, Aniket, Hriday"
                    value={membersInput}
                    onChange={(e) => setMembersInput(e.target.value)}
                    style={styles.input}
                  />
                </label>

                <button type="submit" disabled={loading} style={styles.buttonPrimary}>
                  {loading ? "Creating..." : "Create Trip"}
                </button>
              </form>

              {status && (
                <p style={{ marginTop: "12px", color: "#34d399", marginBottom: 0 }}>
                  {status}
                </p>
              )}
            </div>

            <div style={styles.card}>
              <h3 style={{ marginTop: 0 }}>Your Trips ({trips.length})</h3>
              <p style={{ fontSize: "0.85rem", color: "#94a3b8", marginTop: 0 }}>
                Click a trip to add expenses and view simplified debts.
              </p>
              {trips.length === 0 ? (
                <p style={{ color: "#94a3b8", marginBottom: 0 }}>
                  No trips yet. Create your first trip above!
                </p>
              ) : (
                trips.map((trip) => (
                  <button
                    key={trip.id}
                    onClick={() => openTrip(trip)}
                    style={styles.tripItem}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center"
                      }}
                    >
                      <strong style={{ fontSize: "1.1rem" }}>
                        {trip.name}{" "}
                        <span style={{ fontSize: "0.8rem", color: "#94a3b8" }}>
                          ({trip.currency || "INR"})
                        </span>
                      </strong>
                      <span style={{ fontSize: "0.8rem", color: "#34d399" }}>
                        Trip Head: {trip.tripHeadName}
                      </span>
                    </div>
                    <p style={{ margin: "6px 0 0", fontSize: "0.9rem", color: "#94a3b8" }}>
                      Members: {trip.members?.join(", ")}
                    </p>
                  </button>
                ))
              )}
            </div>
          </>
        ) : (
          <>
            <button
              onClick={() => {
                setSelectedTrip(null);
                setStatus("");
              }}
              style={{ ...styles.buttonSecondary, marginBottom: "1rem" }}
            >
              ← Back to Trips
            </button>

            <div style={styles.card}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center"
                }}
              >
                <h2 style={{ margin: 0 }}>
                  {selectedTrip.name}{" "}
                  <span style={{ fontSize: "0.95rem", color: "#94a3b8" }}>
                    ({activeCurrency})
                  </span>
                </h2>
                <span style={{ color: "#34d399", fontWeight: "600" }}>
                  Total Spent: {formatMoney(totalSpent, activeCurrency)}
                </span>
              </div>
              <p style={{ margin: "6px 0 0", color: "#94a3b8", fontSize: "0.9rem" }}>
                Members: {selectedTrip.members?.join(", ")}
              </p>
            </div>

            <div style={styles.card}>
              <h3 style={{ marginTop: 0 }}>Add an Expense</h3>
              <form onSubmit={handleAddExpense}>
                <label style={{ fontSize: "0.9rem", color: "#cbd5e1" }}>
                  Description
                  <input
                    type="text"
                    placeholder="e.g., Hotel booking, Lunch, Cab"
                    value={expTitle}
                    onChange={(e) => setExpTitle(e.target.value)}
                    style={styles.input}
                    required
                  />
                </label>

                <label style={{ fontSize: "0.9rem", color: "#cbd5e1" }}>
                  Amount ({activeCurrency})
                  <input
                    type="number"
                    step="0.01"
                    placeholder="e.g., 1500"
                    value={expAmount}
                    onChange={(e) => setExpAmount(e.target.value)}
                    style={styles.input}
                    required
                  />
                </label>

                <label style={{ fontSize: "0.9rem", color: "#cbd5e1" }}>
                  Paid By
                  <select
                    value={expPaidBy}
                    onChange={(e) => setExpPaidBy(e.target.value)}
                    style={styles.input}
                  >
                    {selectedTrip.members?.map((member) => (
                      <option key={member} value={member}>
                        {member}
                      </option>
                    ))}
                  </select>
                </label>

                <button type="submit" disabled={loading} style={styles.buttonPrimary}>
                  {loading ? "Saving..." : "Add Expense (Split Equally)"}
                </button>
              </form>

              {status && (
                <p style={{ marginTop: "12px", color: "#34d399", marginBottom: 0 }}>
                  {status}
                </p>
              )}
            </div>

            <div style={styles.card}>
              <h3 style={{ marginTop: 0 }}>Simplified Settlements</h3>
              {settlements.length === 0 ? (
                <p style={{ color: "#34d399", marginBottom: 0 }}>
                  Everyone is settled up!
                </p>
              ) : (
                settlements.map((s, idx) => (
                  <div key={idx} style={styles.rowItem}>
                    <span>
                      <strong>{s.from}</strong> owes <strong>{s.to}</strong>{" "}
                      <span style={{ color: "#34d399", fontWeight: "600" }}>
                        {formatMoney(s.amount, activeCurrency)}
                      </span>
                    </span>
                    <button
                      onClick={() => handleSettleUp(s)}
                      style={styles.buttonSecondary}
                    >
                      Mark Settled
                    </button>
                  </div>
                ))
              )}
            </div>

            <div style={styles.card}>
              <h3 style={{ marginTop: 0 }}>Expense History ({expenses.length})</h3>
              {expenses.length === 0 ? (
                <p style={{ color: "#94a3b8", marginBottom: 0 }}>
                  No expenses yet. Add your first expense above!
                </p>
              ) : (
                expenses.map((exp) => (
                  <div key={exp.id} style={styles.rowItem}>
                    <div>
                      <strong>{exp.title}</strong>
                      <div style={{ fontSize: "0.85rem", color: "#94a3b8" }}>
                        Paid by {exp.paidBy}
                      </div>
                    </div>
                    <strong style={{ color: exp.isSettlement ? "#34d399" : "#f8fafc" }}>
                      {formatMoney(exp.amount, activeCurrency)}
                    </strong>
                  </div>
                ))
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default App;