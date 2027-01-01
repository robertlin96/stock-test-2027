import { initializeApp } from "https://www.gstatic.com/firebasejs/12.1.0/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
} from "https://www.gstatic.com/firebasejs/12.1.0/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  onSnapshot,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/12.1.0/firebase-firestore.js";

// Public Firebase Web App config (same Spark-plan project as RobertLin96, isolated under /users/{uid}/stockTest2027/portfolio)
const firebaseConfig = {
  apiKey: "AIzaSyDpzhG1roOLxJKJFRVym79-WSPRs4olaaA",
  authDomain: "project-2675303080804209126.firebaseapp.com",
  projectId: "project-2675303080804209126",
  appId: "1:950588504442:web:e9fd1266c39f0bb8f5bec3",
};

export const firebaseReady = Object.values(firebaseConfig).every(
  (v) => v && !String(v).startsWith("YOUR_")
);

let auth = null;
let db = null;
let unsubscribeDoc = null;

if (firebaseReady) {
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
}

export function formatFirebaseError(error) {
  const code = error?.code || "";
  const map = {
    "auth/unauthorized-domain":
      "此網站網域尚未加入 Firebase 授權網域，請在 Firebase Console → Authentication → Settings 加入 robertlin96.github.io。",
    "auth/popup-closed-by-user": "登入視窗已關閉，尚未完成登入。",
    "auth/cancelled-popup-request": "登入請求已取消，請再試一次。",
    "auth/popup-blocked": "瀏覽器封鎖了彈出視窗，請允許彈出視窗後重試。",
    "auth/operation-not-allowed": "請先在 Firebase Authentication 啟用 Google 登入提供者。",
    "auth/network-request-failed": "網路連線不穩，請稍後再試。",
    "permission-denied": "Firestore 權限不足，請確認安全規則允許登入者讀寫 /users/{uid}。",
  };
  return map[code] || `雲端登入或同步失敗（${code || error?.message || "未知錯誤"}）`;
}

function getPortfolioDocRef(uid) {
  return doc(db, "users", uid, "stockTest2027", "portfolio");
}

export function initCloudSync({
  getGuestSnapshot,
  onAuthChange,
  onCloudSnapshot,
  onSyncStatus,
  onNotify,
}) {
  if (!firebaseReady || !auth || !db) {
    onAuthChange(null);
    return;
  }

  getRedirectResult(auth).catch((err) => {
    console.error("Google redirect sign-in error:", err);
    onNotify(formatFirebaseError(err), "error");
  });

  onAuthStateChanged(auth, async (user) => {
    if (unsubscribeDoc) {
      unsubscribeDoc();
      unsubscribeDoc = null;
    }

    if (!user) {
      onAuthChange(null);
      return;
    }

    onAuthChange(user);
    onSyncStatus("☁️ 雲端載入中...");

    const docRef = getPortfolioDocRef(user.uid);
    try {
      const snap = await getDoc(docRef);
      if (!snap.exists()) {
        // First time this Google account opens 股票測試2027: migrate current browser guest data if any
        const guest = getGuestSnapshot();
        const hasGuestData =
          (guest.positions && guest.positions.length > 0) ||
          (guest.watchlist && guest.watchlist.length > 0) ||
          (guest.closed && guest.closed.length > 0);
        await setDoc(docRef, {
          positions: guest.positions || [],
          watchlist: guest.watchlist || [],
          closed: guest.closed || [],
          settings: guest.settings || { capital: 1000000, riskPct: 1.0 },
          ownerEmail: user.email || "",
          ownerName: user.displayName || "",
          updatedAt: serverTimestamp(),
        });
        onCloudSnapshot({
          positions: guest.positions || [],
          watchlist: guest.watchlist || [],
          closed: guest.closed || [],
          settings: guest.settings || { capital: 1000000, riskPct: 1.0 },
        });
        onNotify(
          hasGuestData
            ? `已登入 ${user.displayName || user.email}，並將本機持倉與追蹤名單自動同步至雲端！`
            : `已登入 ${user.displayName || user.email}，之後的買進與持續追蹤將自動儲存到你的專屬雲端！`,
          "success"
        );
      } else {
        const data = snap.data() || {};
        onCloudSnapshot({
          positions: Array.isArray(data.positions) ? data.positions : [],
          watchlist: Array.isArray(data.watchlist) ? data.watchlist : [],
          closed: Array.isArray(data.closed) ? data.closed : [],
          settings:
            data.settings && data.settings.capital > 0
              ? data.settings
              : { capital: 1000000, riskPct: 1.0 },
        });
        onNotify(`已登入 ${user.displayName || user.email}，已載入你的雲端持倉與追蹤名單。`, "success");
      }

      onSyncStatus("☁️ 已同步雲端");

      // Real-time listener for multi-device sync
      unsubscribeDoc = onSnapshot(
        docRef,
        (liveSnap) => {
          if (!liveSnap.exists()) return;
          const data = liveSnap.data() || {};
          onCloudSnapshot({
            positions: Array.isArray(data.positions) ? data.positions : [],
            watchlist: Array.isArray(data.watchlist) ? data.watchlist : [],
            closed: Array.isArray(data.closed) ? data.closed : [],
            settings:
              data.settings && data.settings.capital > 0
                ? data.settings
                : { capital: 1000000, riskPct: 1.0 },
          });
          onSyncStatus("☁️ 已同步雲端");
        },
        (err) => {
          console.error("Firestore onSnapshot error:", err);
          onSyncStatus("⚠️ 雲端連線異常");
          onNotify(formatFirebaseError(err), "error");
        }
      );
    } catch (err) {
      console.error("Firebase cloud init error:", err);
      onSyncStatus("⚠️ 同步失敗");
      onNotify(formatFirebaseError(err), "error");
    }
  });
}

export async function signInWithGoogle(onNotify) {
  if (!firebaseReady || !auth) {
    onNotify("尚未設定 Firebase Web App。", "error");
    return;
  }
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  try {
    await signInWithPopup(auth, provider);
  } catch (err) {
    if (
      err?.code === "auth/popup-blocked" ||
      err?.code === "auth/operation-not-supported-in-this-environment"
    ) {
      try {
        await signInWithRedirect(auth, provider);
        return;
      } catch (redirectErr) {
        console.error("Google redirect fallback error:", redirectErr);
        onNotify(formatFirebaseError(redirectErr), "error");
        return;
      }
    }
    console.error("Google popup sign-in error:", err);
    onNotify(formatFirebaseError(err), "error");
  }
}

export async function signOutGoogle(onNotify) {
  if (!auth) return;
  try {
    if (unsubscribeDoc) {
      unsubscribeDoc();
      unsubscribeDoc = null;
    }
    await signOut(auth);
    onNotify("已登出 Google 帳戶，已切換回本機訪客模式。", "info");
  } catch (err) {
    console.error("Sign out error:", err);
    onNotify(formatFirebaseError(err), "error");
  }
}

export async function pushCloudPortfolio(uid, payload, { onSyncStatus, onNotify }) {
  if (!db || !uid) return;
  try {
    onSyncStatus("☁️ 同步儲存中...");
    const docRef = getPortfolioDocRef(uid);
    await setDoc(
      docRef,
      {
        positions: payload.positions || [],
        watchlist: payload.watchlist || [],
        closed: payload.closed || [],
        settings: payload.settings || { capital: 1000000, riskPct: 1.0 },
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
    onSyncStatus("☁️ 已同步雲端");
  } catch (err) {
    console.error("Firestore save error:", err);
    onSyncStatus("⚠️ 雲端儲存失敗");
    onNotify(formatFirebaseError(err), "error");
  }
}
