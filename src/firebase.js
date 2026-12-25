import { initializeApp } from "firebase/app";
import { getFirestore } from "firebase/firestore";
import { getAuth, GoogleAuthProvider } from "firebase/auth";

const firebaseConfig = {
  apiKey: "AIzaSyD7P3LNp0xVG7Gumo2QOlILX0cYQ28zpU8" ,
  authDomain: "settlegraph-app.firebaseapp.com",
  projectId: "settlegraph-app",
  storageBucket: "settlegraph-app.firebasestorage.app",
  messagingSenderId: "618535322366",
  appId: "1:618535322366:web:81d9e76ec46df94efb5baf",
  measurementId: "G-6QJ91WLF81"
};

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();