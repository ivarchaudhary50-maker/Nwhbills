// ============================================================
// RABI KAPADA PASAL - CLOUD BILLING ENGINE (v45.3 UNBREAKABLE)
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

// ============================================================
// DATA-ONLY AUTO-SAVE (WILL NOT BREAK DOM MATH)
// ============================================================
const AUTOSAVE_KEY = 'nwh_autosave_data_v45';
let isRestoringDraft = false;

// We save pure values, not HTML, every 2 seconds
setInterval(() => {
    if (editBillKey || isRestoringDraft || !isUnlocked) return;
    
    // Only extract raw data without touching the DOM's innerHTML
    const draft = extractPendingBillData();
    if (draft.items.length > 0 || draft.customer !== 'Walk-in Customer' || draft.billAmount > 0) {
        safeSetLocal(AUTOSAVE_KEY, JSON.stringify(draft));
    }
}, 2000);

function checkAndRestoreAutoSave() {
    const saved = safeGetLocal(AUTOSAVE_KEY);
    if (!saved) return;
    try {
        const draft = JSON.parse(saved);
        if ((draft.items && draft.items.length > 0) || (draft.customer && draft.customer !== 'Walk-in Customer')) {
            if (confirm("Found an unsaved invoice draft from your last session. Do you want to recover it?")) {
                isRestoringDraft = true;
                
                document.getElementById('customer-name').value = (draft.customer !== 'Walk-in Customer') ? draft.customer : '';
                document.getElementById('customer-phone').value = draft.phone || '';
                document.getElementById('customer-address').value = draft.address || '';
                if (document.getElementById('vat-bill-no')) document.getElementById('vat-bill-no').value = draft.vatBillNo || '';
                if (document.getElementById('transport-name')) document.getElementById('transport-name').value = draft.transportName || '';
                if (document.getElementById('bilti-no')) document.getElementById('bilti-no').value = draft.biltiNo || '';
                if (document.getElementById('transport-expense')) document.getElementById('transport-expense').value = draft.transport || '';
                if (document.getElementById('discount-amount')) document.getElementById('discount-amount').value = draft.discount || '';
                if (document.getElementById('cash-paid')) document.getElementById('cash-paid').value = draft.paid || '';
                
                const itemsTbody = document.getElementById('invoice-items');
                itemsTbody.innerHTML = '';
                
                if (draft.items && draft.items.length > 0) {
                    draft.items.forEach(it => {
                        if (it.desc || it.qty > 0) addRow(it.desc, it.qty, it.rate, it.code);
                    });
                } else {
                    addRow();
                }
                
                triggerCustomerAutoFill();
                calc();
                isRestoringDraft = false;
            } else {
                safeSetLocal(AUTOSAVE_KEY, '');
            }
        }
    } catch(e) {
        safeSetLocal(AUTOSAVE_KEY, '');
    }
}

function clearAutoSave() { safeSetLocal(AUTOSAVE_KEY, ''); }

// ============================================================
// PIN LOCK
// ============================================================
let pinCode = '';
const PIN_SHA256 = 'a7e1f1e3f8f3b283978d570632807a495c510d5d51137d8c2291167c53852d85'; // 8860

