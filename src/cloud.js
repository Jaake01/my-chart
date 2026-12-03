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
