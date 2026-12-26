import { useState, useEffect, useMemo } from "react";
import { signInWithPopup, signOut, onAuthStateChanged } from "firebase/auth";
import {
  collection,
  addDoc,
  getDocs,
  query,
  where,
  orderBy,
  doc,
  updateDoc,
  deleteDoc,
  arrayUnion,
  onSnapshot
} from "firebase/firestore";
import { auth, googleProvider, db } from "./firebase";

const CATEGORIES = [
  { id: "Food", label: "Food", icon: "🍽️" },
  { id: "Stay", label: "Stay", icon: "🏨" },
  { id: "Transport", label: "Transport", icon: "🚕" },
  { id: "Activities", label: "Activities", icon: "🎟️" },
  { id: "Shopping", label: "Shopping", icon: "🛍️" },
  { id: "Other", label: "Other", icon: "📦" }
];

function getCategoryMeta(catId) {
  return CATEGORIES.find((c) => c.id === catId) || CATEGORIES[CATEGORIES.length - 1];
}

function escapeCsv(value) {
  const str = String(value ?? "");
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

// Builds a standard UPI deep link for INR settlements
function buildUpiLink(upiId, payeeName, amount, note) {
  const pa = encodeURIComponent(upiId.trim());
  const pn = encodeURIComponent(payeeName.trim());
  const am = Number(amount || 0).toFixed(2);
  const tn = encodeURIComponent(note.trim().slice(0, 50));
  return `upi://pay?pa=${pa}&pn=${pn}&am=${am}&cu=INR&tn=${tn}`;
}

// Generates a 6-character uppercase join code (avoids confusing 0/O and 1/I)
function generateJoinCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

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

function toggleMemberInList(list, member) {
  return list.includes(member)
    ? list.filter((m) => m !== member)
    : [...list, member];
}

function App() {
  const allCurrencies = useMemo(() => getAllCurrencies(), []);

  const [user, setUser] = useState(null);
  const [trips, setTrips] = useState([]);
  const [selectedTrip, setSelectedTrip] = useState(null);
  const [expenses, setExpenses] = useState([]);

  // Join trip state (auto-fills if opened via ?join=CODE link)
  const [joinCodeInput, setJoinCodeInput] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return (params.get("join") || "").trim().toUpperCase();
  });

  // Trip form state
  const [tripName, setTripName] = useState("");
  const [tripCurrency, setTripCurrency] = useState("INR");
  const [membersInput, setMembersInput] = useState("");

  // Expense form state
  const [expTitle, setExpTitle] = useState("");
  const [expAmount, setExpAmount] = useState("");
  const [expPaidBy, setExpPaidBy] = useState("");
  const [expCategory, setExpCategory] = useState("Food");
  const [expSplitAmong, setExpSplitAmong] = useState([]);

  // Trip Head controls state
  const [newMemberName, setNewMemberName] = useState("");
  const [editingExpenseId, setEditingExpenseId] = useState(null);
  const [editTitle, setEditTitle] = useState("");
  const [editAmount, setEditAmount] = useState("");
  const [editPaidBy, setEditPaidBy] = useState("");
  const [editCategory, setEditCategory] = useState("Other");
  const [editSplitAmong, setEditSplitAmong] = useState([]);

  // UPI Quick-Pay state (for INR trips)
  const [showUpiEditor, setShowUpiEditor] = useState(false);
  const [upiDrafts, setUpiDrafts] = useState({});

  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      if (currentUser) {
        loadTrips(currentUser);
      } else {
        setTrips([]);
        setSelectedTrip(null);
        setExpenses([]);
      }
    });
    return () => unsubscribe();
  }, []);

  // Real-time sync for the currently open trip and its expenses
  useEffect(() => {
    if (!selectedTrip?.id) {
      setExpenses([]);
      return;
    }

    const tripId = selectedTrip.id;

    const unsubTrip = onSnapshot(
      doc(db, "trips", tripId),
      (docSnap) => {
        if (docSnap.exists()) {
          const liveTrip = { id: docSnap.id, ...docSnap.data() };
          setSelectedTrip(liveTrip);
          setTrips((prev) =>
            prev.map((t) => (t.id === liveTrip.id ? liveTrip : t))
          );
        }
      },
      (err) => setStatus("Live trip sync error: " + err.message)
    );

    const expensesQuery = query(
      collection(db, "trips", tripId, "expenses"),
      orderBy("createdAt", "desc")
    );

    const unsubExpenses = onSnapshot(
      expensesQuery,
      (snapshot) => {
        const data = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
        setExpenses(data);
      },
      (err) => setStatus("Could not sync expenses: " + err.message)
    );

    return () => {
      unsubTrip();
      unsubExpenses();
    };
  }, [selectedTrip?.id]);

  // Keep Paid By and Split Among valid if members change live
  const membersKey = selectedTrip?.members?.join("|") || "";
  useEffect(() => {
    if (!selectedTrip?.members) return;
    const members = selectedTrip.members;
    setExpPaidBy((prev) => (members.includes(prev) ? prev : members[0] || ""));
    setExpSplitAmong((prev) => {
      const valid = prev.filter((m) => members.includes(m));
      return valid.length > 0 ? valid : members;
    });
  }, [selectedTrip?.id, membersKey]);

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

  // Loads ONLY trips where the signed-in user is a member or the Trip Head
  const loadTrips = async (currentUser = user) => {
    if (!currentUser) return;
    try {
      const tripsRef = collection(db, "trips");
      const byUidQuery = query(
        tripsRef,
        where("memberUids", "array-contains", currentUser.uid)
      );
      const byHeadEmailQuery = query(
        tripsRef,
        where("tripHeadEmail", "==", currentUser.email)
      );

      const [uidSnap, headSnap] = await Promise.all([
        getDocs(byUidQuery),
        getDocs(byHeadEmailQuery)
      ]);

      const tripMap = new Map();
      uidSnap.docs.forEach((d) => tripMap.set(d.id, { id: d.id, ...d.data() }));
      headSnap.docs.forEach((d) => tripMap.set(d.id, { id: d.id, ...d.data() }));

      const data = Array.from(tripMap.values()).sort((a, b) =>
        (b.createdAt || "").localeCompare(a.createdAt || "")
      );
      setTrips(data);
    } catch (err) {
      setStatus("Could not load trips: " + err.message);
    }
  };

  const openTrip = (trip) => {
    let tripToOpen = trip;

    // Auto-upgrade older trips (created before joinCode/memberUids existed)
    if (
      user &&
      (trip.tripHeadEmail === user.email || trip.tripHeadUid === user.uid) &&
      (!trip.joinCode ||
        !Array.isArray(trip.memberUids) ||
        !trip.memberUids.includes(user.uid))
    ) {
      const patch = {
        joinCode: trip.joinCode || generateJoinCode(),
        tripHeadUid: trip.tripHeadUid || user.uid,
        memberUids: Array.from(new Set([...(trip.memberUids || []), user.uid]))
      };
      tripToOpen = { ...trip, ...patch };
      updateDoc(doc(db, "trips", trip.id), patch).catch(() => {});
      setTrips((prev) => prev.map((t) => (t.id === trip.id ? tripToOpen : t)));
    }

    setSelectedTrip(tripToOpen);
    setExpPaidBy(tripToOpen.members?.[0] || "");
    setExpSplitAmong(tripToOpen.members || []);
    setExpCategory("Food");
    setEditingExpenseId(null);
    setShowUpiEditor(false);
    setUpiDrafts(tripToOpen.upiIds || {});
    setNewMemberName("");
    setStatus("");
  };

  const handleCreateTrip = async (e) => {
    e.preventDefault();
    if (!tripName.trim() || !user) return;

    setLoading(true);
    try {
      const extraMembers = membersInput
        .split(",")
        .map((m) => m.trim())
        .filter(Boolean);

      const headName = user.displayName || user.email;
      const allMembers = Array.from(new Set([headName, ...extraMembers]));
      const joinCode = generateJoinCode();

      await addDoc(collection(db, "trips"), {
        name: tripName.trim(),
        currency: tripCurrency,
        tripHeadUid: user.uid,
        tripHeadEmail: user.email,
        tripHeadName: headName,
        memberUids: [user.uid],
        memberEmails: [user.email],
        members: allMembers,
        upiIds: {},
        joinCode,
        isLocked: false,
        createdAt: new Date().toISOString()
      });

      setTripName("");
      setMembersInput("");
      setStatus(`Trip created! Share join code: ${joinCode}`);
      loadTrips(user);
    } catch (err) {
      setStatus("Error creating trip: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleJoinTrip = async (e) => {
    e.preventDefault();
    if (!user) return;

    const code = joinCodeInput.trim().toUpperCase();
    if (!code) return;

    setLoading(true);
    try {
      const q = query(collection(db, "trips"), where("joinCode", "==", code));
      const snapshot = await getDocs(q);

      if (snapshot.empty) {
        setStatus(`No trip found with code "${code}". Check the code and try again.`);
        return;
      }

      const tripDoc = snapshot.docs[0];
      const tripData = { id: tripDoc.id, ...tripDoc.data() };

      const alreadyMember =
        (Array.isArray(tripData.memberUids) &&
          tripData.memberUids.includes(user.uid)) ||
        tripData.tripHeadEmail === user.email;

      if (alreadyMember) {
        setJoinCodeInput("");
        window.history.replaceState({}, "", window.location.pathname);
        openTrip(tripData);
        setStatus("You're already a member of this trip.");
        return;
      }

      if (tripData.isLocked) {
        setStatus("This trip is locked by the Trip Head and cannot accept new members.");
        return;
      }

      const joinName = user.displayName || user.email.split("@")[0];
      const existingMembers = tripData.members || [];
      const nameAlreadyListed = existingMembers.some(
        (m) => m.toLowerCase() === joinName.toLowerCase()
      );
      const updatedMembers = nameAlreadyListed
        ? existingMembers
        : [...existingMembers, joinName];

      await updateDoc(doc(db, "trips", tripDoc.id), {
        memberUids: arrayUnion(user.uid),
        memberEmails: arrayUnion(user.email),
        members: updatedMembers
      });

      const updatedTrip = {
        ...tripData,
        memberUids: Array.from(new Set([...(tripData.memberUids || []), user.uid])),
        memberEmails: Array.from(
          new Set([...(tripData.memberEmails || []), user.email])
        ),
        members: updatedMembers
      };

      setJoinCodeInput("");
      window.history.replaceState({}, "", window.location.pathname);
      await loadTrips(user);
      openTrip(updatedTrip);
      setStatus(`Joined "${tripData.name}"!`);
    } catch (err) {
      setStatus("Error joining trip: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleCopyCode = async () => {
    if (!selectedTrip?.joinCode) return;
    try {
      await navigator.clipboard.writeText(selectedTrip.joinCode);
      setStatus(`Join code ${selectedTrip.joinCode} copied!`);
    } catch {
      setStatus(`Join code: ${selectedTrip.joinCode}`);
    }
  };

  const handleCopyInvite = async () => {
    if (!selectedTrip?.joinCode) return;
    const inviteUrl = `${window.location.origin}/?join=${selectedTrip.joinCode}`;
    const text = `Join "${selectedTrip.name}" on SettleGraph!\nLink: ${inviteUrl}\nJoin Code: ${selectedTrip.joinCode}`;
    try {
      await navigator.clipboard.writeText(text);
      setStatus("Invite link & code copied! Paste it in WhatsApp.");
    } catch {
      setStatus(`Share code: ${selectedTrip.joinCode}`);
    }
  };

  const handleAddExpense = async (e) => {
    e.preventDefault();
    if (selectedTrip?.isLocked) return;

    const numericAmount = parseFloat(expAmount);
    if (!expTitle.trim() || isNaN(numericAmount) || numericAmount <= 0) return;

    if (expSplitAmong.length === 0) {
      setStatus("Select at least one member to split this expense with.");
      return;
    }

    setLoading(true);
    try {
      await addDoc(collection(db, "trips", selectedTrip.id, "expenses"), {
        title: expTitle.trim(),
        amount: numericAmount,
        category: expCategory,
        paidBy: expPaidBy || selectedTrip.members[0],
        splitAmong: expSplitAmong,
        createdBy: user.email,
        createdAt: new Date().toISOString()
      });

      setExpTitle("");
      setExpAmount("");
      setExpSplitAmong(selectedTrip.members || []);
      setStatus("Expense added!");
    } catch (err) {
      setStatus("Error adding expense: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleSettleUp = async (settlement) => {
    if (selectedTrip?.isLocked) return;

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
    } catch (err) {
      setStatus("Error settling up: " + err.message);
    }
  };

  // --- UPI Quick-Pay Handlers ---

  const openUpiEditor = () => {
    setUpiDrafts(selectedTrip?.upiIds || {});
    setShowUpiEditor((prev) => !prev);
  };

  const handleSaveUpiIds = async (e) => {
    e.preventDefault();
    if (!selectedTrip) return;

    const cleaned = {};
    for (const member of selectedTrip.members || []) {
      const val = (upiDrafts[member] || "").trim();
      if (!val) continue;
      if (!val.includes("@") || /\s/.test(val)) {
        setStatus(`Invalid UPI ID for ${member} ("${val}"). Format should be like name@upi.`);
        return;
      }
      cleaned[member] = val;
    }

    setLoading(true);
    try {
      await updateDoc(doc(db, "trips", selectedTrip.id), {
        upiIds: cleaned
      });
      setShowUpiEditor(false);
      setStatus("UPI IDs saved! Quick-Pay buttons are now active.");
    } catch (err) {
      setStatus("Error saving UPI IDs: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleCopyUpi = async (member, upiId) => {
    try {
      await navigator.clipboard.writeText(upiId);
      setStatus(`Copied ${member}'s UPI ID (${upiId})!`);
    } catch {
      setStatus(`${member}'s UPI ID: ${upiId}`);
    }
  };

  // --- Trip Head Controls ---

  const isTripHead = Boolean(
    user &&
      selectedTrip &&
      (user.uid === selectedTrip.tripHeadUid ||
        user.email === selectedTrip.tripHeadEmail)
  );
  const isLocked = Boolean(selectedTrip?.isLocked);

  const handleToggleLock = async () => {
    if (!isTripHead) return;
    const nextLocked = !isLocked;

    setLoading(true);
    try {
      await updateDoc(doc(db, "trips", selectedTrip.id), {
        isLocked: nextLocked
      });
      if (nextLocked) setEditingExpenseId(null);
      setStatus(
        nextLocked
          ? "Trip locked. No expenses or members can be changed until unlocked."
          : "Trip unlocked. You can now edit expenses and members again."
      );
    } catch (err) {
      setStatus("Error updating trip lock: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleAddMember = async (e) => {
    e.preventDefault();
    if (!isTripHead || isLocked) return;

    const trimmed = newMemberName.trim();
    if (!trimmed) return;

    const currentMembers = selectedTrip.members || [];
    const duplicate = currentMembers.some(
      (m) => m.toLowerCase() === trimmed.toLowerCase()
    );
    if (duplicate) {
      setStatus(`"${trimmed}" is already a member of this trip.`);
      return;
    }

    const updatedMembers = [...currentMembers, trimmed];
    setLoading(true);
    try {
      await updateDoc(doc(db, "trips", selectedTrip.id), {
        members: updatedMembers
      });
      setExpSplitAmong((prev) => (prev.includes(trimmed) ? prev : [...prev, trimmed]));
      setNewMemberName("");
      setStatus(`Added ${trimmed} to the trip.`);
    } catch (err) {
      setStatus("Error adding member: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleRemoveMember = async (member) => {
    if (!isTripHead || isLocked) return;

    if (member === selectedTrip.tripHeadName) {
      setStatus("The Trip Head cannot be removed from the trip.");
      return;
    }

    const isUsedInExpenses = expenses.some(
      (exp) =>
        exp.paidBy === member ||
        (Array.isArray(exp.splitAmong) && exp.splitAmong.includes(member))
    );

    if (isUsedInExpenses) {
      setStatus(
        `Cannot remove ${member} because they are already part of existing expenses.`
      );
      return;
    }

    if (!window.confirm(`Remove ${member} from this trip?`)) return;

    const updatedMembers = (selectedTrip.members || []).filter(
      (m) => m !== member
    );
    setLoading(true);
    try {
      await updateDoc(doc(db, "trips", selectedTrip.id), {
        members: updatedMembers
      });
      setStatus(`Removed ${member} from the trip.`);
    } catch (err) {
      setStatus("Error removing member: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const startEditingExpense = (exp) => {
    if (!isTripHead || isLocked) return;
    setEditingExpenseId(exp.id);
    setEditTitle(exp.title);
    setEditAmount(String(exp.amount));
    setEditPaidBy(exp.paidBy);
    setEditCategory(exp.category || "Other");
    setEditSplitAmong(
      exp.splitAmong && exp.splitAmong.length > 0
        ? exp.splitAmong
        : selectedTrip.members || []
    );
    setStatus("");
  };

  const cancelEditingExpense = () => {
    setEditingExpenseId(null);
    setEditTitle("");
    setEditAmount("");
    setEditPaidBy("");
    setEditCategory("Other");
    setEditSplitAmong([]);
  };

  const handleSaveExpenseEdit = async (e, expenseId) => {
    e.preventDefault();
    if (!isTripHead || isLocked) return;

    const numericAmount = parseFloat(editAmount);
    if (!editTitle.trim() || isNaN(numericAmount) || numericAmount <= 0) {
      setStatus("Please enter a valid description and positive amount.");
      return;
    }

    if (editSplitAmong.length === 0) {
      setStatus("Select at least one member to split this expense with.");
      return;
    }

    setLoading(true);
    try {
      await updateDoc(doc(db, "trips", selectedTrip.id, "expenses", expenseId), {
        title: editTitle.trim(),
        amount: numericAmount,
        category: editCategory,
        paidBy: editPaidBy,
        splitAmong: editSplitAmong
      });
      setEditingExpenseId(null);
      setStatus("Expense updated!");
    } catch (err) {
      setStatus("Error updating expense: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteExpense = async (exp) => {
    if (!isTripHead || isLocked) return;
    if (!window.confirm(`Delete "${exp.title}"? This will recalculate all balances.`)) {
      return;
    }

    setLoading(true);
    try {
      await deleteDoc(doc(db, "trips", selectedTrip.id, "expenses", exp.id));
      if (editingExpenseId === exp.id) setEditingExpenseId(null);
      setStatus(`Deleted "${exp.title}".`);
    } catch (err) {
      setStatus("Error deleting expense: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const activeCurrency = selectedTrip?.currency || "INR";
  const isInrTrip = activeCurrency === "INR";
  const savedUpiIds = selectedTrip?.upiIds || {};

  const { settlements } = selectedTrip
    ? simplifyDebts(selectedTrip.members || [], expenses)
    : { settlements: [] };

  const totalSpent = expenses
    .filter((e) => !e.isSettlement)
    .reduce((sum, e) => sum + Number(e.amount || 0), 0);

  const categoryBreakdown = useMemo(() => {
    const totals = {};
    expenses
      .filter((e) => !e.isSettlement)
      .forEach((e) => {
        const cat = e.category || "Other";
        totals[cat] = (totals[cat] || 0) + Number(e.amount || 0);
      });

    return Object.entries(totals)
      .map(([id, amount]) => ({
        ...getCategoryMeta(id),
        amount
      }))
      .sort((a, b) => b.amount - a.amount);
  }, [expenses]);

  const handleCopyWhatsAppSummary = async () => {
    if (!selectedTrip) return;

    const lines = [
      `✈️ *${selectedTrip.name}* — Expense Summary (${activeCurrency})`,
      `💰 Total Spent: *${formatMoney(totalSpent, activeCurrency)}*`,
      `👥 Members: ${(selectedTrip.members || []).join(", ")}`
    ];

    if (categoryBreakdown.length > 0) {
      lines.push("", "📊 *By Category:*");
      categoryBreakdown.forEach((cat) => {
        lines.push(`• ${cat.icon} ${cat.label}: ${formatMoney(cat.amount, activeCurrency)}`);
      });
    }

    lines.push("", "💸 *Who Pays Whom:*");
    if (settlements.length === 0) {
      lines.push("✅ Everyone is settled up!");
    } else {
      settlements.forEach((s) => {
        const upiSuffix =
          isInrTrip && savedUpiIds[s.to] ? ` (UPI: ${savedUpiIds[s.to]})` : "";
        lines.push(
          `• ${s.from} → ${s.to}: *${formatMoney(s.amount, activeCurrency)}*${upiSuffix}`
        );
      });
    }

    lines.push("", `Tracked on SettleGraph (${window.location.origin})`);

    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setStatus("WhatsApp summary copied! Paste it into your group chat.");
    } catch {
      setStatus("Could not copy automatically. Check clipboard permissions.");
    }
  };

  const handleExportCsv = () => {
    if (!selectedTrip) return;

    const headers = [
      "Date",
      "Title",
      "Category",
      "Type",
      "Paid By",
      "Split Among",
      "Amount",
      "Currency"
    ];

    const rows = expenses.map((exp) => [
      exp.createdAt ? new Date(exp.createdAt).toLocaleString() : "",
      exp.title || "",
      exp.isSettlement ? "Settlement" : exp.category || "Other",
      exp.isSettlement ? "Settlement" : "Expense",
      exp.paidBy || "",
      (exp.splitAmong || selectedTrip.members || []).join("; "),
      Number(exp.amount || 0).toFixed(2),
      activeCurrency
    ]);

    const csvContent = [headers, ...rows]
      .map((row) => row.map(escapeCsv).join(","))
      .join("\n");

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const safeName = (selectedTrip.name || "trip")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    link.href = url;
    link.download = `settlegraph-${safeName || "trip"}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setStatus("CSV downloaded!");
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
    buttonUpi: {
      display: "inline-block",
      backgroundColor: "#10b981",
      color: "#0f172a",
      border: "none",
      borderRadius: "6px",
      padding: "7px 12px",
      fontSize: "0.82rem",
      fontWeight: "700",
      textDecoration: "none",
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
    buttonSmall: {
      backgroundColor: "#334155",
      color: "#f8fafc",
      border: "1px solid #475569",
      borderRadius: "6px",
      padding: "5px 10px",
      fontSize: "0.8rem",
      fontWeight: "500",
      cursor: "pointer"
    },
    buttonDangerSmall: {
      backgroundColor: "#450a0a",
      color: "#fca5a5",
      border: "1px solid #7f1d1d",
      borderRadius: "6px",
      padding: "5px 10px",
      fontSize: "0.8rem",
      fontWeight: "500",
      cursor: "pointer"
    },
    buttonWarning: {
      backgroundColor: "#78350f",
      color: "#fde68a",
      border: "1px solid #b45309",
      borderRadius: "8px",
      padding: "8px 14px",
      fontWeight: "600",
      cursor: "pointer"
    },
    badgeLocked: {
      display: "inline-block",
      backgroundColor: "#78350f",
      color: "#fde68a",
      border: "1px solid #b45309",
      borderRadius: "999px",
      padding: "2px 10px",
      fontSize: "0.75rem",
      fontWeight: "600",
      marginLeft: "8px",
      verticalAlign: "middle"
    },
    badgeLive: {
      display: "inline-block",
      backgroundColor: "#064e3b",
      color: "#6ee7b7",
      border: "1px solid #059669",
      borderRadius: "999px",
      padding: "2px 9px",
      fontSize: "0.72rem",
      fontWeight: "600",
      marginLeft: "8px",
      verticalAlign: "middle"
    },
    badgeCategory: {
      display: "inline-block",
      backgroundColor: "#1e293b",
      color: "#cbd5e1",
      border: "1px solid #334155",
      borderRadius: "999px",
      padding: "2px 8px",
      fontSize: "0.72rem",
      marginLeft: "8px",
      verticalAlign: "middle"
    },
    splitPillActive: {
      backgroundColor: "#064e3b",
      color: "#a7f3d0",
      border: "1px solid #10b981",
      borderRadius: "999px",
      padding: "5px 12px",
      fontSize: "0.82rem",
      fontWeight: "600",
      cursor: "pointer"
    },
    splitPillInactive: {
      backgroundColor: "#0f172a",
      color: "#64748b",
      border: "1px solid #334155",
      borderRadius: "999px",
      padding: "5px 12px",
      fontSize: "0.82rem",
      fontWeight: "500",
      cursor: "pointer"
    },
    joinCodeBox: {
      display: "flex",
      justifyContent: "space-between",
      alignItems: "center",
      flexWrap: "wrap",
      gap: "10px",
      backgroundColor: "#0f172a",
      border: "1px dashed #334155",
      borderRadius: "8px",
      padding: "10px 12px",
      marginTop: "12px",
      marginBottom: "12px"
    },
    upiPanel: {
      backgroundColor: "#0f172a",
      border: "1px solid #334155",
      borderRadius: "8px",
      padding: "1rem",
      marginBottom: "1rem"
    },
    memberChip: {
      display: "inline-flex",
      alignItems: "center",
      gap: "6px",
      backgroundColor: "#0f172a",
      border: "1px solid #334155",
      borderRadius: "999px",
      padding: "5px 12px",
      fontSize: "0.85rem",
      color: "#e2e8f0"
    },
    chipRemoveBtn: {
      background: "none",
      border: "none",
      color: "#fca5a5",
      cursor: "pointer",
      fontWeight: "700",
      padding: "0 2px",
      fontSize: "0.95rem",
      lineHeight: 1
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
      alignItems: "center",
      gap: "12px",
      flexWrap: "wrap"
    }
  };

  const parsedAddAmount = parseFloat(expAmount);
  const allMembersSelected =
    selectedTrip?.members &&
    expSplitAmong.length === selectedTrip.members.length;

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
              {joinCodeInput
                ? `Sign in with Google to join trip code ${joinCodeInput}.`
                : "Sign in with Google to create trips, join with a code, and manage shared expenses."}
            </p>
            <button onClick={handleLogin} style={styles.buttonPrimary}>
              Sign in with Google
            </button>
          </div>
        ) : !selectedTrip ? (
          <>
            {/* Join a Trip Card */}
            <div style={styles.card}>
              <p style={{ margin: "0 0 1rem", color: "#cbd5e1", fontSize: "0.9rem" }}>
                Signed in as <strong>{user.displayName}</strong> ({user.email})
              </p>

              <h3 style={{ marginTop: 0, marginBottom: "6px" }}>Join a Trip with Code</h3>
              <p style={{ margin: "0 0 12px", fontSize: "0.85rem", color: "#94a3b8" }}>
                Got a 6-character code from a friend? Enter it below to join their group.
              </p>

              <form
                onSubmit={handleJoinTrip}
                style={{
                  display: "flex",
                  gap: "8px",
                  flexWrap: "wrap",
                  alignItems: "center"
                }}
              >
                <input
                  type="text"
                  placeholder="Enter code (e.g., K7M9P2)"
                  value={joinCodeInput}
                  onChange={(e) => setJoinCodeInput(e.target.value.toUpperCase())}
                  maxLength={8}
                  style={{
                    ...styles.input,
                    marginTop: 0,
                    marginBottom: 0,
                    flex: "1 1 180px",
                    letterSpacing: "2px",
                    fontWeight: "600",
                    textTransform: "uppercase"
                  }}
                />
                <button type="submit" disabled={loading} style={styles.buttonPrimary}>
                  {loading ? "Joining..." : "Join Trip"}
                </button>
              </form>

              {status && (
                <p style={{ marginTop: "12px", color: "#34d399", marginBottom: 0 }}>
                  {status}
                </p>
              )}
            </div>

            {/* Your Private Trips Card */}
            <div style={styles.card}>
              <h3 style={{ marginTop: 0 }}>Your Trips ({trips.length})</h3>
              <p style={{ fontSize: "0.85rem", color: "#94a3b8", marginTop: 0 }}>
                Only trips you created or joined appear here.
              </p>
              {trips.length === 0 ? (
                <p style={{ color: "#94a3b8", marginBottom: 0 }}>
                  No trips yet. Join a trip above or create a new one below!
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
                        alignItems: "center",
                        gap: "8px",
                        flexWrap: "wrap"
                      }}
                    >
                      <strong style={{ fontSize: "1.1rem" }}>
                        {trip.name}{" "}
                        <span style={{ fontSize: "0.8rem", color: "#94a3b8" }}>
                          ({trip.currency || "INR"})
                        </span>
                        {trip.isLocked && (
                          <span style={styles.badgeLocked}>Locked</span>
                        )}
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

            {/* Create a New Trip Card */}
            <div style={styles.card}>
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
                  Other Members (optional, comma separated)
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
            </div>
          </>
        ) : (
          <>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: "1rem",
                gap: "10px",
                flexWrap: "wrap"
              }}
            >
              <button
                onClick={() => {
                  setSelectedTrip(null);
                  setEditingExpenseId(null);
                  setShowUpiEditor(false);
                  setStatus("");
                  loadTrips(user);
                }}
                style={styles.buttonSecondary}
              >
                ← Back to Trips
              </button>

              {isTripHead && (
                <button
                  onClick={handleToggleLock}
                  disabled={loading}
                  style={isLocked ? styles.buttonWarning : styles.buttonSecondary}
                >
                  {isLocked ? "🔓 Unlock Trip" : "🔒 Lock Trip"}
                </button>
              )}
            </div>

            <div style={styles.card}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: "10px",
                  flexWrap: "wrap"
                }}
              >
                <h2 style={{ margin: 0 }}>
                  {selectedTrip.name}{" "}
                  <span style={{ fontSize: "0.95rem", color: "#94a3b8" }}>
                    ({activeCurrency})
                  </span>
                  <span style={styles.badgeLive}>● Live</span>
                  {isLocked && <span style={styles.badgeLocked}>Locked</span>}
                </h2>
                <span style={{ color: "#34d399", fontWeight: "600" }}>
                  Total Spent: {formatMoney(totalSpent, activeCurrency)}
                </span>
              </div>

              <p style={{ margin: "8px 0 0", color: "#94a3b8", fontSize: "0.85rem" }}>
                Trip Head: <strong style={{ color: "#e2e8f0" }}>{selectedTrip.tripHeadName}</strong>
                {isTripHead && (
                  <span style={{ color: "#34d399", marginLeft: "6px" }}>
                    (You have admin controls)
                  </span>
                )}
              </p>

              {/* Shareable Join Code Bar */}
              {selectedTrip.joinCode && (
                <div style={styles.joinCodeBox}>
                  <div>
                    <span style={{ fontSize: "0.8rem", color: "#94a3b8" }}>
                      Join Code:{" "}
                    </span>
                    <strong
                      style={{
                        fontSize: "1.05rem",
                        letterSpacing: "2px",
                        color: "#34d399"
                      }}
                    >
                      {selectedTrip.joinCode}
                    </strong>
                  </div>
                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      onClick={handleCopyCode}
                      style={styles.buttonSmall}
                    >
                      Copy Code
                    </button>
                    <button
                      type="button"
                      onClick={handleCopyInvite}
                      style={styles.buttonSmall}
                    >
                      Copy Invite Link
                    </button>
                  </div>
                </div>
              )}

              {/* Member Chips */}
              <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                {selectedTrip.members?.map((member) => (
                  <span key={member} style={styles.memberChip}>
                    {member}
                    {member === selectedTrip.tripHeadName && (
                      <span style={{ fontSize: "0.7rem", color: "#34d399" }}>
                        (Head)
                      </span>
                    )}
                    {isTripHead && !isLocked && member !== selectedTrip.tripHeadName && (
                      <button
                        type="button"
                        onClick={() => handleRemoveMember(member)}
                        title={`Remove ${member}`}
                        style={styles.chipRemoveBtn}
                      >
                        ×
                      </button>
                    )}
                  </span>
                ))}
              </div>

              {/* Add Member Form (Trip Head Only) */}
              {isTripHead && !isLocked && (
                <form
                  onSubmit={handleAddMember}
                  style={{
                    display: "flex",
                    gap: "8px",
                    marginTop: "14px",
                    alignItems: "center",
                    flexWrap: "wrap"
                  }}
                >
                  <input
                    type="text"
                    placeholder="Add a new member name..."
                    value={newMemberName}
                    onChange={(e) => setNewMemberName(e.target.value)}
                    style={{
                      ...styles.input,
                      marginTop: 0,
                      marginBottom: 0,
                      flex: "1 1 180px"
                    }}
                  />
                  <button
                    type="submit"
                    disabled={loading}
                    style={styles.buttonSecondary}
                  >
                    + Add Member
                  </button>
                </form>
              )}

              {status && (
                <p style={{ marginTop: "12px", color: "#34d399", marginBottom: 0 }}>
                  {status}
                </p>
              )}
            </div>

            {isLocked ? (
              <div
                style={{
                  ...styles.card,
                  borderColor: "#b45309",
                  backgroundColor: "#1c1917"
                }}
              >
                <strong style={{ color: "#fde68a" }}>🔒 This trip is locked</strong>
                <p style={{ margin: "6px 0 0", color: "#cbd5e1", fontSize: "0.9rem" }}>
                  Adding, editing, deleting expenses, and changing members are disabled.
                  {isTripHead
                    ? " Click 'Unlock Trip' above if you need to make changes."
                    : ` Ask ${selectedTrip.tripHeadName} to unlock it if changes are needed.`}
                </p>
              </div>
            ) : (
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

                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                      gap: "12px"
                    }}
                  >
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
                      Category
                      <select
                        value={expCategory}
                        onChange={(e) => setExpCategory(e.target.value)}
                        style={styles.input}
                      >
                        {CATEGORIES.map((cat) => (
                          <option key={cat.id} value={cat.id}>
                            {cat.icon} {cat.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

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

                  {/* Custom Split Selector */}
                  <div style={{ marginBottom: "16px" }}>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        marginBottom: "8px"
                      }}
                    >
                      <span style={{ fontSize: "0.9rem", color: "#cbd5e1" }}>
                        Split Among ({expSplitAmong.length}/{selectedTrip.members?.length || 0})
                      </span>
                      {!allMembersSelected && (
                        <button
                          type="button"
                          onClick={() => setExpSplitAmong(selectedTrip.members || [])}
                          style={styles.buttonSmall}
                        >
                          Select All
                        </button>
                      )}
                    </div>

                    <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                      {selectedTrip.members?.map((member) => {
                        const active = expSplitAmong.includes(member);
                        return (
                          <button
                            key={member}
                            type="button"
                            onClick={() =>
                              setExpSplitAmong((prev) =>
                                toggleMemberInList(prev, member)
                              )
                            }
                            style={
                              active
                                ? styles.splitPillActive
                                : styles.splitPillInactive
                            }
                          >
                            {active ? "✓ " : "+ "}
                            {member}
                          </button>
                        );
                      })}
                    </div>

                    {expSplitAmong.length === 0 ? (
                      <p style={{ margin: "8px 0 0", fontSize: "0.82rem", color: "#fca5a5" }}>
                        Pick at least one person to split this expense with.
                      </p>
                    ) : parsedAddAmount > 0 ? (
                      <p style={{ margin: "8px 0 0", fontSize: "0.82rem", color: "#94a3b8" }}>
                        {formatMoney(parsedAddAmount / expSplitAmong.length, activeCurrency)}{" "}
                        / person ({expSplitAmong.length}{" "}
                        {expSplitAmong.length === 1 ? "person" : "people"})
                      </p>
                    ) : null}
                  </div>

                  <button
                    type="submit"
                    disabled={loading || expSplitAmong.length === 0}
                    style={styles.buttonPrimary}
                  >
                    {loading
                      ? "Saving..."
                      : allMembersSelected
                        ? "Add Expense (Split Equally)"
                        : `Add Expense (Split Among ${expSplitAmong.length})`}
                  </button>
                </form>
              </div>
            )}

            {/* Category Breakdown Card */}
            {categoryBreakdown.length > 0 && (
              <div style={styles.card}>
                <h3 style={{ marginTop: 0, marginBottom: "1rem" }}>
                  Spending by Category
                </h3>
                {categoryBreakdown.map((cat) => {
                  const pct =
                    totalSpent > 0 ? Math.round((cat.amount / totalSpent) * 100) : 0;
                  return (
                    <div key={cat.id} style={{ marginBottom: "10px" }}>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          fontSize: "0.88rem",
                          marginBottom: "4px"
                        }}
                      >
                        <span>
                          {cat.icon} {cat.label}
                        </span>
                        <span style={{ color: "#cbd5e1" }}>
                          <strong>{formatMoney(cat.amount, activeCurrency)}</strong>{" "}
                          <span style={{ color: "#94a3b8" }}>({pct}%)</span>
                        </span>
                      </div>
                      <div
                        style={{
                          height: "6px",
                          backgroundColor: "#0f172a",
                          borderRadius: "999px",
                          overflow: "hidden"
                        }}
                      >
                        <div
                          style={{
                            width: `${pct}%`,
                            height: "100%",
                            backgroundColor: "#10b981",
                            borderRadius: "999px"
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Simplified Settlements + UPI Quick-Pay + Share/Export Actions */}
            <div style={styles.card}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: "10px",
                  flexWrap: "wrap",
                  marginBottom: "1rem"
                }}
              >
                <h3 style={{ margin: 0 }}>Simplified Settlements</h3>
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                  {isInrTrip && (
                    <button
                      type="button"
                      onClick={openUpiEditor}
                      style={styles.buttonSmall}
                    >
                      {showUpiEditor ? "Close UPI IDs" : "UPI IDs"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleCopyWhatsAppSummary}
                    style={styles.buttonSmall}
                  >
                    Copy WhatsApp Summary
                  </button>
                  <button
                    type="button"
                    onClick={handleExportCsv}
                    disabled={expenses.length === 0}
                    style={styles.buttonSmall}
                  >
                    Export CSV
                  </button>
                </div>
              </div>

              {/* Collapsible UPI IDs Editor (INR only) */}
              {isInrTrip && showUpiEditor && (
                <form onSubmit={handleSaveUpiIds} style={styles.upiPanel}>
                  <p style={{ margin: "0 0 10px", fontSize: "0.85rem", color: "#94a3b8" }}>
                    Add UPI IDs (e.g., <code style={{ color: "#cbd5e1" }}>name@okaxis</code> or{" "}
                    <code style={{ color: "#cbd5e1" }}>number@ybl</code>) to enable one-tap{" "}
                    <strong>Pay via UPI</strong> buttons below.
                  </p>
                  {selectedTrip.members?.map((member) => (
                    <label
                      key={member}
                      style={{
                        display: "block",
                        fontSize: "0.85rem",
                        color: "#cbd5e1"
                      }}
                    >
                      {member}
                      <input
                        type="text"
                        placeholder={`UPI ID for ${member} (optional)`}
                        value={upiDrafts[member] || ""}
                        onChange={(e) =>
                          setUpiDrafts((prev) => ({
                            ...prev,
                            [member]: e.target.value
                          }))
                        }
                        style={{ ...styles.input, marginBottom: "10px" }}
                      />
                    </label>
                  ))}
                  <div style={{ display: "flex", gap: "8px", marginTop: "4px" }}>
                    <button
                      type="submit"
                      disabled={loading}
                      style={styles.buttonPrimary}
                    >
                      {loading ? "Saving..." : "Save UPI IDs"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowUpiEditor(false)}
                      style={styles.buttonSecondary}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              {settlements.length === 0 ? (
                <p style={{ color: "#34d399", marginBottom: 0 }}>
                  Everyone is settled up!
                </p>
              ) : (
                settlements.map((s, idx) => {
                  const payeeUpi = isInrTrip ? savedUpiIds[s.to] : "";
                  const upiUrl = payeeUpi
                    ? buildUpiLink(
                        payeeUpi,
                        s.to,
                        s.amount,
                        `SettleGraph: ${selectedTrip.name}`
                      )
                    : "";

                  return (
                    <div key={idx} style={styles.rowItem}>
                      <div>
                        <span>
                          <strong>{s.from}</strong> owes <strong>{s.to}</strong>{" "}
                          <span style={{ color: "#34d399", fontWeight: "600" }}>
                            {formatMoney(s.amount, activeCurrency)}
                          </span>
                        </span>
                        {payeeUpi && (
                          <div style={{ fontSize: "0.78rem", color: "#94a3b8", marginTop: "3px" }}>
                            UPI: {payeeUpi}
                          </div>
                        )}
                      </div>

                      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
                        {payeeUpi && (
                          <>
                            <a href={upiUrl} style={styles.buttonUpi}>
                              Pay via UPI
                            </a>
                            <button
                              type="button"
                              onClick={() => handleCopyUpi(s.to, payeeUpi)}
                              style={styles.buttonSmall}
                            >
                              Copy UPI
                            </button>
                          </>
                        )}
                        {!isLocked && (
                          <button
                            onClick={() => handleSettleUp(s)}
                            style={styles.buttonSecondary}
                          >
                            Mark Settled
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}

              {isInrTrip && settlements.length > 0 && !showUpiEditor && Object.keys(savedUpiIds).length === 0 && (
                <p style={{ margin: "10px 0 0", fontSize: "0.8rem", color: "#94a3b8" }}>
                  Tip: Click <strong>UPI IDs</strong> above to enable one-tap UPI payments.
                </p>
              )}
            </div>

            <div style={styles.card}>
              <h3 style={{ marginTop: 0 }}>Expense History ({expenses.length})</h3>
              {expenses.length === 0 ? (
                <p style={{ color: "#94a3b8", marginBottom: 0 }}>
                  No expenses yet. Add your first expense above!
                </p>
              ) : (
                expenses.map((exp) => {
                  const catMeta = getCategoryMeta(exp.category);
                  const splitList =
                    exp.splitAmong && exp.splitAmong.length > 0
                      ? exp.splitAmong
                      : selectedTrip.members || [];
                  const isFullSplit =
                    selectedTrip.members &&
                    splitList.length === selectedTrip.members.length &&
                    selectedTrip.members.every((m) => splitList.includes(m));

                  return editingExpenseId === exp.id ? (
                    <form
                      key={exp.id}
                      onSubmit={(e) => handleSaveExpenseEdit(e, exp.id)}
                      style={{
                        backgroundColor: "#0f172a",
                        border: "1px solid #10b981",
                        borderRadius: "8px",
                        padding: "1rem",
                        marginBottom: "0.6rem"
                      }}
                    >
                      <label style={{ fontSize: "0.85rem", color: "#cbd5e1" }}>
                        Description
                        <input
                          type="text"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          style={styles.input}
                          required
                        />
                      </label>

                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
                          gap: "10px"
                        }}
                      >
                        <label style={{ fontSize: "0.85rem", color: "#cbd5e1" }}>
                          Amount ({activeCurrency})
                          <input
                            type="number"
                            step="0.01"
                            value={editAmount}
                            onChange={(e) => setEditAmount(e.target.value)}
                            style={styles.input}
                            required
                          />
                        </label>

                        <label style={{ fontSize: "0.85rem", color: "#cbd5e1" }}>
                          Category
                          <select
                            value={editCategory}
                            onChange={(e) => setEditCategory(e.target.value)}
                            style={styles.input}
                          >
                            {CATEGORIES.map((cat) => (
                              <option key={cat.id} value={cat.id}>
                                {cat.icon} {cat.label}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>

                      <label style={{ fontSize: "0.85rem", color: "#cbd5e1" }}>
                        Paid By
                        <select
                          value={editPaidBy}
                          onChange={(e) => setEditPaidBy(e.target.value)}
                          style={styles.input}
                        >
                          {selectedTrip.members?.map((member) => (
                            <option key={member} value={member}>
                              {member}
                            </option>
                          ))}
                        </select>
                      </label>

                      <div style={{ marginBottom: "14px" }}>
                        <span
                          style={{
                            display: "block",
                            fontSize: "0.85rem",
                            color: "#cbd5e1",
                            marginBottom: "6px"
                          }}
                        >
                          Split Among ({editSplitAmong.length})
                        </span>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                          {selectedTrip.members?.map((member) => {
                            const active = editSplitAmong.includes(member);
                            return (
                              <button
                                key={member}
                                type="button"
                                onClick={() =>
                                  setEditSplitAmong((prev) =>
                                    toggleMemberInList(prev, member)
                                  )
                                }
                                style={
                                  active
                                    ? styles.splitPillActive
                                    : styles.splitPillInactive
                                }
                              >
                                {active ? "✓ " : "+ "}
                                {member}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div style={{ display: "flex", gap: "8px" }}>
                        <button
                          type="submit"
                          disabled={loading || editSplitAmong.length === 0}
                          style={styles.buttonPrimary}
                        >
                          Save Changes
                        </button>
                        <button
                          type="button"
                          onClick={cancelEditingExpense}
                          style={styles.buttonSecondary}
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div key={exp.id} style={styles.rowItem}>
                      <div>
                        <strong>{exp.title}</strong>
                        {!exp.isSettlement && (
                          <span style={styles.badgeCategory}>
                            {catMeta.icon} {catMeta.label}
                          </span>
                        )}
                        <div style={{ fontSize: "0.85rem", color: "#94a3b8", marginTop: "3px" }}>
                          Paid by {exp.paidBy}
                          {!exp.isSettlement && (
                            <span>
                              {" "}
                              •{" "}
                              {isFullSplit
                                ? "Split equally (all)"
                                : `Split: ${splitList.join(", ")}`}
                            </span>
                          )}
                        </div>
                      </div>

                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "10px",
                          flexWrap: "wrap"
                        }}
                      >
                        <strong
                          style={{ color: exp.isSettlement ? "#34d399" : "#f8fafc" }}
                        >
                          {formatMoney(exp.amount, activeCurrency)}
                        </strong>

                        {isTripHead && !isLocked && (
                          <div style={{ display: "flex", gap: "6px" }}>
                            {!exp.isSettlement && (
                              <button
                                onClick={() => startEditingExpense(exp)}
                                style={styles.buttonSmall}
                              >
                                Edit
                              </button>
                            )}
                            <button
                              onClick={() => handleDeleteExpense(exp)}
                              style={styles.buttonDangerSmall}
                            >
                              Delete
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default App;