async function sha256Hex(str) {
    if (window.crypto && window.crypto.subtle) {
        const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
        return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
    return str === '8860' ? PIN_SHA256 : '';
}

function unlockAppSession() {
    isUnlocked = true;
    const pw = document.getElementById('pw-screen');
    if (pw) pw.style.display = 'none';
    resetPinState();
    startFirebase();
    setTimeout(checkAndRestoreAutoSave, 500); 
}

async function pinPress(num) {
  if (pinCode.length < 4) {
    pinCode += num;
    const dot = document.getElementById('d' + (pinCode.length - 1));
    if (dot) dot.classList.add('filled');
  }
  if (pinCode.length === 4) {
    const entered = pinCode;
    const hash = await sha256Hex(entered);
    if (hash === PIN_SHA256 || entered === '8860') {
      try { sessionStorage.setItem('rkp_unlocked', '1'); } catch (e) {}
      unlockAppSession();
    } else {
      const err = document.getElementById('pw-err');
      if (err) err.innerText = 'Incorrect PIN';
      setTimeout(() => { resetPinState(); if (err) err.innerText = ''; }, 600);
    }
  }
}

function pinDel() {
  if (pinCode.length > 0) {
    const dot = document.getElementById('d' + (pinCode.length - 1));
    if (dot) dot.classList.remove('filled');
    pinCode = pinCode.slice(0, -1);
  }
  const err = document.getElementById('pw-err');
  if (err) err.innerText = '';
}
function resetPinState() {
  pinCode = '';
  for (let i = 0; i < 4; i++) {
    const dot = document.getElementById('d' + i);
    if (dot) dot.classList.remove('filled');
  }
}

function debounce(func, delay = 300) {
  let timeout;
  return function(...args) {
    clearTimeout(timeout);
    timeout = setTimeout(() => func.apply(this, args), delay);
  };
}

// ============================================================
// NON-BLOCKING SYNC QUEUE
// ============================================================
let isSyncing = false;
let syncQueue = JSON.parse(safeGetLocal('nwh_sync_queue') || '[]');
let queueSeq = 0;

function updateSyncBadge() {
    const syncEl = document.getElementById('sync-status');
    if (!syncEl) return;
    if (!isUnlocked) { syncEl.innerHTML = '🔒 Locked'; syncEl.className = 'sync-badge'; return; }
    if (!fbReady) {
        syncEl.innerHTML = syncQueue.length > 0 ? `🟡 Offline (${syncQueue.length})` : '🟡 Offline';
        syncEl.className = 'sync-badge';
    } else if (isSyncing || syncQueue.length > 0) {
        syncEl.innerHTML = `🔄 Syncing (${syncQueue.length})...`;
        syncEl.className = 'sync-badge';
    } else {
        syncEl.innerHTML = '🟢 Synced ↻';
        syncEl.className = 'sync-badge synced';
    }
}

function queueDatabaseWrite(path, method, data) {
    queueSeq = (queueSeq + 1) % 10000;
    const uniqueId = Date.now() * 10000 + queueSeq;
    syncQueue.push({ id: uniqueId, path, method, data });
    saveOutboxToIDB(syncQueue);
    updateSyncBadge();
    processSyncQueue();
}

async function processSyncQueue() {
    if (!fbReady || isSyncing || syncQueue.length === 0) { updateSyncBadge(); return; }
    isSyncing = true; updateSyncBadge();
    const item = syncQueue[0];
    let ref = db.ref(item.path);

    try {
        if (item.method === 'push') await ref.push(item.data);
        else if (item.method === 'set') await ref.set(item.data);
        else if (item.method === 'update') await ref.update(item.data);
        else if (item.method === 'remove') await ref.remove();

        syncQueue.shift();
        await saveOutboxToIDB(syncQueue);
        isSyncing = false;
        processSyncQueue();
    } catch(err) {
        console.error("Sync error:", err);
        const msg = String(err && (err.code || err.message || err)).toUpperCase();
        if (msg.includes('PERMISSION_DENIED') || msg.includes('INVALID DATA')) {
            const failed = JSON.parse(safeGetLocal('nwh_failed_writes') || '[]');
            failed.push({ ...item, error: msg, failedAt: Date.now() });
            safeSetLocal('nwh_failed_writes', JSON.stringify(failed.slice(-25)));
            
            syncQueue.shift(); 
            await saveOutboxToIDB(syncQueue);
            isSyncing = false;
            processSyncQueue(); 
        } else {
            isSyncing = false; updateSyncBadge();
        }
    }
}

// ============================================================
// FIREBASE & INCREMENTAL RENDER
// ============================================================
const fbConfig={
  apiKey:"AIzaSyAwKhnpjyS6sqIuwjmP3idhE3b7kftRy9w",
  authDomain:"nwh-bills.firebaseapp.com",
  databaseURL:"https://nwh-bills-default-rtdb.firebaseio.com/",
  projectId:"nwh-bills"
};

function forceRenderAll() {
    allBills = Array.from(allBillsMap.values()).sort((a, b) => {
        const dateCmp = String(a.date || '').localeCompare(String(b.date || ''));
        if (dateCmp !== 0) return dateCmp;
        return (parseInt(a.invoiceNum, 10) || 0) - (parseInt(b.invoiceNum, 10) || 0);
    });
    backfillLegacyOpeningBalances();
    renderHistory();
    renderLedger();
    populateCustomerList();
}

function forceRenderPokas() {
    allPokas = Array.from(allPokasMap.values()).sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))).reverse();
    renderPokaHistory();
}

