// ============================================================
// RABI KAPADA PASAL - CLOUD BILLING ENGINE (v46 IRONCLAD)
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

// Signature State
let sigPadCanvas = null;
let sigPadCtx = null;
let isDrawing = false;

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
    if (draft.items.length > 0 || draft.customer || draft.billAmount > 0 || draft.pokaDetails.length > 0) {
        safeSetLocal(AUTOSAVE_KEY, JSON.stringify(draft));
    }
}, 1500);

function autoSaveState() {
    throttledAutoSave();
}

function checkAndRestoreAutoSave() {
    const saved = safeGetLocal(AUTOSAVE_KEY);
    if (!saved) return;
    try {
        const draft = JSON.parse(saved);
        if ((draft.items && draft.items.length > 0) || (draft.pokaDetails && draft.pokaDetails.length > 0) || draft.customer) {
            if (confirm("Found an unsaved invoice draft from your last session. Do you want to recover it?")) {
                isRestoringDraft = true;
                
                document.getElementById('customer-name').value = draft.customer || '';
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
                    draft.items.forEach(it => addRow(it.desc, it.qty, it.rate, it.code));
                } else {
                    addRow();
                }

                const notesContainer = document.getElementById('notes-container');
                if(notesContainer) {
                    notesContainer.innerHTML = '';
                    if (draft.billNotes && draft.billNotes.length > 0) {
                        draft.billNotes.forEach(n => addNoteRow(n.date, n.text));
                    } else { addNoteRow(); }
                }

                const pokaContainer = document.getElementById('poka-groups-container');
                if(pokaContainer) {
                    pokaContainer.innerHTML = '';
                    if (draft.pokaDetails && draft.pokaDetails.length > 0) {
                        draft.pokaDetails.forEach(group => addPokaGroup(group.items, group.vat || ''));
                    } else {
                        addPokaGroup();
                    }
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

// ============================================================
// NON-BLOCKING SYNC QUEUE
// ============================================================
let isSyncing = false;
let syncQueue = JSON.parse(safeGetLocal('nwh_sync_queue') || '[]');
let queueSeq = 0;

// Automatically restart a stalled queue the second the phone regains internet
window.addEventListener('online', () => { 
    if (syncQueue.length > 0) processSyncQueue(); 
});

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
    custRef.off(); // Prevent duplicate listeners on reconnect
    custRef.on('child_added', s => { cloudCustomers[s.key] = s.val(); scheduleRender(); });
    custRef.on('child_changed', s => { cloudCustomers[s.key] = s.val(); scheduleRender(); });
    custRef.on('child_removed', s => { delete cloudCustomers[s.key]; scheduleRender(); });

    const billsRef = db.ref('nwh/bills');
    billsRef.off();
    billsRef.on('child_added', s => { allBillsMap.set(s.key, { key: s.key, ...s.val() }); scheduleRender(); });
    billsRef.on('child_changed', s => { allBillsMap.set(s.key, { key: s.key, ...s.val() }); scheduleRender(); });
    billsRef.on('child_removed', s => { allBillsMap.delete(s.key); scheduleRender(); });

    const pokasRef = db.ref('nwh/pokas');
    pokasRef.off();
    pokasRef.on('child_added', s => { allPokasMap.set(s.key, { key: s.key, ...s.val() }); schedulePokaRender(); });
    pokasRef.on('child_changed', s => { allPokasMap.set(s.key, { key: s.key, ...s.val() }); schedulePokaRender(); });
    pokasRef.on('child_removed', s => { allPokasMap.delete(s.key); schedulePokaRender(); });

    const invRef = db.ref('nwh/inventory');
    invRef.off();
    invRef.on('value',s=>{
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

    if (custBills.length === 0) {
        const fallback = cu.openingBalance !== undefined ? parseFloat(cu.openingBalance) : (parseFloat(cu.balance) || 0);
        const cleanBal = Math.round(fallback || 0);
        if (cloudCustomers[custName] && cloudCustomers[custName].balance !== cleanBal.toString()) {
            cloudCustomers[custName].balance = cleanBal.toString();
            queueDatabaseWrite('nwh/customers/' + custName + '/balance', 'set', cleanBal.toString());
        }
        return cleanBal;
    }

    let runningBaki = getCustomerOpeningBalance(custName, custBills);
    if (cu.openingBalance === undefined) {
        if (!cloudCustomers[custName]) cloudCustomers[custName] = {};
        cloudCustomers[custName].openingBalance = runningBaki.toString();
        queueDatabaseWrite('nwh/customers/' + custName + '/openingBalance', 'set', runningBaki.toString());
    }

    custBills.forEach((b) => {
        const newPrev = Math.round(runningBaki).toString();
        const billAmt = parseFloat(b.billAmount) || 0;
        const paidAmt = parseFloat(b.paid) || 0;
        const grand = runningBaki + billAmt;
        runningBaki = grand - paidAmt;
        const newGrand = Math.round(grand).toString();
        const newRem = Math.round(runningBaki).toString();

        if (b.prevBalance !== newPrev || b.remaining !== newRem || b.grandTotal !== newGrand) {
            b.prevBalance = newPrev;
            b.grandTotal = newGrand;
            b.remaining = newRem;
            if (b.key && !b.key.startsWith('local_')) {
                queueDatabaseWrite('nwh/bills/' + b.key, 'update', {
                    prevBalance: b.prevBalance,
                    grandTotal: b.grandTotal,
                    remaining: b.remaining,
                    paid: b.paid
                });
            }
        }
    });

    const finalBal = Math.round(runningBaki);
    if (!cloudCustomers[custName]) cloudCustomers[custName] = {};
    if (cloudCustomers[custName].balance !== finalBal.toString()) {
        cloudCustomers[custName].balance = finalBal.toString();
        queueDatabaseWrite('nwh/customers/' + custName + '/balance', 'set', finalBal.toString());
    }
    return finalBal;
}

function openLedgerAdjustmentModal(custName) {
    const currentStmtBal = getCustomerTrueBalance(custName);
    const actualStr = prompt(`Current calculated balance for ${custName}: NRS ${currentStmtBal.toLocaleString('en-IN')}\n\nEnter the ACTUAL true balance (e.g., 54440):`);
    if (actualStr === null) return;
    const targetBal = Math.round(parseFloat(actualStr.replace(/,/g, '')));
    if (isNaN(targetBal) || targetBal < 0) { alert("Please enter a valid number."); return; }

    const diff = currentStmtBal - targetBal;
    if (diff === 0) { alert("Balance already matches!"); return; }

    const custBills = getCustomerBillsChronological(custName);
    if (custBills.length > 0 && diff > 0) {
        const oldestBill = custBills[0];
        applyPaymentToSingleBill(oldestBill, diff, oldestBill.date || todayStr, 'Adjustment', 'Historical Ledger Settlement / Pre-July Cleared');
        recalculateCustomerLedger(custName);
    } else {
        if (!cloudCustomers[custName]) cloudCustomers[custName] = {};
        const currentOpen = getCustomerOpeningBalance(custName, custBills);
        const newOpen = Math.max(0, currentOpen - diff);
        cloudCustomers[custName].openingBalance = newOpen.toString();
        cloudCustomers[custName].balance = targetBal.toString();
        queueDatabaseWrite('nwh/customers/' + custName, 'set', cloudCustomers[custName]);
        recalculateCustomerLedger(custName);
    }

    closeModal('bill-modal');
    alert(`✅ Ledger reconciled! ${custName} balance is now NRS ${targetBal.toLocaleString('en-IN')}.`);
}

// ============================================================
// CUSTOMER AUTO-FILL & SEARCH LOGIC
// ============================================================
function triggerCustomerAutoFill() {
    const nameEl = document.getElementById('customer-name');
    if(!nameEl) return;
    const rawName = nameEl.value.trim();
    if(!rawName) return;

    const searchName = rawName.toLowerCase();
    let matchedKey = null; let cu = null;

    for(let key in cloudCustomers) {
        if(key.toLowerCase() === searchName) { matchedKey = key; cu = cloudCustomers[key]; break; }
    }

    if(cu) {
        document.getElementById('customer-phone').value = cu.phone || '';
        document.getElementById('customer-address').value = cu.address || '';
        if (!editBillKey) {
            const instantTrueBal = getCustomerTrueBalance(matchedKey);
            document.getElementById('prev-balance').value = instantTrueBal;
            calc();
        }
    }
}

// FULLY ROBUST & CRASH-PROOF CONTACT PICKER
async function pickPhoneContact() {
    if (!('contacts' in navigator && 'ContactsManager' in window)) {
        alert("Contact Picker API is not supported on this browser.");
        return;
    }
    try {
        const contacts = await navigator.contacts.select(['name', 'tel'], { multiple: false });
        if (!contacts || contacts.length === 0) {
            alert("⚠️ No contact data returned by phone. Please try again.");
            return;
        }

        const contact = contacts[0];
        const rawName = Array.isArray(contact.name) ? contact.name[0] : contact.name;
        const cName = rawName ? String(rawName).trim() : '';

        let cPhone = '';
        const rawTels = Array.isArray(contact.tel) ? contact.tel : (contact.tel ? [contact.tel] : []);
        for (const t of rawTels) {
            if (t && String(t).trim() !== '') {
                cPhone = String(t).replace(/[^0-9+]/g, '');
                if (cPhone) break;
            }
        }

        if (!cName && !cPhone) {
            alert("⚠️ Selected contact has no readable name or number.");
            return;
        }

        document.getElementById('customer-name').value = cName;
        document.getElementById('customer-phone').value = cPhone;
        triggerCustomerAutoFill();

        if (cName) {
            const safeName = cName.replace(/[.#$\[\]]/g, ' ').trim();
            if (!cloudCustomers[safeName]) {
                cloudCustomers[safeName] = { balance: "0", openingBalance: "0" };
            }
            if (cPhone) cloudCustomers[safeName].phone = cPhone;

            queueDatabaseWrite('nwh/customers/' + safeName, 'set', cloudCustomers[safeName]);
            populateCustomerList();

            const searchBox = document.getElementById('db-search');
            if (searchBox) {
                searchBox.placeholder = `✅ ${cName} saved!`;
                setTimeout(() => { searchBox.placeholder = "🔍 Search cloud database..."; }, 3000);
            }
        }
        autoSaveState();
    } catch (ex) {
        if (ex && ex.name !== 'AbortError') {
            alert("⚠️ Contact import error: " + ex.message);
        }
    }
}

function saveCustomerOnly() {
    const name = document.getElementById('customer-name').value.trim();
    if(!name) { alert("Enter a customer name first."); return; }
    const safeName = name.replace(/[.#$\[\]]/g, ' ').trim();
    const phone = document.getElementById('customer-phone').value.trim();
    const address = document.getElementById('customer-address').value.trim();
    
    if(!cloudCustomers[safeName]) cloudCustomers[safeName] = { balance: "0", openingBalance: "0" };
    cloudCustomers[safeName].phone = phone;
    cloudCustomers[safeName].address = address;
    
    queueDatabaseWrite('nwh/customers/' + safeName, 'set', cloudCustomers[safeName]);
    alert(`✅ Saved details for ${safeName}`);
    populateCustomerList();
}

const debouncedSearchDB = debounce(() => {
    const q = document.getElementById('db-search').value.toLowerCase().trim();
    const res = document.getElementById('search-results');
    if(!q) { res.style.display = 'none'; return; }
    
    let html = '';
    // Search customers
    Object.keys(cloudCustomers).forEach(c => {
        if(c.toLowerCase().includes(q)) {
            html += `<div class="sr-item" onclick="document.getElementById('customer-name').value='${escapeJsStr(c)}'; triggerCustomerAutoFill(); document.getElementById('db-search').value=''; document.getElementById('search-results').style.display='none';">👤 ${escapeHtmlAttr(c)}</div>`;
        }
    });
    // Search Bills
    allBills.forEach(b => {
        if(b.invoiceNum.toString().includes(q) || b.customer.toLowerCase().includes(q)) {
            html += `<div class="sr-item" onclick="loadBillForEdit('${b.key}'); document.getElementById('db-search').value=''; document.getElementById('search-results').style.display='none';">🧾 Invoice #${escapeHtmlAttr(b.invoiceNum)} - ${escapeHtmlAttr(b.customer)}</div>`;
        }
    });
    
    if(html) {
        res.innerHTML = html;
        res.style.display = 'block';
    } else {
        res.innerHTML = '<div style="padding:10px;text-align:center;color:var(--text3);font-size:0.8rem;">No results found</div>';
        res.style.display = 'block';
    }
}, 300);

// ============================================================
// CATALOG NORMALIZATION & INVENTORY MANAGEMENT
// ============================================================
function normalizeCatalogItem(entry) {
    if (!entry) return null;
    if (typeof entry === 'string') return { name: entry.trim(), code: '', rate: '', category: '' };
    if (typeof entry === 'object' && entry.name) {
        return {
            name: String(entry.name).trim(),
            code: String(entry.code || '').trim(),
            rate: entry.rate !== undefined && entry.rate !== null ? String(entry.rate).trim() : '',
            category: String(entry.category || '').trim()
        };
    }
    return null;
}

function getNormalizedCatalog() {
    const map = new Map();
    (inventoryList || []).forEach(raw => {
        const norm = normalizeCatalogItem(raw);
        if (norm && norm.name) map.set(norm.name.toLowerCase(), norm);
    });
    return Array.from(map.values());
}

function renderInventory() {
    let dl = document.getElementById('inventory-list');
    if (!dl) {
        dl = document.createElement('datalist');
        dl.id = 'inventory-list';
        document.body.appendChild(dl);
    }
    dl.innerHTML = '';
    const catalog = getNormalizedCatalog();
    catalog.forEach(it => {
        const opt = document.createElement('option');
        opt.value = it.name;
        dl.appendChild(opt);
    });
}

function renderInventoryCatalog() {
    const container = document.getElementById('catalog-list-container');
    if(!container) return;
    const catalog = getNormalizedCatalog();
    if (catalog.length === 0) {
        container.innerHTML = `<div class="empty-state">No items in catalog</div>`;
        return;
    }
    let html = `<table class="h-table"><thead><tr><th>Item</th><th>Code</th><th>Rate</th><th>Action</th></tr></thead><tbody>`;
    catalog.forEach((it, i) => {
        html += `<tr>
            <td><strong>${escapeHtmlAttr(it.name)}</strong>${it.category ? `<br><span style="font-size:10px;color:var(--text3)">${escapeHtmlAttr(it.category)}</span>` : ''}</td>
            <td>${escapeHtmlAttr(it.code || '—')}</td>
            <td>NRS ${escapeHtmlAttr(it.rate || '—')}</td>
            <td><button class="btn btn-red btn-sm" onclick="deleteCatalogItem(${i})">🗑️</button></td>
        </tr>`;
    });
    html += `</tbody></table>`;
    container.innerHTML = html;
}

function addItemToCatalogFromUI() {
    const name = document.getElementById('new-item-catalog-input').value.trim();
    const code = document.getElementById('new-item-code-input').value.trim();
    const rate = document.getElementById('new-item-rate-input').value.trim();
    const cat = document.getElementById('new-item-cat-input').value.trim();

    if(!name) { alert("Garment description is required"); return; }
    
    const newItem = { name, code, rate, category: cat };
    inventoryList.push(newItem);
    
    queueDatabaseWrite('nwh/inventory', 'set', inventoryList);
    
    document.getElementById('new-item-catalog-input').value = '';
    document.getElementById('new-item-code-input').value = '';
    document.getElementById('new-item-rate-input').value = '';
    document.getElementById('new-item-cat-input').value = '';
    
    alert("✅ Added to catalog");
}

function deleteCatalogItem(index) {
    if(confirm("Delete this item from catalog?")) {
        inventoryList.splice(index, 1);
        queueDatabaseWrite('nwh/inventory', 'set', inventoryList);
    }
}

function filterInventoryList() {
    const q = document.getElementById('inventory-search').value.toLowerCase();
    const rows = document.querySelectorAll('#catalog-list-container tbody tr');
    rows.forEach(r => {
        r.style.display = r.innerText.toLowerCase().includes(q) ? '' : 'none';
    });
}

function saveNewItems(items) {
    let changed = false;
    const catalog = getNormalizedCatalog();
    const catalogNames = catalog.map(c => c.name.toLowerCase());
    
    items.forEach(it => {
        if (it.desc && !catalogNames.includes(it.desc.toLowerCase())) {
            inventoryList.push({ name: it.desc, code: it.code || '', rate: it.rate || '', category: '' });
            catalogNames.push(it.desc.toLowerCase());
            changed = true;
        }
    });
    if (changed) {
        queueDatabaseWrite('nwh/inventory', 'set', inventoryList);
    }
}

// ============================================================
// CATEGORY FILTERS & LIVE SUGGESTION BAR (RACE CONDITION FIXED)
// ============================================================
let suggestionListenersBound = false;

function buildCategoryFilters() {
    const bar = document.getElementById('suggestion-bar');
    if (!bar) return;
    const catalog = getNormalizedCatalog();
    const categories = new Set();
    catalog.forEach(it => { if (it.category) categories.add(it.category); });
    
    let filterHtml = '';
    if (categories.size > 0) {
        filterHtml = `<div class="cat-filters">
            <button class="cat-chip ${activeCatFilter === '' ? 'active' : ''}" onmousedown="event.preventDefault()" ontouchstart="event.preventDefault()" onclick="setCategoryFilter('', event)">All Items</button>`;
        categories.forEach(cat => {
            filterHtml += `<button class="cat-chip ${activeCatFilter === cat ? 'active' : ''}" onmousedown="event.preventDefault()" ontouchstart="event.preventDefault()" onclick="setCategoryFilter('${escapeJsStr(cat)}', event)">${escapeHtmlAttr(cat)}</button>`;
        });
        filterHtml += `</div>`;
    }
    bar.dataset.filters = filterHtml; 
}

function setCategoryFilter(cat, event) {
    if (event) event.preventDefault();
    activeCatFilter = cat;
    buildCategoryFilters(); 
    const activeInput = document.activeElement;
    if (activeInput && activeInput.tagName === 'INPUT') {
        updateSuggestions(activeInput);
    }
}

function initSuggestionBar() {
    if (suggestionListenersBound) return;
    const bar = document.getElementById('suggestion-bar');
    if (!bar) return;
    suggestionListenersBound = true;

    const isSuggestInput = (el) => el && el.tagName === 'INPUT' && (
        el.id === 'customer-name' || el.id === 'slip-customer' ||
        el.classList.contains('item-desc') || el.classList.contains('poka-desc-inp')
    );

    document.addEventListener('focusin', (e) => {
        if (isSuggestInput(e.target)) updateSuggestions(e.target);
        else bar.style.display = 'none';
    });
    document.addEventListener('input', (e) => {
        if (isSuggestInput(e.target)) updateSuggestions(e.target);
    });
    
    document.addEventListener('focusout', () => {
        setTimeout(() => {
            if (!document.activeElement || !isSuggestInput(document.activeElement)) bar.style.display = 'none';
        }, 180);
    });
}

function updateSuggestions(target) {
    const bar = document.getElementById('suggestion-bar');
    if(!bar) return;
    
    const query = (target.value || '').trim().toLowerCase();
    const isCustomerField = (target.id === 'customer-name' || target.id === 'slip-customer');

    if (isCustomerField) {
        bar.innerHTML = '';
        const custNames = Object.keys(cloudCustomers || {});
        const filtered = query ? custNames.filter(n => n.toLowerCase().includes(query)) : custNames;
        if (filtered.length === 0) { bar.style.display = 'none'; return; }

        filtered.slice(0, 15).forEach(name => {
            const btn = document.createElement('button');
            btn.className = 's-btn';
            const baki = getCustomerTrueBalance(name);
            btn.innerHTML = `<span>${escapeHtmlAttr(name)}</span>${baki > 0 ? `<small>Due: ${baki}</small>` : ''}`;
            
            // SECURITY: Prevent Android touch-blur race condition from hiding dropdown before click
            btn.onmousedown = (e) => e.preventDefault();
            btn.ontouchstart = (e) => e.preventDefault();
            
            btn.onclick = () => {
                target.value = name;
                triggerCustomerAutoFill();
                document.querySelectorAll('.item-desc').forEach(el => checkAndAutoFillRate(el));
                bar.style.display = 'none';
            };
            bar.appendChild(btn);
        });
        bar.style.display = 'flex';
    } else {
        bar.innerHTML = bar.dataset.filters || ''; 
        
        let catItems = getNormalizedCatalog();
        if (activeCatFilter) {
            catItems = catItems.filter(it => it.category === activeCatFilter);
        }
        
        const filtered = query
            ? catItems.filter(it => it.name.toLowerCase().includes(query) || (it.code && it.code.toLowerCase().includes(query)))
            : catItems;
            
        if (filtered.length === 0 && !activeCatFilter) { bar.style.display = 'none'; return; }

        filtered.slice(0, 15).forEach(it => {
            const btn = document.createElement('button');
            btn.className = 's-btn';
            let meta = [];
            if (it.code) meta.push(it.code);
            if (it.rate) meta.push(`Rs.${it.rate}`);
            btn.innerHTML = `<span>${escapeHtmlAttr(it.name)}</span>${meta.length ? `<small>${escapeHtmlAttr(meta.join(' • '))}</small>` : ''}`;
            
            // SECURITY: Prevent Android touch-blur race condition from hiding dropdown before click
            btn.onmousedown = (e) => e.preventDefault();
            btn.ontouchstart = (e) => e.preventDefault();
            
            btn.onclick = () => {
                target.value = it.name;
                if (target.classList.contains('item-desc')) checkAndAutoFillRate(target);
                bar.style.display = 'none';
            };
            bar.appendChild(btn);
        });
        bar.style.display = 'flex';
    }
}

// ============================================================
// LANGUAGE SYSTEM
// ============================================================
const STR = {
  en: { 'New Invoice':'New Invoice', 'Packing Slips':'Packing Slips', 'Bill History':'Bill History','Customer Ledger':'Customer Ledger','Bill To':'Bill To','Items':'Items','Garment Description':'Garment Description','Code':'Code','Qty':'Qty','Rate (NRS)':'Rate (NRS)','Total':'Total','Items Subtotal':'Items Subtotal','Total Poka':'Total Poka','Transport (+)':'Transport (+)','Discount (-)':'Discount (-)','Today\'s Bill NRS':'Today\'s Bill NRS','Purano Baki (+)':'Purano Baki (+)','Jamma Total':'Jamma Total','Nagad Paid (-)':'Nagad Paid (-)','Remaining Baki':'Remaining Baki','Add Row':'Add Row','Clear':'Clear','Preview & Sign':'Preview & Sign','Import from Phone Contacts':'Import from Phone Contacts','Add Item':'Add Item','Loading...':'Loading...','Loading customers...':'Loading customers...','Total Customers':'Total Customers','Total Baki':'Total Baki','Cleared':'Cleared', 'Confirm Payment':'Confirm Payment', 'Notes / Remarks':'Notes / Remarks' },
  np: { 'New Invoice':'नयाँ बिल', 'Packing Slips':'प्याकिङ स्लिप', 'Bill History':'बिल इतिहास','Customer Ledger':'ग्राहक खाता','Bill To':'बिल दिनु','Items':'सामान','Garment Description':'सामानको विवरण','Code':'कोड','Qty':'संख्या','Rate (NRS)':'दर (रु)','Total':'जम्मा','Items Subtotal':'सामान जम्मा','Total Poka':'जम्मा पोका','Transport (+)':'यातायात (+)','Discount (-)':'छुट (-)','Today\'s Bill NRS':'आजको बिल रु','Purano Baki (+)':'पुरानो बाकी (+)','Jamma Total':'जम्मा कुल','Nagad Paid (-)':'नगद भुक्तान (-)','Remaining Baki':'बाँकी रकम','Add Row':'थप्नुस','Clear':'मेट्नुस','Preview & Sign':'बचत गर्नुस','Import from Phone Contacts':'सम्पर्कबाट आयात','Add Item':'सामान थप्नुस','Loading...':'लोड हुँदैछ...','Loading customers...':'ग्राहक लोड हुँदैछ...','Total Customers':'कुल ग्राहक','Total Baki':'कुल बाकी','Cleared':'चुक्ता', 'Confirm Payment':'भुक्तान पुष्टि', 'Notes / Remarks':'नोट / कैफियत' }
};

function applyLang() { document.querySelectorAll('.L[data-k]').forEach(el => { const k=el.getAttribute('data-k'); if(STR[lang][k]) el.textContent=STR[lang][k]; }); }
function toggleLang() {
  lang = lang==='en'?'np':'en';
  document.getElementById('lang-btn').textContent = lang==='en'?'नेपाली':'English';
  applyLang(); renderHistory(); renderLedger();
}

// ============================================================
// NEPALI NATIVE CALENDAR SYSTEM
// ============================================================
const ND = [
[2000,[30,32,31,32,31,30,30,30,29,30,29,31]], [2001,[31,31,32,31,31,31,30,29,30,29,30,30]], [2002,[31,31,32,32,31,30,30,29,30,29,30,30]], [2003,[31,32,31,32,31,30,30,30,29,29,30,31]], [2004,[30,32,31,32,31,30,30,30,29,30,29,31]],
[2005,[31,31,32,31,31,31,30,29,30,29,30,30]], [2006,[31,31,32,32,31,30,30,29,30,29,30,30]], [2007,[31,32,31,32,31,30,30,30,29,29,30,31]], [2008,[31,31,31,32,31,30,30,30,29,30,29,31]], [2009,[31,31,32,31,31,31,30,29,30,29,30,30]],
[2010,[31,31,32,32,31,30,30,29,30,29,30,30]], [2011,[31,32,31,32,31,30,30,30,29,29,30,31]], [2012,[31,31,31,32,31,30,30,30,29,30,29,31]], [2013,[31,31,32,31,31,31,30,29,30,29,30,30]], [2014,[31,31,32,32,31,30,30,29,30,29,30,30]],
[2015,[31,32,31,32,31,30,30,30,29,29,30,31]], [2016,[31,31,31,32,31,30,30,30,29,30,29,31]], [2017,[31,31,32,31,31,31,30,29,30,29,30,30]], [2018,[31,31,32,32,31,30,30,29,30,29,30,30]], [2019,[31,32,31,32,31,30,30,30,29,29,30,31]],
[2020,[31,31,31,32,31,30,30,30,29,30,29,31]], [2021,[31,31,32,31,31,31,30,29,30,29,30,30]], [2022,[31,31,32,32,31,30,30,29,30,29,30,30]], [2023,[31,32,31,32,31,30,30,30,29,29,30,31]], [2024,[31,31,31,32,31,30,30,30,29,30,29,31]],
[2025,[31,31,32,31,31,31,30,29,30,29,30,30]], [2026,[31,31,32,32,31,30,30,29,30,29,30,30]], [2027,[31,32,31,32,31,30,30,30,29,29,30,31]], [2028,[31,31,31,32,31,30,30,30,29,30,29,31]], [2029,[31,31,32,31,31,31,30,29,30,29,30,30]],
[2030,[31,31,32,32,31,30,30,29,30,29,30,30]], [2031,[31,32,31,32,31,30,30,30,29,29,30,31]], [2032,[31,31,31,32,31,30,30,30,29,30,29,31]], [2033,[31,31,32,31,31,31,30,29,30,29,30,30]], [2034,[31,31,32,32,31,30,30,29,30,29,30,30]],
[2035,[31,32,31,32,31,30,30,30,29,29,30,31]], [2036,[31,31,31,32,31,30,30,30,29,30,29,31]], [2037,[31,31,32,31,31,31,30,29,30,29,30,30]], [2038,[31,31,32,32,31,30,30,29,30,29,30,30]], [2039,[31,32,31,32,31,30,30,30,29,29,30,31]],
[2040,[31,31,31,32,31,30,30,30,29,30,29,31]], [2041,[31,31,32,31,31,31,30,29,30,29,30,30]], [2042,[31,31,32,32,31,30,30,29,30,29,30,30]], [2043,[31,32,31,32,31,30,30,30,29,29,30,31]], [2044,[30,32,31,32,31,30,30,30,29,30,29,31]],
[2045,[31,31,32,31,31,31,30,29,30,29,30,30]], [2046,[31,31,32,32,31,30,30,29,30,29,30,30]], [2047,[31,32,31,32,31,30,30,30,29,29,30,31]], [2048,[31,31,31,32,31,30,30,30,29,30,29,31]], [2049,[31,31,32,31,31,31,30,29,30,29,30,30]],
[2050,[31,31,32,32,31,30,30,29,30,29,30,30]], [2051,[31,32,31,32,31,30,30,30,29,29,30,31]], [2052,[30,32,31,32,31,30,30,30,29,30,29,31]], [2053,[31,31,32,31,31,31,30,29,30,29,30,30]], [2054,[31,31,32,32,31,30,30,29,30,29,30,30]],
[2055,[31,32,31,32,31,30,30,30,29,29,30,31]], [2056,[31,31,31,32,31,30,30,30,29,30,29,31]], [2057,[31,31,32,31,31,31,30,29,30,29,30,30]], [2058,[31,31,32,32,31,30,30,29,30,29,30,30]], [2059,[31,32,31,32,31,30,30,30,29,29,30,31]],
[2060,[31,31,31,32,31,30,30,30,29,30,29,31]], [2061,[31,31,32,31,31,31,30,29,30,29,30,30]], [2062,[31,31,32,32,31,30,30,29,30,29,30,30]], [2063,[31,32,31,32,31,30,30,30,29,29,30,31]], [2064,[31,31,31,32,31,30,30,30,29,30,29,31]],
[2065,[31,31,32,31,31,31,30,29,30,29,30,30]], [2066,[31,31,32,32,31,30,30,29,30,29,30,30]], [2067,[31,32,31,32,31,30,30,30,29,29,30,31]], [2068,[31,31,31,32,31,30,30,30,29,30,29,31]], [2069,[31,31,32,31,31,31,30,29,30,29,30,30]],
[2070,[31,31,32,32,31,30,30,29,30,29,30,30]], [2071,[31,32,31,32,31,30,30,30,29,29,30,31]], [2072,[31,31,31,32,31,30,30,30,29,30,29,31]], [2073,[31,31,32,31,31,31,30,29,30,29,30,30]], [2074,[31,31,32,32,31,30,30,29,30,29,30,30]],
[2075,[31,32,31,32,31,30,30,30,29,29,30,31]], [2076,[31,31,31,32,31,30,30,30,29,30,29,31]], [2077,[31,31,32,31,31,31,30,29,30,29,30,30]], [2078,[31,31,32,32,31,30,30,29,30,29,30,30]], [2079,[31,32,31,32,31,30,30,30,29,29,30,31]],
[2080,[31,31,31,32,31,30,30,30,29,30,29,31]], [2081,[31,31,32,31,31,31,30,29,30,29,30,30]], [2082,[31,31,32,32,31,30,30,29,30,29,30,30]], [2083,[31,32,31,32,31,30,30,30,29,29,30,31]], [2084,[31,31,31,32,31,30,30,30,29,30,29,31]],
[2085,[31,31,32,31,31,31,30,29,30,29,30,30]], [2086,[31,31,32,32,31,30,30,29,30,29,30,30]], [2087,[31,32,31,32,31,30,30,30,29,29,30,31]], [2088,[31,31,31,32,31,30,30,30,29,30,29,31]], [2089,[31,31,32,31,31,31,30,29,30,29,30,30]],
[2090,[31,31,32,32,31,30,30,29,30,29,30,30]], [2091,[31,32,31,32,31,30,30,30,29,29,30,31]], [2092,[31,31,31,32,31,30,30,30,29,30,29,31]], [2093,[31,31,32,31,31,31,30,29,30,29,30,30]], [2094,[31,31,32,32,31,30,30,29,30,29,30,30]],
[2095,[31,32,31,32,31,30,30,30,29,29,30,31]], [2096,[31,31,31,32,31,30,30,30,29,30,29,31]], [2097,[31,31,32,31,31,31,30,29,30,29,30,30]], [2098,[31,31,32,32,31,30,30,29,30,29,30,30]], [2099,[31,32,31,32,31,30,30,30,29,29,30,31]]
];
const NM=['बैशाख','जेठ','असार','श्रावण','भाद्र','आश्विन','कार्तिक','मंसिर','पौष','माघ','फाल्गुन','चैत्र'];
let selCalY = 2080, selCalM = 1, selCalD = 1;

function adToBS(y,m,d){
  const ref = Date.UTC(1943, 3, 14);
  const inp = Date.UTC(y, m-1, d);
  let days = Math.round((inp - ref) / 86400000);
  for(let i=0; i<ND.length; i++){
    const[yr,mo]=ND[i];
    for(let j=0; j<12; j++){
      if(days < mo[j]) return {year:yr, month:j+1, day:days+1, monthName:NM[j]};
      days -= mo[j];
    }
  } return null;
}
function bsToAd(bsY, bsM, bsD) {
    let days = 0;
    for(let i=0; i<ND.length; i++) {
        if(ND[i][0] < bsY) {
            for(let j=0; j<12; j++) days += ND[i][1][j];
        } else if(ND[i][0] === bsY) {
            for(let j=0; j<bsM-1; j++) days += ND[i][1][j];
            break;
        }
    }
    days += (bsD - 1);
    const ref = Date.UTC(1943, 3, 14);
    return new Date(ref + days * 86400000);
}
function getBsMonthStartDayOfWeek(bsY, bsM) {
    let days = 0;
    for(let i=0; i<ND.length; i++) {
        if(ND[i][0] < bsY) {
            for(let j=0; j<12; j++) days += ND[i][1][j];
        } else if(ND[i][0] === bsY) {
            for(let j=0; j<bsM-1; j++) days += ND[i][1][j];
            break;
        }
    }
    return (3 + days) % 7;
}

function updateBSDate() {
  const adValInput = document.getElementById('current-date-ad');
  if(!adValInput) return;
  const adVal = adValInput.value;
  if(!adVal) { document.getElementById('bs-date-inp').value = ''; return; }
  const [y,m,d] = adVal.split('-').map(Number);
  const bsData = adToBS(y,m,d);
  if(bsData) {
      selCalY = bsData.year; selCalM = bsData.month; selCalD = bsData.day;
      document.getElementById('bs-date-inp').value = `📅 ${bsData.day} ${bsData.monthName} ${bsData.year}`;
      const popup = document.getElementById('np-cal-popup');
      if(popup && popup.style.display === 'block') {
          document.getElementById('np-cal-y').value = selCalY;
          document.getElementById('np-cal-m').value = selCalM;
          renderNpCal();
      }
  }
}

function populateCustomerList() {
    const list = document.getElementById('customer-list');
    if(!list) return;
    list.innerHTML = '';
    Object.keys(cloudCustomers || {}).forEach(name => {
        let option = document.createElement('option');
        option.value = name;
        list.appendChild(option);
    });
}
function initNpCal() {
    const ySel = document.getElementById('np-cal-y');
    if(!ySel) return;
    ySel.innerHTML = '';
    for(let i=0; i<ND.length; i++) ySel.innerHTML += `<option value="${ND[i][0]}">${ND[i][0]}</option>`;
    const mSel = document.getElementById('np-cal-m');
    mSel.innerHTML = '';
    NM.forEach((m, i) => mSel.innerHTML += `<option value="${i+1}">${m}</option>`);

    document.addEventListener('click', function(e) {
        const popup = document.getElementById('np-cal-popup');
        const inp = document.getElementById('bs-date-inp');
        if(popup && popup.style.display === 'block' && !popup.contains(e.target) && e.target !== inp) {
            popup.style.display = 'none';
        }
    });
}

function toggleNpCal() {
    const popup = document.getElementById('np-cal-popup');
    const inp = document.getElementById('bs-date-inp');
    if(!popup || !inp) return;
    if(popup.style.display === 'block') { popup.style.display = 'none'; } 
    else {
        document.getElementById('np-cal-y').value = selCalY;
        document.getElementById('np-cal-m').value = selCalM;
        renderNpCal();
        document.body.appendChild(popup);
        const rect = inp.getBoundingClientRect();
        popup.style.position = 'absolute';
        popup.style.top = (window.scrollY + rect.bottom + 8) + 'px';
        let calcLeft = window.scrollX + rect.right - 280;
        if (calcLeft < 10) calcLeft = 10;
        popup.style.left = calcLeft + 'px';
        popup.style.zIndex = '9999';
        popup.style.display = 'block';
    }
}
function prevNpMonth() {
    let m = parseInt(document.getElementById('np-cal-m').value, 10);
    let y = parseInt(document.getElementById('np-cal-y').value, 10);
    if(m === 1) { m = 12; y--; } else { m--; }
    if(y >= 2000) { document.getElementById('np-cal-m').value = m; document.getElementById('np-cal-y').value = y; renderNpCal(); }
}
function nextNpMonth() {
    let m = parseInt(document.getElementById('np-cal-m').value, 10);
    let y = parseInt(document.getElementById('np-cal-y').value, 10);
    if(m === 12) { m = 1; y++; } else { m++; }
    if(y <= 2099) { document.getElementById('np-cal-m').value = m; document.getElementById('np-cal-y').value = y; renderNpCal(); }
}
function renderNpCal() {
    const y = parseInt(document.getElementById('np-cal-y').value, 10);
    const m = parseInt(document.getElementById('np-cal-m').value, 10);
    const startDow = getBsMonthStartDayOfWeek(y, m);
    let totalDays = 30;
    const yData = ND.find(d => d[0] === y);
    if(yData) totalDays = yData[1][m-1];
    let html = '';
    for(let i=0; i<startDow; i++) html += `<div class="np-day empty"></div>`;
    for(let d=1; d<=totalDays; d++) {
        let isSel = (d === selCalD && y === selCalY && m === selCalM);
        html += `<div class="np-day ${isSel?'active':''}" onclick="selectNpDate(${y},${m},${d})">${d}</div>`;
    }
    const grid = document.getElementById('np-cal-grid');
    if(grid) grid.innerHTML = html;
}
function selectNpDate(y, m, d) {
    selCalY = y; selCalM = m; selCalD = d;
    document.getElementById('bs-date-inp').value = `📅 ${d} ${NM[m-1]} ${y}`;
    document.getElementById('np-cal-popup').style.display = 'none';
    const adDate = bsToAd(y, m, d);
    const mm = String(adDate.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(adDate.getUTCDate()).padStart(2, '0');
    document.getElementById('current-date-ad').value = `${adDate.getUTCFullYear()}-${mm}-${dd}`;
    throttledAutoSave();
}

const todayObj = new Date();
const tMM = String(todayObj.getMonth() + 1).padStart(2, '0');
const tDD = String(todayObj.getDate()).padStart(2, '0');
const todayStr = `${todayObj.getFullYear()}-${tMM}-${tDD}`;

window.onload = async function() {
    initNpCal();
    initSuggestionBar();
    syncQueue = await loadOutboxFromIDB();

    if(document.getElementById('current-date-ad')) document.getElementById('current-date-ad').value = todayStr;
    if(document.getElementById('cash-paid-date')) document.getElementById('cash-paid-date').value = todayStr;
    if(document.getElementById('slip-date')) document.getElementById('slip-date').value = todayStr;
    if(document.getElementById('slip-ref')) document.getElementById('slip-ref').value = 'PK-' + Math.floor(1000 + Math.random() * 9000);
    if(document.getElementById('invoice-number')) document.getElementById('invoice-number').innerText = cloudNextInvoice;

    updateBSDate();
    addRow();
    addNoteRow();
    addPokaGroup();
    clearSignature();

    try { if (sessionStorage.getItem('rkp_unlocked') === '1') unlockAppSession(); } catch (e) {}
};

function toggleDark(){
    const h=document.documentElement,d=h.getAttribute('data-theme')==='dark';
    h.setAttribute('data-theme',d?'light':'dark');
    document.getElementById('dark-btn').innerText=d?'🌙':'☀️';
}
function switchTab(name){
    document.querySelectorAll('.panel').forEach(p=>p.classList.remove('active'));
    document.querySelectorAll('.tab').forEach(t=>t.classList.remove('active'));
    document.getElementById('panel-'+name).classList.add('active');
    document.getElementById('tab-'+name).classList.add('active');
    if(name==='ledger') renderLedger(true);
    if(name==='history') renderHistory();
    if(name==='packing') renderPokaHistory();
    if(name==='inventory') renderInventoryCatalog();
}
function filterHistory(){
  const qEl = document.getElementById('history-search'); if(!qEl) return;
  const q = qEl.value.toLowerCase();
  const rows = document.querySelectorAll('#history-container .h-table tbody tr');
  rows.forEach(r => { r.style.display = r.innerText.toLowerCase().includes(q) ? '' : 'none'; });
}
function filterLedger(){
  const qEl = document.getElementById('ledger-search'); if(!qEl) return;
  const q = qEl.value.toLowerCase();
  const cards = document.querySelectorAll('#ledger-container .ledger-card');
  cards.forEach(c => { c.style.display = c.innerText.toLowerCase().includes(q) ? '' : 'none'; });
}

// ============================================================
// CAMERA BARCODE SCANNER (RAPID FIRE CONTINUOUS MODE)
// ============================================================
let scannerStream = null;
let scannerInterval = null;

const BEEP_AUDIO = new Audio('data:audio/wav;base64,UklGRl9vT19XQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YU9vT18AAAAA...');
function playScanBeep() { try { BEEP_AUDIO.cloneNode().play(); } catch(e){} }

async function openBarcodeScanner() {
    const modal = document.getElementById('scanner-modal');
    const video = document.getElementById('scanner-video');
    const status = document.getElementById('scanner-status');
    if (!modal || !video) return;
    modal.classList.add('open');

    try {
        scannerStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        video.srcObject = scannerStream;
        await video.play();

        if ('BarcodeDetector' in window) {
            const detector = new BarcodeDetector({ formats: ['qr_code', 'ean_13', 'code_128', 'code_39', 'upc_a'] });
            let lastScannedCode = '';
            let lastScanTime = 0;

            scannerInterval = setInterval(async () => {
                try {
                    const barcodes = await detector.detect(video);
                    if (barcodes && barcodes.length > 0) {
                        const rawCode = barcodes[0].rawValue;
                        const now = Date.now();
                        if (rawCode !== lastScannedCode || (now - lastScanTime > 2000)) {
                            playScanBeep();
                            handleScannedCode(rawCode, false); 
                            lastScannedCode = rawCode;
                            lastScanTime = now;
                            status.innerHTML = `<span style="color:var(--green)">✅ Scanned: ${rawCode} (Added)</span>`;
                            setTimeout(() => { if (status.innerHTML.includes('Scanned:')) status.innerText = 'Ready for next item...'; }, 1500);
                        }
                    }
                } catch (e) {}
            }, 200);
        } else {
            status.innerText = 'Camera active. Enter code manually if auto-detect fails.';
        }
    } catch (err) {
        status.innerText = 'Camera permission denied. Use manual code entry.';
    }
}

function closeBarcodeScanner() {
    if (scannerInterval) { clearInterval(scannerInterval); scannerInterval = null; }
    if (scannerStream) { scannerStream.getTracks().forEach(t => t.stop()); scannerStream = null; }
    closeModal('scanner-modal');
}

function handleScannedCode(rawCode, closeCamera = true) {
    const code = (rawCode || '').trim();
    if (!code) return;
    if (closeCamera) closeBarcodeScanner();

    const catalog = getNormalizedCatalog();
    const matched = catalog.find(c => (c.code && c.code.toLowerCase() === code.toLowerCase()) || c.name.toLowerCase() === code.toLowerCase());

    const descToUse = matched ? matched.name : code;
    const codeToUse = matched ? (matched.code || code) : code;
    const rateToUse = matched ? (matched.rate || '') : '';

    const emptyRow = Array.from(document.querySelectorAll('#invoice-items tr')).find(
        r => !r.querySelector('.item-desc').value.trim() && (parseFloat(r.querySelector('.qty').value) || 0) === 0
    );

    if (emptyRow) {
        emptyRow.querySelector('.item-desc').value = descToUse;
        emptyRow.querySelector('.item-code').value = codeToUse;
        emptyRow.querySelector('.qty').value = 1;
        if (rateToUse) emptyRow.querySelector('.rate').value = rateToUse;
        checkAndAutoFillRate(emptyRow.querySelector('.item-desc'));
    } else {
        const existingRow = Array.from(document.querySelectorAll('#invoice-items tr')).find(
            r => r.querySelector('.item-desc').value.trim().toLowerCase() === descToUse.toLowerCase()
        );
        if (existingRow) {
            const qtyInput = existingRow.querySelector('.qty');
            qtyInput.value = (parseInt(qtyInput.value, 10) || 0) + 1;
        } else {
            addRow(descToUse, 1, rateToUse, codeToUse);
            const lastRow = document.getElementById('invoice-items').lastElementChild;
            if (lastRow) checkAndAutoFillRate(lastRow.querySelector('.item-desc'));
        }
    }
    calc();
    throttledAutoSave();
}

// ============================================================
// POKA BUNDLING (ACCORDION UI)
// ============================================================
function collapseAllPokas() {
    document.querySelectorAll('details.poka-card-wrapper').forEach(p => p.removeAttribute('open'));
}

function addPokaGroup(items = null, vatVal = '') {
    const container = document.getElementById('poka-groups-container');
    if(!container) return;
    collapseAllPokas();

    const currentId = Date.now() + Math.random().toString(36).substring(2, 7);
    const div = document.createElement('details');
    div.className = 'poka-card-wrapper';
    div.setAttribute('open', '');
    div.id = `poka-wrapper-${currentId}`;

    div.innerHTML = `
        <summary>
            <div class="poka-summary-content">
                <span class="poka-header-title">📦 Poka #...</span>
                <div style="display:flex; align-items:center; gap:6px;">
                    <input type="text" class="inp poka-vat-inp" placeholder="VAT #" value="${escapeHtmlAttr(vatVal)}" style="width:85px; padding:5px 8px; font-size:0.8rem; font-weight:700; text-align:center; color:#7c3aed; background:var(--surface);" onclick="event.preventDefault();" oninput="throttledAutoSave()">
                    <button class="del-row" onclick="event.preventDefault(); removePokaGroup('${currentId}')" style="color:var(--red); font-size:0.8rem; font-weight:700; background:#fee2e2; border:1px solid #fecaca; cursor:pointer; padding:5px 9px; border-radius:6px;">✕</button>
                </div>
            </div>
        </summary>
        <div style="padding:12px; display:flex; flex-direction:column; gap:10px;" id="poka-items-tbody-${currentId}"></div>
        <div style="padding:0 12px 12px 12px;">
            <button class="btn btn-ghost" onclick="addPokaItemRow('${currentId}')" style="font-size:0.85rem; padding:8px 12px; width:100%; border:2px dashed var(--border); color:var(--accent);">+ Add Garment Breakdown</button>
        </div>
    `;
    container.appendChild(div);

    if (items && items.length > 0) {
        items.forEach(it => {
            let form = it.formula || ''; let mult = '10';
            if (form.includes('×')) {
               const parts = form.split('×');
               form = parts[0].replace(/[() ]/g, ''); mult = parts[1].trim();
            }
            addPokaItemRow(currentId, it.desc || '', form, mult);
        });
    } else {
        addPokaItemRow(currentId);
    }
    renumberPokaGroups();
    throttledAutoSave();
}

function addPokaItemRow(pokaId, desc='', formula='', mult='10') {
    const tbody = document.getElementById(`poka-items-tbody-${pokaId}`);
    if(!tbody) return;
    const div = document.createElement('div');
    div.className = 'poka-item-row';
    div.style = "background:var(--surface2); padding:12px; border-radius:10px; border:1px solid var(--border);";
    div.innerHTML = `
        <div style="display:flex; justify-content:space-between; margin-bottom:10px; gap:10px;">
            <input type="text" class="inp poka-desc-inp" placeholder="Type Garment Description..." value="${escapeHtmlAttr(desc)}" list="inventory-list" style="flex:1; font-weight:600; font-size:0.9rem; padding:10px;" oninput="throttledAutoSave()">
            <button class="del-row" onclick="this.closest('.poka-item-row').remove(); syncPokaCountValue(); throttledAutoSave();" style="padding:8px 14px; font-size:1rem; background:#fee2e2; color:#991b1b; border-radius:8px; border:none; cursor:pointer;">✕</button>
        </div>
        <div style="display:flex; align-items:center; gap:8px;">
            <input type="text" class="inp poka-formula-inp" placeholder="e.g. 11+13+5" value="${escapeHtmlAttr(formula)}" oninput="evaluatePokaRowSum(this); throttledAutoSave();" style="flex:2; font-family:'Plus Jakarta Sans', sans-serif; font-size:1rem; font-weight:600; padding:10px;">
            <span style="font-size:1.2rem; color:var(--text3); font-weight:bold;">×</span>
            <input type="number" class="inp poka-mult-inp" value="${escapeHtmlAttr(mult)}" oninput="evaluatePokaRowSum(this); throttledAutoSave();" style="flex:1; max-width:70px; font-family:'Plus Jakarta Sans', sans-serif; font-size:1rem; font-weight:600; padding:10px; text-align:center;">
            <div style="min-width:65px; text-align:right;">
                <span class="poka-row-sum-output" style="font-family:'Plus Jakarta Sans', sans-serif; font-size:1.15rem; font-weight:700; color:var(--accent);">0</span>
            </div>
        </div>
    `;
    tbody.appendChild(div);
    if(formula) evaluatePokaRowSum(div.querySelector('.poka-formula-inp'));
}

function evaluatePokaRowSum(inputElement) {
    const row = inputElement.closest('.poka-item-row');
    if(!row) return;
    const formulaVal = row.querySelector('.poka-formula-inp').value;
    const multVal = parseFloat(row.querySelector('.poka-mult-inp').value) || 1;
    const output
