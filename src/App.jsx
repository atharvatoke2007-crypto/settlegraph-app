import { useState, useEffect, useMemo, useRef } from "react";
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
import "./App.css";

const CATEGORIES = [
  { id: "Food", label: "Food", icon: "🍽️", color: "#f59e0b" },
  { id: "Stay", label: "Stay", icon: "🏨", color: "#818cf8" },
  { id: "Transport", label: "Transport", icon: "🚕", color: "#38bdf8" },
  { id: "Activities", label: "Activities", icon: "🎟️", color: "#f472b6" },
  { id: "Shopping", label: "Shopping", icon: "🛍️", color: "#c084fc" },
  { id: "Other", label: "Other", icon: "📦", color: "#34d399" }
];

const BG_PRESETS = [
  {
    id: "midnight",
    label: "Pure Black",
    css: "radial-gradient(ellipse 75% 45% at 50% -10%, rgba(16, 185, 129, 0.14), transparent 65%), #050507"
  },
  {
    id: "emerald",
    label: "Obsidian Glow",
    css: "radial-gradient(ellipse 80% 50% at 20% 0%, rgba(16, 185, 129, 0.22), transparent 60%), radial-gradient(ellipse 60% 45% at 85% 15%, rgba(20, 184, 166, 0.14), transparent 55%), #090c10"
  },
  {
    id: "ember",
    label: "Warm Ember",
    css: "radial-gradient(ellipse 80% 50% at 20% -5%, rgba(245, 158, 11, 0.2), transparent 60%), radial-gradient(ellipse 60% 50% at 85% 20%, rgba(239, 68, 68, 0.16), transparent 60%), #0d090a"
  },
  {
    id: "nebula",
    label: "Violet Dusk",
    css: "radial-gradient(ellipse 80% 50% at 25% 0%, rgba(139, 92, 246, 0.24), transparent 60%), radial-gradient(ellipse 60% 45% at 85% 20%, rgba(236, 72, 153, 0.15), transparent 58%), #090812"
  },
  {
    id: "forest",
    label: "Pine Night",
    css: "linear-gradient(155deg, #061812 0%, #091310 50%, #050a08 100%)"
  },
  {
    id: "ocean",
    label: "Deep Ocean",
    css: "radial-gradient(ellipse 80% 50% at 50% -15%, rgba(16, 185, 129, 0.18), transparent 65%), radial-gradient(ellipse 55% 40% at 92% 10%, rgba(6, 182, 212, 0.14), transparent 60%), #070b14"
  }
];

const DEFAULT_BG = {
  type: "preset",
  presetId: "midnight",
  color: "#111318",
  imageUrl: "",
  overlay: 0.45,
  blur: 0
};

const AVATAR_COLORS = [
  "#34d399",
  "#38bdf8",
  "#fbbf24",
  "#f472b6",
  "#a78bfa",
  "#fb7185",
  "#2dd4bf"
];

function getBgStorageKey(uid) {
  return `settlegraph_bg_${uid || "guest"}`;
}

function loadSavedBg(uid) {
  try {
    const raw = localStorage.getItem(getBgStorageKey(uid));
    if (!raw) return DEFAULT_BG;
    return { ...DEFAULT_BG, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_BG;
  }
}

function compressImageToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const maxDim = 1600;
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const scale = Math.min(maxDim / width, maxDim / height);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, width, height);
      resolve(canvas.toDataURL("image/jpeg", 0.78));
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Could not read image file."));
    };
    img.src = objectUrl;
  });
}

function getCategoryMeta(catId) {
  return CATEGORIES.find((c) => c.id === catId) || CATEGORIES[CATEGORIES.length - 1];
}

function getInitials(name = "?") {
  const parts = String(name).trim().split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return String(name).slice(0, 2).toUpperCase();
}

function getAvatarColor(name = "") {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

function escapeCsv(value) {
  const str = String(value ?? "");
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildUpiLink(upiId, payeeName, amount, note) {
  const pa = encodeURIComponent(upiId.trim());
  const pn = encodeURIComponent(payeeName.trim());
  const am = Number(amount || 0).toFixed(2);
  const tn = encodeURIComponent(note.trim().slice(0, 50));
  return `upi://pay?pa=${pa}&pn=${pn}&am=${am}&cu=INR&tn=${tn}`;
}

function generateJoinCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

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

function LogoMark() {
  return (
    <svg width="20" height="20" viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <line x1="16" y1="20" x2="48" y2="20" stroke="#34d399" strokeWidth="5" strokeLinecap="round" />
      <line x1="16" y1="20" x2="32" y2="48" stroke="#34d399" strokeWidth="5" strokeLinecap="round" />
      <line x1="48" y1="20" x2="32" y2="48" stroke="#34d399" strokeWidth="5" strokeLinecap="round" />
      <circle cx="16" cy="20" r="7" fill="#10b981" />
      <circle cx="48" cy="20" r="7" fill="#06b6d4" />
      <circle cx="32" cy="48" r="7.5" fill="#f8fafc" />
    </svg>
  );
}

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65z"/>
      <path fill="#34A853" d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.28v3.1A12 12 0 0 0 12 24z"/>
      <path fill="#FBBC05" d="M5.28 14.29A7.2 7.2 0 0 1 4.9 12c0-.79.14-1.56.38-2.29v-3.1H1.28A12 12 0 0 0 0 12c0 1.94.46 3.77 1.28 5.39l4-3.1z"/>
      <path fill="#EA4335" d="M12 4.76c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.61l4 3.1c.95-2.84 3.6-4.95 6.72-4.95z"/>
    </svg>
  );
}

function Avatar({ name, size = 28 }) {
  return (
    <span
      className="sg-avatar"
      title={name}
      style={{
        width: size,
        height: size,
        backgroundColor: getAvatarColor(name)
      }}
    >
      {getInitials(name)}
    </span>
  );
}