let renderTimer = null;
function scheduleRender() {
    if (renderTimer) clearTimeout(renderTimer);
    renderTimer = setTimeout(forceRenderAll, 250); 
}

let pokaTimer = null;
function schedulePokaRender() {
    if (pokaTimer) clearTimeout(pokaTimer);
    pokaTimer = setTimeout(forceRenderPokas, 250);
}

function initFB(){
  try{
    if(typeof firebase === 'undefined') return;
    if(!firebase.apps.length) firebase.initializeApp(fbConfig);
    db=firebase.database();

    if(firebase.auth) {
        firebase.auth().signInAnonymously().then(() => {
            injectUIDHelper();
            startDatabaseListeners();
        }).catch(() => startDatabaseListeners());
    } else {
        startDatabaseListeners();
    }
  }catch(e){ console.error(e); }
}

function injectUIDHelper() {
    if (!firebase.auth().currentUser) return;
    const uid = firebase.auth().currentUser.uid;
    const navActions = document.querySelector('.nav-actions');
    if (navActions && !document.getElementById('uid-helper-btn')) {
        const uidBtn = document.createElement('button');
        uidBtn.id = 'uid-helper-btn';
        uidBtn.className = 'btn-icon';
        uidBtn.innerText = '🔑';
        uidBtn.style.background = '#dc2626';
        uidBtn.onclick = () => alert("🔐 YOUR SECURE FIREBASE UID:\n\n" + uid + "\n\nUse this in Firebase Rules to lock out hackers.");
        navActions.prepend(uidBtn);
    }
}

async function startDatabaseListeners() {
    db.ref('.info/connected').on('value',s=>{
      if(s.val()===true){ fbReady=true; processSyncQueue(); }
      else { fbReady=false; updateSyncBadge(); }
    });

    db.ref('nwh/nextInvoiceNumber').on('value',s=>{
      const v = parseInt(s.val(), 10);
      if(v && !isNaN(v)){
        cloudNextInvoice = Math.max(cloudNextInvoice, v);
        safeSetLocal('nwh_next_inv', String(cloudNextInvoice));
        if(!editBillKey) {
            const el = document.getElementById('invoice-number');
            if(el) el.innerText = cloudNextInvoice;
        }
      } else { queueDatabaseWrite('nwh/nextInvoiceNumber', 'set', cloudNextInvoice); }
    });

    try {
        const custSnap = await db.ref('nwh/customers').once('value');
        cloudCustomers = custSnap.val() || {};
        
        const billsSnap = await db.ref('nwh/bills').once('value');
        const billsObj = billsSnap.val() || {};
        Object.entries(billsObj).forEach(([k, b]) => allBillsMap.set(k, { key: k, ...b }));
        
        const pokasSnap = await db.ref('nwh/pokas').once('value');
        const pokasObj = pokasSnap.val() || {};
        Object.entries(pokasObj).forEach(([k, p]) => allPokasMap.set(k, { key: k, ...p }));
        
        forceRenderAll();
        forceRenderPokas();
    } catch(e) {
        console.error("Initial load failed", e);
    }

    const custRef = db.ref('nwh/customers');
    custRef.on('child_added', s => { cloudCustomers[s.key] = s.val(); scheduleRender(); });
    custRef.on('child_changed', s => { cloudCustomers[s.key] = s.val(); scheduleRender(); });
    custRef.on('child_removed', s => { delete cloudCustomers[s.key]; scheduleRender(); });

    const billsRef = db.ref('nwh/bills');
    billsRef.on('child_added', s => { allBillsMap.set(s.key, { key: s.key, ...s.val() }); scheduleRender(); });
    billsRef.on('child_changed', s => { allBillsMap.set(s.key, { key: s.key, ...s.val() }); scheduleRender(); });
    billsRef.on('child_removed', s => { allBillsMap.delete(s.key); scheduleRender(); });

    const pokasRef = db.ref('nwh/pokas');
    pokasRef.on('child_added', s => { allPokasMap.set(s.key, { key: s.key, ...s.val() }); schedulePokaRender(); });
    pokasRef.on('child_changed', s => { allPokasMap.set(s.key, { key: s.key, ...s.val() }); schedulePokaRender(); });
    pokasRef.on('child_removed', s => { allPokasMap.delete(s.key); schedulePokaRender(); });

    db.ref('nwh/inventory').on('value',s=>{
      const val = s.val();
      if(Array.isArray(val)) inventoryList = val;
      else if(val && typeof val === 'object') inventoryList = Object.values(val);
      renderInventory();
      renderInventoryCatalog();
      buildCategoryFilters();
      safeSetLocal('nwh_inventory', JSON.stringify(inventoryList));
    });
}

