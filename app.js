// ============================================================
// RABI KAPADA PASAL - CLOUD BILLING ENGINE (v45.3 FIXED)
// ============================================================

function safeGetLocal(k) { try { return localStorage.getItem(k); } catch(e) { return null; } }
function safeSetLocal(k, v) { try { localStorage.setItem(k, v); } catch(e) {} }
function escapeJsStr(str) { return String(str || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"').replace(/\n/g, '\\n'); }
function escapeHtmlAttr(str) { return String(str || '').replace(/&/g, '&amp;').replace(/'/g, '&#39;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

const EMPTY_IMG = "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=";

// ============================================================
// SERIALIZED INDEXEDDB OUTBOX
// ============================================================
const IDB_NAME = 'RabiKapadaDB_v44';
const IDB_STORE = 'outbox';
let idbInstance = null;
let idbWriteChain = Promise.resolve();

function openOutboxDB() {
    return new Promise((resolve) => {
        if (idbInstance) return resolve(idbInstance);
        if (!('indexedDB' in window)) return resolve(null);
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = (e) => {
            const database = e.target.result;
            if (!database.objectStoreNames.contains(IDB_STORE)) database.createObjectStore(IDB_STORE, { keyPath: 'id' });
        };
        req.onsuccess = (e) => { idbInstance = e.target.result; resolve(idbInstance); };
        req.onerror = () => resolve(null);
    });
}

function saveOutboxToIDB(queueArr) {
    const snapshot = queueArr.map(item => ({ ...item }));
    safeSetLocal('nwh_sync_queue', JSON.stringify(snapshot));
    idbWriteChain = idbWriteChain.then(async () => {
        const database = await openOutboxDB();
        if (!database) return;
        return new Promise((resolve) => {
            try {
                const tx = database.transaction(IDB_STORE, 'readwrite');
                const store = tx.objectStore(IDB_STORE);
                store.clear();
                snapshot.forEach(item => store.put(item));
                tx.oncomplete = () => resolve();
                tx.onerror = () => resolve();
            } catch (e) { resolve(); }
        });
    });
    return idbWriteChain;
}

async function loadOutboxFromIDB() {
    const database = await openOutboxDB();
    if (!database) return JSON.parse(safeGetLocal('nwh_sync_queue') || '[]');
    return new Promise((resolve) => {
        try {
            const tx = database.transaction(IDB_STORE, 'readonly');
            const store = tx.objectStore(IDB_STORE);
            const req = store.getAll();
            req.onsuccess = () => {
                const res = req.result || [];
                if (res.length > 0) resolve(res.sort((a, b) => a.id - b.id));
                else resolve(JSON.parse(safeGetLocal('nwh_sync_queue') || '[]'));
            };
            req.onerror = () => resolve(JSON.parse(safeGetLocal('nwh_sync_queue') || '[]'));
        } catch (e) { resolve(JSON.parse(safeGetLocal('nwh_sync_queue') || '[]')); }
    });
}

const PUSH_CHARS = '-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz';
let lastPushTime = 0; let lastRandChars = [];
function generateOfflinePushKey(refPath) {
    if (db && typeof db.ref === 'function') {
        try { const sdkKey = db.ref(refPath || 'nwh/bills').push().key; if (sdkKey) return sdkKey; } catch (e) {}
    }
    let now = Date.now();
    const duplicateTime = (now === lastPushTime);
    lastPushTime = now;
    const timeStampChars = new Array(8);
    for (let i = 7; i >= 0; i--) { timeStampChars[i] = PUSH_CHARS.charAt(now % 64); now = Math.floor(now / 64); }
    let id = timeStampChars.join('');
    if (!duplicateTime) {
        for (let i = 0; i < 12; i++) lastRandChars[i] = Math.floor(Math.random() * 64);
    } else {
        let i = 11;
        for (; i >= 0 && lastRandChars[i] === 63; i--) lastRandChars[i] = 0;
        lastRandChars[i]++;
    }
    for (let i = 0; i < 12; i++) id += PUSH_CHARS.charAt(lastRandChars[i]);
    return id;
}

// ============================================================
// GLOBAL STATE
// ============================================================
let editBillKey = null;
let editInvoiceNum = null;
let editOriginalCustomer = null;
let pendingBill = null;
let lang = 'en';

let allBillsMap = new Map();
let allPokasMap = new Map();
let allBills = []; 
let allPokas = [];

let inventoryList = [];
let cloudCustomers = {};
let cloudNextInvoice = parseInt(safeGetLocal('nwh_next_inv') || '1001', 10);
let db = null;
let fbReady = false;
let isUnlocked = false;
let _payKey = '', _payCust = '';

let activeCatFilter = '';

function debounce(func, delay = 300) {
  let timeout;
  return function(...args) {
    clearTimeout(timeout);
    timeout = setTimeout(() => func.apply(this, args), delay);
  };
}

// ============================================================
// AUTO-SAVE DRAFT RECOVERY (THROTTLED)
// ============================================================
const AUTOSAVE_KEY = 'nwh_autosave_draft_v45';
let isRestoringDraft = false;

const throttledAutoSave = debounce(() => {
    if (editBillKey || isRestoringDraft) return;
    const draft = extractPendingBillData();
    if (draft.items.
