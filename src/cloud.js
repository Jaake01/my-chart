// Firebase：Google 登入＋Firestore 讀寫。沒有設定 firebaseConfig 時全部變成 no-op。
import { firebaseConfig } from './firebase-config.js';

let api = null; // 延遲載入 firebase，沒設定就不下載

async function load() {
  if (api || !firebaseConfig) return api;
  const [{ initializeApp }, auth, fs] = await Promise.all([
    import('firebase/app'),
    import('firebase/auth'),
    import('firebase/firestore'),
  ]);
  const app = initializeApp(firebaseConfig);
  api = { auth, fs, authInst: auth.getAuth(app), db: fs.getFirestore(app) };
  return api;
}

export const cloudEnabled = () => !!firebaseConfig;

/** 監聽登入狀態；cb(user|null)。回傳取消函式。 */
export async function onUser(cb) {
  const a = await load();
  if (!a) { cb(null); return () => {}; }
  return a.auth.onAuthStateChanged(a.authInst, cb);
}

export async function signIn() {
  const a = await load();
  if (!a) throw new Error('尚未設定 Firebase（src/firebase-config.js）');
  await a.auth.signInWithPopup(a.authInst, new a.auth.GoogleAuthProvider());
}

export async function signOut() {
  const a = await load();
  if (a) await a.auth.signOut(a.authInst);
}

/** path 例如 ['users', uid, 'drawings', 'BINANCE_BTCUSDT'] */
export async function getDocData(path) {
  const a = await load();
  const snap = await a.fs.getDoc(a.fs.doc(a.db, ...path));
  return snap.exists() ? snap.data() : null;
}

export async function setDocData(path, data) {
  const a = await load();
  await a.fs.setDoc(a.fs.doc(a.db, ...path), data);
}

export async function listDocs(path) {
  const a = await load();
  const snap = await a.fs.getDocs(a.fs.collection(a.db, ...path));
  return snap.docs.map((d) => ({ id: d.id, data: d.data() }));
}

/** 即時監聽一份文件；cb(data|null)。回傳取消函式。 */
export async function watchDoc(path, cb) {
  const a = await load();
  if (!a) return () => {};
  return a.fs.onSnapshot(a.fs.doc(a.db, ...path), (snap) => cb(snap.exists() ? snap.data() : null), (e) => cb(null, e));
}

/**
 * 交易：讀出雲端目前那份 → fn(data|null) 算出要寫的新內容（回傳 null 表示不用寫）→ 寫入。
 * 兩台電腦同時存檔時，Firestore 會讓其中一邊重跑 fn，不會互相蓋掉。回傳 fn 最後一次的回傳值。
 */
export async function transact(path, fn) {
  const a = await load();
  const ref = a.fs.doc(a.db, ...path);
  return a.fs.runTransaction(a.db, async (tx) => {
    const snap = await tx.get(ref);
    const out = fn(snap.exists() ? snap.data() : null);
    if (out?.write) tx.set(ref, out.write);
    return out;
  });
}