function App() {
  const allCurrencies = useMemo(() => getAllCurrencies(), []);
  const fileInputRef = useRef(null);

  const [user, setUser] = useState(null);
  const [trips, setTrips] = useState([]);
  const [selectedTrip, setSelectedTrip] = useState(null);
  const [expenses, setExpenses] = useState([]);

  const [bgConfig, setBgConfig] = useState(() => loadSavedBg("guest"));
  const [showBgModal, setShowBgModal] = useState(false);
  const [bgUrlInput, setBgUrlInput] = useState("");

  const [activeTab, setActiveTab] = useState("overview");
  const [showAddExpenseModal, setShowAddExpenseModal] = useState(false);

  const [joinCodeInput, setJoinCodeInput] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return (params.get("join") || "").trim().toUpperCase();
  });

  const [tripName, setTripName] = useState("");
  const [tripCurrency, setTripCurrency] = useState("INR");
  const [membersInput, setMembersInput] = useState("");

  const [expTitle, setExpTitle] = useState("");
  const [expAmount, setExpAmount] = useState("");
  const [expPaidBy, setExpPaidBy] = useState("");
  const [expCategory, setExpCategory] = useState("Food");
  const [expSplitAmong, setExpSplitAmong] = useState([]);

  const [newMemberName, setNewMemberName] = useState("");
  const [editingExpenseId, setEditingExpenseId] = useState(null);
  const [editTitle, setEditTitle] = useState("");
  const [editAmount, setEditAmount] = useState("");
  const [editPaidBy, setEditPaidBy] = useState("");
  const [editCategory, setEditCategory] = useState("Other");
  const [editSplitAmong, setEditSplitAmong] = useState([]);

  const [showUpiEditor, setShowUpiEditor] = useState(false);
  const [upiDrafts, setUpiDrafts] = useState({});

  const [toast, setToast] = useState(null);
  const [loading, setLoading] = useState(false);

  const notify = (message, type = "success") => {
    setToast({ message, type });
  };

  const updateBgConfig = (updater) => {
    setBgConfig((prev) => {
      const next = typeof updater === "function" ? updater(prev) : { ...prev, ...updater };
      try {
        localStorage.setItem(getBgStorageKey(user?.uid), JSON.stringify(next));
      } catch {
        notify("Image was too large to save permanently. Try a smaller photo.", "error");
      }
      return next;
    });
  };

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setBgConfig(loadSavedBg(currentUser?.uid));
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
      (err) => notify("Live trip sync error: " + err.message, "error")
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
      (err) => notify("Could not sync expenses: " + err.message, "error")
    );

    return () => {
      unsubTrip();
      unsubExpenses();
    };
  }, [selectedTrip?.id]);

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

  const handleBgFileUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      notify("Please select an image file (JPG, PNG, or WebP).", "error");
      return;
    }
    try {
      const dataUrl = await compressImageToDataUrl(file);
      updateBgConfig({ type: "image", imageUrl: dataUrl });
      notify("Custom wallpaper applied!");
    } catch (err) {
      notify(err.message || "Could not load image.", "error");
    } finally {
      e.target.value = "";
    }
  };

  const handleApplyBgUrl = (e) => {
    e.preventDefault();
    const trimmed = bgUrlInput.trim();
    if (!trimmed) return;
    if (!/^https?:\/\//i.test(trimmed)) {
      notify("Enter a valid image link starting with https://", "error");
      return;
    }
    updateBgConfig({ type: "image", imageUrl: trimmed });
    setBgUrlInput("");
    notify("Background image applied!");
  };

  const handleResetBg = () => {
    updateBgConfig(DEFAULT_BG);
    setBgUrlInput("");
    notify("Background reset to Pure Black.");
  };

  const bgLayerStyle = useMemo(() => {
    if (bgConfig.type === "color") {
      return { background: bgConfig.color || "#111318" };
    }
    if (bgConfig.type === "image" && bgConfig.imageUrl) {
      return {
        backgroundImage: `url("${bgConfig.imageUrl}")`,
        filter: bgConfig.blur > 0 ? `blur(${bgConfig.blur}px)` : "none",
        transform: bgConfig.blur > 0 ? "scale(1.04)" : "none"
      };
    }
    const preset = BG_PRESETS.find((p) => p.id === bgConfig.presetId) || BG_PRESETS[0];
    return { background: preset.css };
  }, [bgConfig]);

  const bgOverlayOpacity =
    bgConfig.type === "image"
      ? bgConfig.overlay
      : bgConfig.type === "color"
        ? bgConfig.overlay * 0.65
        : 0;

  const handleLogin = async () => {
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      notify("Login error: " + err.message, "error");
    }
  };

  const handleLogout = async () => {
    await signOut(auth);
    notify("Signed out.");
  };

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
      notify("Could not load trips: " + err.message, "error");
    }
  };

  const openTrip = (trip) => {
    let tripToOpen = trip;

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
    setActiveTab("overview");
    setShowAddExpenseModal(false);
    setExpPaidBy(tripToOpen.members?.[0] || "");
    setExpSplitAmong(tripToOpen.members || []);
    setExpCategory("Food");
    setEditingExpenseId(null);
    setShowUpiEditor(false);
    setUpiDrafts(tripToOpen.upiIds || {});
    setNewMemberName("");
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
      notify(`Trip created! Share join code: ${joinCode}`);
      loadTrips(user);
    } catch (err) {
      notify("Error creating trip: " + err.message, "error");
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
        notify(`No trip found with code "${code}".`, "error");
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
        notify("You're already a member of this trip.");
        return;
      }

      if (tripData.isLocked) {
        notify("This trip is locked and cannot accept new members.", "error");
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
      notify(`Joined "${tripData.name}"!`);
    } catch (err) {
      notify("Error joining trip: " + err.message, "error");
    } finally {
      setLoading(false);
    }
  };

  const handleCopyCode = async () => {
    if (!selectedTrip?.joinCode) return;
    try {
      await navigator.clipboard.writeText(selectedTrip.joinCode);
      notify(`Join code ${selectedTrip.joinCode} copied!`);
    } catch {
      notify(`Join code: ${selectedTrip.joinCode}`);
    }
  };

  const handleCopyInvite = async () => {
    if (!selectedTrip?.joinCode) return;
    const inviteUrl = `${window.location.origin}/?join=${selectedTrip.joinCode}`;
    const text = `Join "${selectedTrip.name}" on SettleGraph!\nLink: ${inviteUrl}\nJoin Code: ${selectedTrip.joinCode}`;
    try {
      await navigator.clipboard.writeText(text);
      notify("Invite link & code copied for WhatsApp!");
    } catch {
      notify(`Share code: ${selectedTrip.joinCode}`);
    }
  };

  const handleAddExpense = async (e) => {
    e.preventDefault();
    if (selectedTrip?.isLocked) return;

    const numericAmount = parseFloat(expAmount);
    if (!expTitle.trim() || isNaN(numericAmount) || numericAmount <= 0) return;

    if (expSplitAmong.length === 0) {
      notify("Select at least one member to split with.", "error");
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
      setShowAddExpenseModal(false);
      notify("Expense added!");
    } catch (err) {
      notify("Error adding expense: " + err.message, "error");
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
      notify(
        `Settled ${formatMoney(settlement.amount, activeCurrency)} (${settlement.from} → ${settlement.to})`
      );
    } catch (err) {
      notify("Error settling up: " + err.message, "error");
    }
  };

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
        notify(`Invalid UPI ID for ${member} (expected format: name@upi).`, "error");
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
      notify("UPI IDs saved!");
    } catch (err) {
      notify("Error saving UPI IDs: " + err.message, "error");
    } finally {
      setLoading(false);
    }
  };

  const handleCopyUpi = async (member, upiId) => {
    try {
      await navigator.clipboard.writeText(upiId);
      notify(`Copied ${member}'s UPI ID (${upiId})`);
    } catch {
      notify(`${member}'s UPI ID: ${upiId}`);
    }
  };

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
      if (nextLocked) {
        setEditingExpenseId(null);
        setShowAddExpenseModal(false);
      }
      notify(nextLocked ? "Trip locked." : "Trip unlocked.");
    } catch (err) {
      notify("Error updating trip lock: " + err.message, "error");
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
      notify(`"${trimmed}" is already in this trip.`, "error");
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
      notify(`Added ${trimmed} to the trip.`);
    } catch (err) {
      notify("Error adding member: " + err.message, "error");
    } finally {
      setLoading(false);
    }
  };

  const handleRemoveMember = async (member) => {
    if (!isTripHead || isLocked) return;

    if (member === selectedTrip.tripHeadName) {
      notify("The Trip Head cannot be removed.", "error");
      return;
    }

    const isUsedInExpenses = expenses.some(
      (exp) =>
        exp.paidBy === member ||
        (Array.isArray(exp.splitAmong) && exp.splitAmong.includes(member))
    );

    if (isUsedInExpenses) {
      notify(`Cannot remove ${member} — they are part of existing expenses.`, "error");
      return;
    }

    if (!window.confirm(`Remove ${member} from this trip?`)) return;

    const updatedMembers = (selectedTrip.members || []).filter((m) => m !== member);
    setLoading(true);
    try {
      await updateDoc(doc(db, "trips", selectedTrip.id), {
        members: updatedMembers
      });
      notify(`Removed ${member}.`);
    } catch (err) {
      notify("Error removing member: " + err.message, "error");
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
      notify("Enter a valid description and positive amount.", "error");
      return;
    }

    if (editSplitAmong.length === 0) {
      notify("Select at least one member to split with.", "error");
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
      notify("Expense updated!");
    } catch (err) {
      notify("Error updating expense: " + err.message, "error");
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
      notify(`Deleted "${exp.title}".`);
    } catch (err) {
      notify("Error deleting expense: " + err.message, "error");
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

  const nonSettlementExpenses = expenses.filter((e) => !e.isSettlement);
  const totalSpent = nonSettlementExpenses.reduce(
    (sum, e) => sum + Number(e.amount || 0),
    0
  );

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
      notify("WhatsApp summary copied!");
    } catch {
      notify("Could not copy automatically.", "error");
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
    notify("CSV downloaded!");
  };

  const parsedAddAmount = parseFloat(expAmount);
  const allMembersSelected =
    selectedTrip?.members &&
    expSplitAmong.length === selectedTrip.members.length;

  return (
    <div className="sg-app">
      <div className="sg-bg-layer" style={bgLayerStyle} />
      <div
        className="sg-bg-overlay"
        style={{
          backgroundColor:
            bgOverlayOpacity > 0 ? `rgba(0, 0, 0, ${bgOverlayOpacity})` : "transparent"
        }}
      />

      <header className="sg-nav">
        <div className="sg-nav-inner">
          <button
            type="button"
            className="sg-brand"
            onClick={() => {
              if (selectedTrip) {
                setSelectedTrip(null);
                setEditingExpenseId(null);
                setShowUpiEditor(false);
                if (user) loadTrips(user);
              }
            }}
          >
            <span className="sg-brand-mark">
              <LogoMark />
            </span>
            <span>
              <span className="sg-brand-title">SettleGraph</span>
              <span className="sg-brand-sub">Smart group trip settlements</span>
            </span>
          </button>

          <div className="sg-nav-user">
            <button
              type="button"
              onClick={() => setShowBgModal(true)}
              className="sg-btn sg-btn-secondary sg-btn-sm"
              title="Customize Background"
            >
              🎨 Background
            </button>

            {user && (
              <>
                <div className="sg-user-pill">
                  {user.photoURL ? (
                    <img
                      src={user.photoURL}
                      alt=""
                      className="sg-user-photo"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <Avatar name={user.displayName || user.email} size={26} />
                  )}
                  <span className="sg-user-name">
                    {user.displayName || user.email}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="sg-btn sg-btn-ghost sg-btn-sm"
                >
                  Sign out
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="sg-container">
        {!user ? (
          <section className="sg-hero">
            <div className="sg-hero-badge">
              <span className="sg-pulse-dot" />
              Real-time group expense tracker
            </div>
            <h2>
              Split trip costs in{" "}
              <span className="sg-hero-gradient">fewest possible transfers</span>
            </h2>
            <p>
              {joinCodeInput
                ? `Sign in with Google to jump straight into trip code ${joinCodeInput}.`
                : "Create private trip groups, invite friends with a 6-character code, track expenses live, and settle up in one tap with UPI."}
            </p>

            <div className="sg-feature-pills">
              <span className="sg-feature-pill">⚡ Live Sync</span>
              <span className="sg-feature-pill">🧮 Debt Simplification</span>
              <span className="sg-feature-pill">💸 UPI Quick-Pay</span>
              <span className="sg-feature-pill">🌍 Multi-Currency</span>
            </div>

            <button type="button" onClick={handleLogin} className="sg-google-btn">
              <GoogleIcon />
              Continue with Google
            </button>
          </section>
        ) : !selectedTrip ? (
          <>
            <div className="sg-dash-grid">
              <section className="sg-card" style={{ marginBottom: 0 }}>
                <div className="sg-card-header" style={{ marginBottom: "0.6rem" }}>
                  <h3 className="sg-card-title">Join with Code</h3>
                  <span className="sg-badge sg-badge-live">Instant Access</span>
                </div>
                <p className="sg-muted" style={{ marginBottom: "1rem" }}>
                  Enter a friend&apos;s 6-character trip code to join their group right away.
                </p>
                <form onSubmit={handleJoinTrip}>
                  <div className="sg-field">
                    <input
                      type="text"
                      placeholder="e.g. K7M9P2"
                      value={joinCodeInput}
                      onChange={(e) => setJoinCodeInput(e.target.value.toUpperCase())}
                      maxLength={8}
                      className="sg-input sg-code-input"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={loading || !joinCodeInput.trim()}
                    className="sg-btn sg-btn-primary"
                    style={{ width: "100%" }}
                  >
                    {loading ? "Joining..." : "Join Trip"}
                  </button>
                </form>
              </section>

              <section className="sg-card" style={{ marginBottom: 0 }}>
                <div className="sg-card-header" style={{ marginBottom: "0.6rem" }}>
                  <h3 className="sg-card-title">Create a New Trip</h3>
                  <span className="sg-badge sg-badge-currency">
                    {allCurrencies.length} Currencies
                  </span>
                </div>
                <form onSubmit={handleCreateTrip}>
                  <div className="sg-field">
                    <label className="sg-label">Trip Name</label>
                    <input
                      type="text"
                      placeholder="e.g. Kasol – Manali Trip"
                      value={tripName}
                      onChange={(e) => setTripName(e.target.value)}
                      className="sg-input"
                      required
                    />
                  </div>

                  <div className="sg-form-row">
                    <div className="sg-field">
                      <label className="sg-label">Currency</label>
                      <select
                        value={tripCurrency}
                        onChange={(e) => setTripCurrency(e.target.value)}
                        className="sg-select"
                      >
                        {allCurrencies.map(({ code, name }) => (
                          <option key={code} value={code}>
                            {code} — {name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="sg-field">
                      <label className="sg-label">Members (optional)</label>
                      <input
                        type="text"
                        placeholder="Suyog, Aniket, Hriday"
                        value={membersInput}
                        onChange={(e) => setMembersInput(e.target.value)}
                        className="sg-input"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="sg-btn sg-btn-primary"
                    style={{ width: "100%" }}
                  >
                    {loading ? "Creating..." : "+ Create Trip"}
                  </button>
                </form>
              </section>
            </div>

            <section className="sg-card">
              <div className="sg-card-header">
                <div>
                  <h3 className="sg-card-title">Your Trips ({trips.length})</h3>
                  <p className="sg-muted" style={{ marginTop: "2px" }}>
                    Private to your account — only trips you created or joined show up here.
                  </p>
                </div>
              </div>

              {trips.length === 0 ? (
                <div className="sg-empty">
                  <div className="sg-empty-icon">🏔️</div>
                  <p className="sg-muted">
                    No trips yet. Create one above or enter a friend&apos;s join code!
                  </p>
                </div>
              ) : (
                <div className="sg-trips-grid">
                  {trips.map((trip) => {
                    const list = trip.members || [];
                    const visibleMembers = list.slice(0, 4);
                    const overflow = list.length - visibleMembers.length;

                    return (
                      <button
                        key={trip.id}
                        type="button"
                        onClick={() => openTrip(trip)}
                        className="sg-trip-card"
                      >
                        <div>
                          <div className="sg-trip-card-top">
                            <h4 className="sg-trip-name">{trip.name}</h4>
                            <div style={{ display: "flex", gap: "5px", flexShrink: 0 }}>
                              <span className="sg-badge sg-badge-currency">
                                {trip.currency || "INR"}
                              </span>
                              {trip.isLocked && (
                                <span className="sg-badge sg-badge-locked">🔒</span>
                              )}
                            </div>
                          </div>

                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "8px",
                              marginTop: "0.85rem"
                            }}
                          >
                            <div className="sg-avatar-stack">
                              {visibleMembers.map((m) => (
                                <Avatar key={m} name={m} size={26} />
                              ))}
                              {overflow > 0 && (
                                <span
                                  className="sg-avatar sg-avatar-more"
                                  style={{ width: 26, height: 26 }}
                                >
                                  +{overflow}
                                </span>
                              )}
                            </div>
                            <span className="sg-muted" style={{ fontSize: "0.78rem" }}>
                              {list.length} {list.length === 1 ? "member" : "members"}
                            </span>
                          </div>
                        </div>

                        <div className="sg-trip-meta">
                          <span>Head: {trip.tripHeadName}</span>
                          <span style={{ color: "#34d399", fontWeight: 700 }}>Open →</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        ) : (
          <>
            <div className="sg-trip-topbar">
              <button
                type="button"
                onClick={() => {
                  setSelectedTrip(null);
                  setEditingExpenseId(null);
                  setShowUpiEditor(false);
                  loadTrips(user);
                }}
                className="sg-btn sg-btn-secondary sg-btn-sm"
              >
                ← All Trips
              </button>

              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                {!isLocked && (
                  <button
                    type="button"
                    onClick={() => setShowAddExpenseModal(true)}
                    className="sg-btn sg-btn-primary sg-btn-sm"
                  >
                    + Add Expense
                  </button>
                )}
                {isTripHead && (
                  <button
                    type="button"
                    onClick={handleToggleLock}
                    disabled={loading}
                    className={`sg-btn sg-btn-sm ${
                      isLocked ? "sg-btn-warning" : "sg-btn-secondary"
                    }`}
                  >
                    {isLocked ? "🔓 Unlock Trip" : "🔒 Lock Trip"}
                  </button>
                )}
              </div>
            </div>

            <section className="sg-card sg-trip-hero">
              <div className="sg-trip-title-row">
                <div>
                  <h2 className="sg-trip-heading">
                    {selectedTrip.name}
                    <span className="sg-badge sg-badge-currency">{activeCurrency}</span>
                    <span className="sg-badge sg-badge-live">
                      <span className="sg-pulse-dot" /> Live
                    </span>
                    {isLocked && (
                      <span className="sg-badge sg-badge-locked">🔒 Locked</span>
                    )}
                  </h2>
                  <p className="sg-muted" style={{ marginTop: "6px" }}>
                    Trip Head:{" "}
                    <strong style={{ color: "#e5e7eb" }}>
                      {selectedTrip.tripHeadName}
                    </strong>
                    {isTripHead && (
                      <span style={{ color: "#34d399", marginLeft: "6px" }}>
                        • Admin controls enabled
                      </span>
                    )}
                  </p>
                </div>
              </div>

              <div className="sg-kpi-grid">
                <div className="sg-kpi">
                  <div className="sg-kpi-label">Total Spent</div>
                  <div className="sg-kpi-value accent">
                    {formatMoney(totalSpent, activeCurrency)}
                  </div>
                </div>
                <div className="sg-kpi">
                  <div className="sg-kpi-label">Pending Transfers</div>
                  <div className="sg-kpi-value">
                    {settlements.length === 0 ? "All Clear ✓" : settlements.length}
                  </div>
                </div>
                <div className="sg-kpi">
                  <div className="sg-kpi-label">Expenses Logged</div>
                  <div className="sg-kpi-value">{nonSettlementExpenses.length}</div>
                </div>
              </div>

              {selectedTrip.joinCode && (
                <div className="sg-join-bar">
                  <div>
                    <span className="sg-muted">Invite Join Code:</span>
                    <span className="sg-join-code">{selectedTrip.joinCode}</span>
                  </div>
                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      onClick={handleCopyCode}
                      className="sg-btn sg-btn-secondary sg-btn-sm"
                    >
                      Copy Code
                    </button>
                    <button
                      type="button"
                      onClick={handleCopyInvite}
                      className="sg-btn sg-btn-secondary sg-btn-sm"
                    >
                      Copy WhatsApp Invite
                    </button>
                  </div>
                </div>
              )}
            </section>

            {isLocked && (
              <div className="sg-locked-banner">
                <strong style={{ color: "#fde68a" }}>🔒 This trip is locked</strong>
                <p className="sg-muted" style={{ marginTop: "4px", color: "#e5e7eb" }}>
                  Expenses and members are frozen.{" "}
                  {isTripHead
                    ? "Click Unlock Trip above whenever you want to make edits."
                    : `Ask ${selectedTrip.tripHeadName} to unlock it if changes are needed.`}
                </p>
              </div>
            )}

            <nav className="sg-tabs" aria-label="Trip sections">
              <button
                type="button"
                onClick={() => setActiveTab("overview")}
                className={`sg-tab ${activeTab === "overview" ? "active" : ""}`}
              >
                Overview &amp; Settle
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("expenses")}
                className={`sg-tab ${activeTab === "expenses" ? "active" : ""}`}
              >
                Expenses ({expenses.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("members")}
                className={`sg-tab ${activeTab === "members" ? "active" : ""}`}
              >
                Members ({selectedTrip.members?.length || 0})
              </button>
            </nav>

            {activeTab === "overview" && (
              <>
                <section className="sg-card">
                  <div className="sg-card-header">
                    <div>
                      <h3 className="sg-card-title">Simplified Settlements</h3>
                      <p className="sg-muted" style={{ marginTop: "2px" }}>
                        Minimum payments required to square up the whole group.
                      </p>
                    </div>
                    <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                      {isInrTrip && (
                        <button
                          type="button"
                          onClick={openUpiEditor}
                          className="sg-btn sg-btn-secondary sg-btn-sm"
                        >
                          {showUpiEditor ? "Close UPI IDs" : "UPI IDs"}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleCopyWhatsAppSummary}
                        className="sg-btn sg-btn-secondary sg-btn-sm"
                      >
                        WhatsApp Summary
                      </button>
                      <button
                        type="button"
                        onClick={handleExportCsv}
                        disabled={expenses.length === 0}
                        className="sg-btn sg-btn-secondary sg-btn-sm"
                      >
                        Export CSV
                      </button>
                    </div>
                  </div>

                  {isInrTrip && showUpiEditor && (
                    <form onSubmit={handleSaveUpiIds} className="sg-upi-panel">
                      <p className="sg-muted" style={{ marginBottom: "0.9rem" }}>
                        Save UPI IDs (e.g. <code style={{ color: "#e5e7eb" }}>name@okaxis</code>) to
                        enable one-tap <strong>Pay via UPI</strong> buttons.
                      </p>
                      <div className="sg-form-row">
                        {selectedTrip.members?.map((member) => (
                          <div key={member} className="sg-field" style={{ marginBottom: "0.75rem" }}>
                            <label className="sg-label">{member}</label>
                            <input
                              type="text"
                              placeholder="name@upi (optional)"
                              value={upiDrafts[member] || ""}
                              onChange={(e) =>
                                setUpiDrafts((prev) => ({
                                  ...prev,
                                  [member]: e.target.value
                                }))
                              }
                              className="sg-input"
                            />
                          </div>
                        ))}
                      </div>
                      <div style={{ display: "flex", gap: "8px", marginTop: "4px" }}>
                        <button
                          type="submit"
                          disabled={loading}
                          className="sg-btn sg-btn-primary sg-btn-sm"
                        >
                          {loading ? "Saving..." : "Save UPI IDs"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowUpiEditor(false)}
                          className="sg-btn sg-btn-ghost sg-btn-sm"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  )}

                  {settlements.length === 0 ? (
                    <div className="sg-empty">
                      <div className="sg-empty-icon">🎉</div>
                      <p style={{ margin: 0, color: "#34d399", fontWeight: 700 }}>
                        Everyone is settled up!
                      </p>
                      {!isLocked && nonSettlementExpenses.length === 0 && (
                        <button
                          type="button"
                          onClick={() => setShowAddExpenseModal(true)}
                          className="sg-btn sg-btn-primary sg-btn-sm"
                          style={{ marginTop: "1rem" }}
                        >
                          + Log First Expense
                        </button>
                      )}
                    </div>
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
                        <div key={idx} className="sg-row">
                          <div className="sg-settlement-flow">
                            <Avatar name={s.from} size={32} />
                            <div>
                              <div style={{ fontSize: "0.94rem" }}>
                                <strong>{s.from}</strong>{" "}
                                <span style={{ color: "#6b7280" }}>→</span>{" "}
                                <strong>{s.to}</strong>
                              </div>
                              <div className="sg-money accent">
                                {formatMoney(s.amount, activeCurrency)}
                              </div>
                              {payeeUpi && (
                                <div className="sg-muted" style={{ fontSize: "0.76rem" }}>
                                  UPI: {payeeUpi}
                                </div>
                              )}
                            </div>
                          </div>

                          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                            {payeeUpi && (
                              <>
                                <a href={upiUrl} className="sg-btn sg-btn-primary sg-btn-sm">
                                  Pay via UPI
                                </a>
                                <button
                                  type="button"
                                  onClick={() => handleCopyUpi(s.to, payeeUpi)}
                                  className="sg-btn sg-btn-secondary sg-btn-sm"
                                >
                                  Copy UPI
                                </button>
                              </>
                            )}
                            {!isLocked && (
                              <button
                                type="button"
                                onClick={() => handleSettleUp(s)}
                                className="sg-btn sg-btn-secondary sg-btn-sm"
                              >
                                Mark Settled
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}

                  {isInrTrip &&
                    settlements.length > 0 &&
                    !showUpiEditor &&
                    Object.keys(savedUpiIds).length === 0 && (
                      <p className="sg-muted" style={{ marginTop: "0.9rem", fontSize: "0.8rem" }}>
                        Tip: Click <strong>UPI IDs</strong> above to unlock one-tap UPI payments.
                      </p>
                    )}
                </section>

                {categoryBreakdown.length > 0 && (
                  <section className="sg-card">
                    <div className="sg-card-header">
                      <h3 className="sg-card-title">Spending by Category</h3>
                      <span className="sg-muted">
                        {formatMoney(totalSpent, activeCurrency)} total
                      </span>
                    </div>

                    {categoryBreakdown.map((cat) => {
                      const pct =
                        totalSpent > 0 ? Math.round((cat.amount / totalSpent) * 100) : 0;
                      return (
                        <div key={cat.id} className="sg-cat-row">
                          <div className="sg-cat-head">
                            <span style={{ fontWeight: 600 }}>
                              {cat.icon} {cat.label}
                            </span>
                            <span style={{ fontVariantNumeric: "tabular-nums" }}>
                              <strong>{formatMoney(cat.amount, activeCurrency)}</strong>{" "}
                              <span style={{ color: "#9ca3af" }}>({pct}%)</span>
                            </span>
                          </div>
                          <div className="sg-bar-track">
                            <div
                              className="sg-bar-fill"
                              style={{ width: `${pct}%`, backgroundColor: cat.color }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </section>
                )}
              </>
            )}

            {activeTab === "expenses" && (
              <section className="sg-card">
                <div className="sg-card-header">
                  <div>
                    <h3 className="sg-card-title">Expense History</h3>
                    <p className="sg-muted" style={{ marginTop: "2px" }}>
                      {expenses.length} recorded {expenses.length === 1 ? "entry" : "entries"}
                    </p>
                  </div>
                  {!isLocked && (
                    <button
                      type="button"
                      onClick={() => setShowAddExpenseModal(true)}
                      className="sg-btn sg-btn-primary sg-btn-sm"
                    >
                      + Add Expense
                    </button>
                  )}
                </div>

                {expenses.length === 0 ? (
                  <div className="sg-empty">
                    <div className="sg-empty-icon">🧾</div>
                    <p className="sg-muted">No expenses logged yet.</p>
                  </div>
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
                        className="sg-upi-panel"
                        style={{ borderColor: "rgba(16, 185, 129, 0.55)" }}
                      >
                        <div className="sg-field">
                          <label className="sg-label">Description</label>
                          <input
                            type="text"
                            value={editTitle}
                            onChange={(e) => setEditTitle(e.target.value)}
                            className="sg-input"
                            required
                          />
                        </div>

                        <div className="sg-form-row">
                          <div className="sg-field">
                            <label className="sg-label">Amount ({activeCurrency})</label>
                            <input
                              type="number"
                              step="0.01"
                              value={editAmount}
                              onChange={(e) => setEditAmount(e.target.value)}
                              className="sg-input"
                              required
                            />
                          </div>

                          <div className="sg-field">
                            <label className="sg-label">Category</label>
                            <select
                              value={editCategory}
                              onChange={(e) => setEditCategory(e.target.value)}
                              className="sg-select"
                            >
                              {CATEGORIES.map((cat) => (
                                <option key={cat.id} value={cat.id}>
                                  {cat.icon} {cat.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        <div className="sg-field">
                          <label className="sg-label">Paid By</label>
                          <select
                            value={editPaidBy}
                            onChange={(e) => setEditPaidBy(e.target.value)}
                            className="sg-select"
                          >
                            {selectedTrip.members?.map((member) => (
                              <option key={member} value={member}>
                                {member}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="sg-field">
                          <label className="sg-label">
                            Split Among ({editSplitAmong.length})
                          </label>
                          <div className="sg-pills">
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
                                  className={`sg-split-pill ${
                                    active ? "active" : "inactive"
                                  }`}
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
                            className="sg-btn sg-btn-primary sg-btn-sm"
                          >
                            Save Changes
                          </button>
                          <button
                            type="button"
                            onClick={cancelEditingExpense}
                            className="sg-btn sg-btn-ghost sg-btn-sm"
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : (
                      <div key={exp.id} className="sg-row">
                        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                          <span
                            style={{
                              width: 38,
                              height: 38,
                              borderRadius: 10,
                              display: "grid",
                              placeItems: "center",
                              fontSize: "1.1rem",
                              background: exp.isSettlement
                                ? "rgba(16, 185, 129, 0.16)"
                                : "rgba(255, 255, 255, 0.06)",
                              border: "1px solid rgba(255, 255, 255, 0.12)",
                              flexShrink: 0
                            }}
                          >
                            {exp.isSettlement ? "🤝" : catMeta.icon}
                          </span>
                          <div>
                            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                              <strong>{exp.title}</strong>
                              {!exp.isSettlement && (
                                <span className="sg-badge sg-badge-cat">
                                  {catMeta.label}
                                </span>
                              )}
                            </div>
                            <div className="sg-muted" style={{ fontSize: "0.8rem", marginTop: "2px" }}>
                              Paid by <strong style={{ color: "#e5e7eb" }}>{exp.paidBy}</strong>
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
                        </div>

                        <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                          <span className={`sg-money ${exp.isSettlement ? "accent" : ""}`}>
                            {formatMoney(exp.amount, activeCurrency)}
                          </span>

                          {isTripHead && !isLocked && (
                            <div style={{ display: "flex", gap: "6px" }}>
                              {!exp.isSettlement && (
                                <button
                                  type="button"
                                  onClick={() => startEditingExpense(exp)}
                                  className="sg-btn sg-btn-secondary sg-btn-sm"
                                >
                                  Edit
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleDeleteExpense(exp)}
                                className="sg-btn sg-btn-danger sg-btn-sm"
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
              </section>
            )}

            {activeTab === "members" && (
              <section className="sg-card">
                <div className="sg-card-header">
                  <div>
                    <h3 className="sg-card-title">
                      Trip Members ({selectedTrip.members?.length || 0})
                    </h3>
                    <p className="sg-muted" style={{ marginTop: "2px" }}>
                      Friends can also join directly using code{" "}
                      <strong style={{ color: "#34d399" }}>{selectedTrip.joinCode}</strong>.
                    </p>
                  </div>
                </div>

                <div className="sg-pills" style={{ marginBottom: "1.25rem" }}>
                  {selectedTrip.members?.map((member) => (
                    <span key={member} className="sg-member-chip">
                      <Avatar name={member} size={24} />
                      <span>{member}</span>
                      {member === selectedTrip.tripHeadName && (
                        <span className="sg-badge sg-badge-live" style={{ padding: "1px 7px" }}>
                          Head
                        </span>
                      )}
                      {isTripHead && !isLocked && member !== selectedTrip.tripHeadName && (
                        <button
                          type="button"
                          onClick={() => handleRemoveMember(member)}
                          title={`Remove ${member}`}
                          className="sg-chip-remove"
                        >
                          ×
                        </button>
                      )}
                    </span>
                  ))}
                </div>

                {isTripHead && !isLocked && (
                  <form
                    onSubmit={handleAddMember}
                    style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}
                  >
                    <input
                      type="text"
                      placeholder="Add a member manually (e.g. Rohan)..."
                      value={newMemberName}
                      onChange={(e) => setNewMemberName(e.target.value)}
                      className="sg-input"
                      style={{ flex: "1 1 200px" }}
                    />
                    <button
                      type="submit"
                      disabled={loading || !newMemberName.trim()}
                      className="sg-btn sg-btn-primary"
                    >
                      + Add Member
                    </button>
                  </form>
                )}
              </section>
            )}
          </>
        )}
      </main>

      {showBgModal && (
        <div
          className="sg-modal-backdrop live-preview"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowBgModal(false);
          }}
        >
          <div className="sg-modal">
            <div className="sg-card-header">
              <div>
                <h3 className="sg-card-title" style={{ fontSize: "1.15rem" }}>
                  🎨 Customize Background
                </h3>
                <p className="sg-muted" style={{ marginTop: "2px", fontSize: "0.8rem" }}>
                  Saved automatically for your account on this device.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowBgModal(false)}
                className="sg-btn sg-btn-ghost sg-btn-sm"
              >
                ✕
              </button>
            </div>

            <label className="sg-label">Themes</label>
            <div className="sg-preset-grid">
              {BG_PRESETS.map((preset) => {
                const isActive =
                  bgConfig.type === "preset" && bgConfig.presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() =>
                      updateBgConfig({ type: "preset", presetId: preset.id })
                    }
                    className={`sg-preset-btn ${isActive ? "active" : ""}`}
                  >
                    <span
                      className="sg-preset-preview"
                      style={{ background: preset.css }}
                    />
                    <span>{preset.label}</span>
                  </button>
                );
              })}
            </div>

            <label className="sg-label">Custom Solid Color</label>
            <div className="sg-color-row">
              <input
                type="color"
                value={bgConfig.color || "#111318"}
                onChange={(e) =>
                  updateBgConfig({ type: "color", color: e.target.value })
                }
                className="sg-color-picker"
                aria-label="Pick a custom background color"
              />
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: "0.85rem", fontWeight: 600 }}>
                  {bgConfig.type === "color"
                    ? `Active: ${bgConfig.color.toUpperCase()}`
                    : "Pick any color"}
                </div>
                <div className="sg-muted" style={{ fontSize: "0.75rem" }}>
                  Tap the swatch to choose a custom shade
                </div>
              </div>
              {bgConfig.type !== "color" && (
                <button
                  type="button"
                  onClick={() => updateBgConfig({ type: "color" })}
                  className="sg-btn sg-btn-secondary sg-btn-sm"
                >
                  Apply
                </button>
              )}
            </div>

            <label className="sg-label">Custom Wallpaper / Photo</label>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleBgFileUpload}
              style={{ display: "none" }}
            />
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginBottom: "0.75rem" }}>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="sg-btn sg-btn-primary sg-btn-sm"
              >
                📷 Upload Photo from Device
              </button>
            </div>

            <form
              onSubmit={handleApplyBgUrl}
              style={{ display: "flex", gap: "8px", alignItems: "center" }}
            >
              <input
                type="url"
                placeholder="Or paste an image URL (https://...)"
                value={bgUrlInput}
                onChange={(e) => setBgUrlInput(e.target.value)}
                className="sg-input"
                style={{ flex: 1 }}
              />
              <button
                type="submit"
                disabled={!bgUrlInput.trim()}
                className="sg-btn sg-btn-secondary sg-btn-sm"
              >
                Use Link
              </button>
            </form>

            {(bgConfig.type === "image" || bgConfig.type === "color") && (
              <div className="sg-slider-box">
                <div className="sg-slider-head">
                  <span>Darken Background (for readability)</span>
                  <strong>{Math.round(bgConfig.overlay * 100)}%</strong>
                </div>
                <input
                  type="range"
                  min="0"
                  max="0.85"
                  step="0.05"
                  value={bgConfig.overlay}
                  onChange={(e) =>
                    updateBgConfig({ overlay: parseFloat(e.target.value) })
                  }
                  className="sg-range"
                />

                {bgConfig.type === "image" && (
                  <div style={{ marginTop: "0.75rem" }}>
                    <div className="sg-slider-head">
                      <span>Background Blur</span>
                      <strong>{bgConfig.blur}px</strong>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="14"
                      step="1"
                      value={bgConfig.blur}
                      onChange={(e) =>
                        updateBgConfig({ blur: parseInt(e.target.value, 10) })
                      }
                      className="sg-range"
                    />
                  </div>
                )}
              </div>
            )}

            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "8px",
                marginTop: "1.25rem"
              }}
            >
              <button
                type="button"
                onClick={handleResetBg}
                className="sg-btn sg-btn-ghost sg-btn-sm"
              >
                Reset to Default
              </button>
              <button
                type="button"
                onClick={() => setShowBgModal(false)}
                className="sg-btn sg-btn-primary sg-btn-sm"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {showAddExpenseModal && selectedTrip && !isLocked && (
        <div
          className="sg-modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowAddExpenseModal(false);
          }}
        >
          <div className="sg-modal">
            <div className="sg-card-header">
              <h3 className="sg-card-title" style={{ fontSize: "1.18rem" }}>
                Add an Expense
              </h3>
              <button
                type="button"
                onClick={() => setShowAddExpenseModal(false)}
                className="sg-btn sg-btn-ghost sg-btn-sm"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleAddExpense}>
              <div className="sg-field">
                <label className="sg-label">Description</label>
                <input
                  type="text"
                  placeholder="e.g. Hotel booking, Cafe lunch, Cab"
                  value={expTitle}
                  onChange={(e) => setExpTitle(e.target.value)}
                  className="sg-input"
                  autoFocus
                  required
                />
              </div>

              <div className="sg-form-row">
                <div className="sg-field">
                  <label className="sg-label">Amount ({activeCurrency})</label>
                  <input
                    type="number"
                    step="0.01"
                    placeholder="e.g. 1500"
                    value={expAmount}
                    onChange={(e) => setExpAmount(e.target.value)}
                    className="sg-input"
                    required
                  />
                </div>

                <div className="sg-field">
                  <label className="sg-label">Category</label>
                  <select
                    value={expCategory}
                    onChange={(e) => setExpCategory(e.target.value)}
                    className="sg-select"
                  >
                    {CATEGORIES.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.icon} {cat.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="sg-field">
                <label className="sg-label">Paid By</label>
                <select
                  value={expPaidBy}
                  onChange={(e) => setExpPaidBy(e.target.value)}
                  className="sg-select"
                >
                  {selectedTrip.members?.map((member) => (
                    <option key={member} value={member}>
                      {member}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sg-field">
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: "8px"
                  }}
                >
                  <label className="sg-label" style={{ marginBottom: 0 }}>
                    Split Among ({expSplitAmong.length}/{selectedTrip.members?.length || 0})
                  </label>
                  {!allMembersSelected && (
                    <button
                      type="button"
                      onClick={() => setExpSplitAmong(selectedTrip.members || [])}
                      className="sg-btn sg-btn-ghost sg-btn-sm"
                    >
                      Select All
                    </button>
                  )}
                </div>

                <div className="sg-pills">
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
                        className={`sg-split-pill ${active ? "active" : "inactive"}`}
                      >
                        {active ? "✓ " : "+ "}
                        {member}
                      </button>
                    );
                  })}
                </div>

                {expSplitAmong.length === 0 ? (
                  <p style={{ margin: "8px 0 0", fontSize: "0.8rem", color: "#fca5a5" }}>
                    Select at least one member.
                  </p>
                ) : parsedAddAmount > 0 ? (
                  <p className="sg-muted" style={{ marginTop: "8px", fontSize: "0.82rem" }}>
                    <strong style={{ color: "#34d399" }}>
                      {formatMoney(parsedAddAmount / expSplitAmong.length, activeCurrency)}
                    </strong>{" "}
                    per person ({expSplitAmong.length}{" "}
                    {expSplitAmong.length === 1 ? "person" : "people"})
                  </p>
                ) : null}
              </div>

              <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", marginTop: "1.25rem" }}>
                <button
                  type="button"
                  onClick={() => setShowAddExpenseModal(false)}
                  className="sg-btn sg-btn-ghost"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loading || expSplitAmong.length === 0}
                  className="sg-btn sg-btn-primary"
                >
                  {loading
                    ? "Saving..."
                    : allMembersSelected
                      ? "Save Expense (Equal Split)"
                      : `Save (Split Among ${expSplitAmong.length})`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {toast && (
        <div className={`sg-toast ${toast.type === "error" ? "error" : ""}`}>
          <span>{toast.message}</span>
          <button
            type="button"
            className="sg-toast-close"
            onClick={() => setToast(null)}
            aria-label="Dismiss"
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
}

export default App;