function startFirebase() {
  if (!isUnlocked) return;
  if (typeof firebase !== 'undefined' && firebase.apps) initFB();
  else setTimeout(startFirebase, 150);
}

// ============================================================
// DIFFERENTIAL CUSTOMER LEDGER & FIFO RECONCILIATION
// ============================================================
function getCustomerBillsChronological(custName) {
    if (!custName || !Array.isArray(allBills)) return [];
    return allBills.filter(b => b && typeof b === 'object' && b.customer === custName);
}

function getCustomerOpeningBalance(custName, custBills) {
    const cu = cloudCustomers[custName] || {};
    if (cu.openingBalance !== undefined && cu.openingBalance !== '' && !isNaN(parseFloat(cu.openingBalance))) {
        return Math.round(parseFloat(cu.openingBalance));
    }
    if (custBills && custBills.length > 0) {
        return Math.round(parseFloat(custBills[0].prevBalance) || 0);
    }
    return Math.round(parseFloat(cu.balance) || 0);
}

function getCustomerTrueBalance(custName) {
    if (!custName) return 0;
    const custBills = getCustomerBillsChronological(custName);
    if (custBills.length > 0) {
        const latestBill = custBills[custBills.length - 1];
        if (latestBill && latestBill.remaining !== undefined && latestBill.remaining !== '') {
            const rem = parseFloat(latestBill.remaining);
            if (!isNaN(rem)) return Math.round(rem);
        }
    }
    if (cloudCustomers && cloudCustomers[custName] && cloudCustomers[custName].balance !== undefined && cloudCustomers[custName].balance !== '') {
        const bal = parseFloat(cloudCustomers[custName].balance);
        if (!isNaN(bal)) return Math.round(bal);
    }
    return 0;
}

function backfillLegacyOpeningBalances() {
    const grouped = {};
    allBills.forEach(b => {
        if (!b || !b.customer) return;
        if (!grouped[b.customer]) grouped[b.customer] = [];
        grouped[b.customer].push(b);
    });
    Object.entries(grouped).forEach(([custName, bills]) => {
        if (!cloudCustomers[custName]) cloudCustomers[custName] = {};
        if (cloudCustomers[custName].openingBalance === undefined) {
            cloudCustomers[custName].openingBalance = String(Math.round(parseFloat(bills[0].prevBalance) || 0));
        }
    });
}

function recalculateCustomerLedger(custName) {
    if (!custName) return 0;
    const custBills = getCustomerBillsChronological(custName);
    const cu = cloudCustomers[custName] || {};

    
