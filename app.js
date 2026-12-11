// ============================================================
// RABI KAPADA PASAL - CLOUD BILLING ENGINE (v46.1 IRONCLAD)
// ============================================================

function safeGetLocal(k) { try { return localStorage.getItem(k); } catch(e) { return null; } }
function safeSetLocal(k, v) { try { localStorage.setItem(k, v); } catch(e) {} }
function escapeJsStr(str) { return String(str || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"').replace(/\n/g, '\\n'); }
function escapeHtmlAttr(str) { return String(str || '').replace(/&/g, '&amp;').replace(/'/g, '&#39;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function sanitizeCustomerKey(name) { return String(name || '').replace(/[\x00-\x1F\x7F.#$\[\]\/]/g, ' ').replace(/\s+/g, ' ').trim(); }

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
let editBillModalPaymentsSum = 0;
let pendingBill = null;
let lang = 'en';

let allBillsMap = new Map();
let allPokasMap = new Map();
let allBills = [];
let allPokas = [];

let inventoryList = [];
let inventoryLoadedFromCloud = false;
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
// INJECT ENHANCED UI CONTROLS (NO INDEX.HTML EDIT NEEDED)
// ============================================================
function injectEnhancedUIButtons() {
    const navSub = document.getElementById('nav-sub');
    if (navSub) navSub.innerText = 'Cloud Billing System v46.1';

    // 1. Add VCF Contact Import + Paste Contact buttons right below "Import from Phone Contacts"
    const contactBtn = document.querySelector('.contact-btn');
    if (contactBtn && !document.getElementById('alt-contact-tools')) {
        const wrap = document.createElement('div');
        wrap.id = 'alt-contact-tools';
        wrap.className = 'no-print';
        wrap.style.cssText = 'display:flex; gap:8px; margin:-4px 0 10px 0;';
        wrap.innerHTML = `
            <input type="file" id="vcf-file-input" accept=".vcf,text/vcard,text/x-vcard" style="display:none;">
            <button type="button" class="btn btn-ghost btn-sm" style="flex:1;" onclick="document.getElementById('vcf-file-input').click()">📁 Import .vcf Contacts</button>
            <button type="button" class="btn btn-ghost btn-sm" style="flex:1;" onclick="pasteContactFromClipboard()">📋 Paste Contact</button>
        `;
        contactBtn.insertAdjacentElement('afterend', wrap);
        const vcfInput = document.getElementById('vcf-file-input');
        if (vcfInput) vcfInput.addEventListener('change', handleVCFFileUpload);
    }

    // 2. Add "Recover from Bills" button in Item Catalog header
    const invHeader = document.querySelector('#panel-inventory .card-header');
    if (invHeader && !document.getElementById('recover-catalog-btn')) {
        const recBtn = document.createElement('button');
        recBtn.id = 'recover-catalog-btn';
        recBtn.type = 'button';
        recBtn.className = 'btn btn-green btn-sm no-print';
        recBtn.innerText = '🔄 Recover from Bills';
        recBtn.onclick = () => recoverCatalogFromBillHistory(false);
        invHeader.appendChild(recBtn);
    }
}

// ============================================================
// AUTO-SAVE DRAFT RECOVERY (FIXED - NO PHANTOM DRAFTS)
// ============================================================
const AUTOSAVE_KEY = 'nwh_autosave_draft_v45';
let isRestoringDraft = false;
let autoSaveTimer = null;

function hasRealFormContent() {
    const cust = (document.getElementById('customer-name')?.value || '').trim();
    const phone = (document.getElementById('customer-phone')?.value || '').trim();
    const addr = (document.getElementById('customer-address')?.value || '').trim();
    const vat = (document.getElementById('vat-bill-no')?.value || '').trim();
    const trans = (document.getElementById('transport-name')?.value || '').trim();
    const bilti = (document.getElementById('bilti-no')?.value || '').trim();
    const trExp = parseFloat(document.getElementById('transport-expense')?.value) || 0;
    const disc = parseFloat(document.getElementById('discount-amount')?.value) || 0;
    const paid = parseFloat(document.getElementById('cash-paid')?.value) || 0;

    if (cust || phone || addr || vat || trans || bilti || trExp > 0 || disc > 0 || paid > 0) return true;

    const hasItems = Array.from(document.querySelectorAll('#invoice-items tr')).some(r => {
        const d = (r.querySelector('.item-desc')?.value || '').trim();
        const q = parseFloat(r.querySelector('.qty')?.value) || 0;
        const rt = parseFloat(r.querySelector('.rate')?.value) || 0;
        return d !== '' || q > 0 || rt > 0;
    });
    if (hasItems) return true;

    const hasPokas = Array.from(document.querySelectorAll('.poka-item-row')).some(r => {
        const d = (r.querySelector('.poka-desc-inp')?.value || '').trim();
        const f = (r.querySelector('.poka-formula-inp')?.value || '').trim();
        return d !== '' || f !== '';
    });
    return hasPokas;
}

function throttledAutoSave() {
    if (editBillKey || isRestoringDraft) return;
    if (autoSaveTimer) clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(() => {
        autoSaveTimer = null;
        if (editBillKey || isRestoringDraft) return;
        if (!hasRealFormContent()) {
            safeSetLocal(AUTOSAVE_KEY, '');
            return;
        }
        const draft = extractPendingBillData();
        draft.customer = (document.getElementById('customer-name')?.value || '').trim();
        safeSetLocal(AUTOSAVE_KEY, JSON.stringify(draft));
    }, 1500);
}

function autoSaveState() {
    throttledAutoSave();
}

function clearAutoSave() {
    if (autoSaveTimer) {
        clearTimeout(autoSaveTimer);
        autoSaveTimer = null;
    }
    safeSetLocal(AUTOSAVE_KEY, '');
}

function checkAndRestoreAutoSave() {
    const saved = safeGetLocal(AUTOSAVE_KEY);
    if (!saved) return;
    try {
        const draft = JSON.parse(saved);
        const realCustomer = (draft.customer || '').trim();
        const isFakeDefault = realCustomer === 'Walk-in Customer' &&
            (!draft.items || draft.items.length === 0) &&
            (!draft.pokaDetails || draft.pokaDetails.length === 0) &&
            (parseFloat(draft.billAmount) || 0) === 0;

        if (isFakeDefault) {
            clearAutoSave();
            return;
        }

        const hasData = (draft.items && draft.items.length > 0) ||
            (draft.pokaDetails && draft.pokaDetails.length > 0) ||
            (realCustomer && realCustomer !== 'Walk-in Customer') ||
            (parseFloat(draft.billAmount) || 0) > 0;

        if (!hasData) {
            clearAutoSave();
            return;
        }

        if (confirm("Found an unsaved invoice draft from your last session. Do you want to recover it?")) {
            isRestoringDraft = true;

            document.getElementById('customer-name').value = realCustomer === 'Walk-in Customer' ? '' : realCustomer;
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
            if (notesContainer) {
                notesContainer.innerHTML = '';
                if (draft.billNotes && draft.billNotes.length > 0) {
                    draft.billNotes.forEach(n => addNoteRow(n.date, n.text));
                } else { addNoteRow(); }
            }

            const pokaContainer = document.getElementById('poka-groups-container');
            if (pokaContainer) {
                pokaContainer.innerHTML = '';
                if (draft.pokaDetails && draft.pokaDetails.length > 0) {
                    draft.pokaDetails.forEach(group => addPokaGroup(group.items, group.vat || '', true));
                } else {
                    addPokaGroup(null, '', true);
                }
            }

            if (realCustomer && realCustomer !== 'Walk-in Customer') triggerCustomerAutoFill();
            calc();
            isRestoringDraft = false;
        } else {
            clearAutoSave();
        }
    } catch (e) {
        clearAutoSave();
    }
}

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
const fbConfig = {
    apiKey: "AIzaSyAwKhnpjyS6sqIuwjmP3idhE3b7kftRy9w",
    authDomain: "nwh-bills.firebaseapp.com",
    databaseURL: "https://nwh-bills-default-rtdb.firebaseio.com/",
    projectId: "nwh-bills"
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
    populateCustomerList();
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

function initFB() {
    try {
        if (typeof firebase === 'undefined') return;
        if (!firebase.apps.length) firebase.initializeApp(fbConfig);
        db = firebase.database();

        if (firebase.auth) {
            firebase.auth().signInAnonymously().then(() => {
                injectUIDHelper();
                startDatabaseListeners();
            }).catch(() => startDatabaseListeners());
        } else {
            startDatabaseListeners();
        }
    } catch(e) { console.error(e); }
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
    db.ref('.info/connected').on('value', s => {
        if (s.val() === true) { fbReady = true; processSyncQueue(); }
        else { fbReady = false; updateSyncBadge(); }
    });

    db.ref('nwh/nextInvoiceNumber').on('value', s => {
        const v = parseInt(s.val(), 10);
        if (v && !isNaN(v)) {
            cloudNextInvoice = Math.max(cloudNextInvoice, v);
            safeSetLocal('nwh_next_inv', String(cloudNextInvoice));
            if (!editBillKey) {
                const el = document.getElementById('invoice-number');
                if (el) el.innerText = cloudNextInvoice;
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
    custRef.off();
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
    invRef.on('value', s => {
        const val = s.val();
        inventoryLoadedFromCloud = true;
        if (Array.isArray(val)) inventoryList = val;
        else if (val && typeof val === 'object') inventoryList = Object.values(val);
        else inventoryList = [];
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
            if (b.key) {
                allBillsMap.set(b.key, b);
                if (!b.key.startsWith('local_')) {
                    queueDatabaseWrite('nwh/bills/' + b.key, 'update', {
                        prevBalance: b.prevBalance,
                        grandTotal: b.grandTotal,
                        remaining: b.remaining,
                        paid: b.paid
                    });
                }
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
    scheduleRender();
    alert(`✅ Ledger reconciled! ${custName} balance is now NRS ${targetBal.toLocaleString('en-IN')}.`);
}

// ============================================================
// CUSTOMER-SPECIFIC SMART PRICING ENGINE
// ============================================================
function findMatchedCustomerKey(rawName) {
    const clean = (rawName || '').trim().toLowerCase();
    if (!clean || clean === 'walk-in customer') return null;
    for (const key in cloudCustomers) {
        if (key.toLowerCase() === clean) return key;
    }
    return null;
}

function getCustomerItemRate(custName, itemDesc) {
    const descClean = (itemDesc || '').trim();
    if (!descClean) return { rate: '', source: '' };
    const descLower = descClean.toLowerCase();
    const rateKey = sanitizeCustomerKey(descClean).toLowerCase();
    const matchedCust = findMatchedCustomerKey(custName) || ((custName || '').trim() !== 'Walk-in Customer' ? (custName || '').trim() : null);

    if (matchedCust) {
        // 1. Check explicitly saved customer customRates
        const cu = cloudCustomers[matchedCust];
        if (cu && cu.customRates && cu.customRates[rateKey] !== undefined && cu.customRates[rateKey] !== '') {
            return { rate: String(cu.customRates[rateKey]), source: 'customer' };
        }

        // 2. Retroactively scan past bills (newest first) for this customer's last agreed rate
        const custLower = matchedCust.toLowerCase();
        for (let i = allBills.length - 1; i >= 0; i--) {
            const b = allBills[i];
            if (!b || !b.customer || b.customer.toLowerCase() !== custLower) continue;
            if (!Array.isArray(b.items)) continue;
            for (let j = b.items.length - 1; j >= 0; j--) {
                const it = b.items[j];
                if (it && (it.desc || '').trim().toLowerCase() === descLower) {
                    const r = parseFloat(it.rate) || 0;
                    if (r > 0) return { rate: String(r), source: 'customer' };
                }
            }
        }
    }

    // 3. Fallback to Catalog Base Wholesale Rate
    const catalog = getNormalizedCatalog();
    const matchedCat = catalog.find(c => c.name.toLowerCase() === descLower);
    if (matchedCat && matchedCat.rate) {
        return { rate: String(matchedCat.rate), source: 'catalog' };
    }
    return { rate: '', source: '' };
}

function saveCustomerCustomRates(custName, items) {
    if (!custName || custName === 'Walk-in Customer' || !Array.isArray(items)) return;
    if (!cloudCustomers[custName]) cloudCustomers[custName] = { balance: "0", openingBalance: "0" };
    if (!cloudCustomers[custName].customRates || typeof cloudCustomers[custName].customRates !== 'object') {
        cloudCustomers[custName].customRates = {};
    }
    let changed = false;
    items.forEach(it => {
        const desc = (it.desc || '').trim();
        const rate = parseFloat(it.rate) || 0;
        if (desc && rate > 0) {
            const rKey = sanitizeCustomerKey(desc).toLowerCase();
            if (rKey && cloudCustomers[custName].customRates[rKey] !== String(rate)) {
                cloudCustomers[custName].customRates[rKey] = String(rate);
                changed = true;
            }
        }
    });
    if (changed) {
        queueDatabaseWrite('nwh/customers/' + custName + '/customRates', 'update', cloudCustomers[custName].customRates);
    }
}

function getAllCustomerRatesSummary(custName) {
    const rateMap = new Map();
    const custBills = getCustomerBillsChronological(custName);
    custBills.forEach(b => {
        if (!Array.isArray(b.items)) return;
        b.items.forEach(it => {
            const desc = (it.desc || '').trim();
            const r = parseFloat(it.rate) || 0;
            if (desc && r > 0) rateMap.set(desc.toLowerCase(), { name: desc, rate: r });
        });
    });
    const cu = cloudCustomers[custName];
    if (cu && cu.customRates && typeof cu.customRates === 'object') {
        Object.entries(cu.customRates).forEach(([k, v]) => {
            const r = parseFloat(v) || 0;
            if (r > 0) {
                const existing = rateMap.get(k);
                rateMap.set(k, { name: existing ? existing.name : k, rate: r });
            }
        });
    }
    return Array.from(rateMap.values());
}

// ============================================================
// CUSTOMER AUTO-FILL, CONTACT IMPORT (.VCF + PASTE + PICKER) & SEARCH
// ============================================================
function triggerCustomerAutoFill() {
    const nameEl = document.getElementById('customer-name');
    if (!nameEl) return;
    const rawName = nameEl.value.trim();
    if (!rawName) return;

    const matchedKey = findMatchedCustomerKey(rawName);
    const cu = matchedKey ? cloudCustomers[matchedKey] : null;

    if (cu) {
        document.getElementById('customer-phone').value = cu.phone || '';
        document.getElementById('customer-address').value = cu.address || '';
        if (!editBillKey) {
            const instantTrueBal = getCustomerTrueBalance(matchedKey);
            document.getElementById('prev-balance').value = instantTrueBal;
            calc();
        }
    }

    // Re-evaluate item rates for this customer (without overwriting manually typed rates)
    document.querySelectorAll('#invoice-items .item-desc').forEach(el => {
        if (el.value.trim()) checkAndAutoFillRate(el, true);
    });
}

function applyImportedContactToForm(cName, cPhone, cAddress = '') {
    const cleanName = sanitizeCustomerKey(cName);
    const cleanPhone = String(cPhone || '').replace(/[^0-9+]/g, '');
    const finalDisplayName = cleanName || cleanPhone;
    if (!finalDisplayName) return false;

    const matchedKey = findMatchedCustomerKey(finalDisplayName) || finalDisplayName;

    if (!cloudCustomers[matchedKey]) {
        cloudCustomers[matchedKey] = { balance: "0", openingBalance: "0", phone: "", address: "" };
    }
    if (cleanPhone) cloudCustomers[matchedKey].phone = cleanPhone;
    if (cAddress) cloudCustomers[matchedKey].address = cAddress;

    document.getElementById('customer-name').value = matchedKey;
    document.getElementById('customer-phone').value = cleanPhone || cloudCustomers[matchedKey].phone || '';
    document.getElementById('customer-address').value = cAddress || cloudCustomers[matchedKey].address || '';

    if (!editBillKey) {
        document.getElementById('prev-balance').value = getCustomerTrueBalance(matchedKey);
        calc();
    }

    document.querySelectorAll('#invoice-items .item-desc').forEach(el => {
        if (el.value.trim()) checkAndAutoFillRate(el, true);
    });

    queueDatabaseWrite('nwh/customers/' + matchedKey, 'set', cloudCustomers[matchedKey]);
    populateCustomerList();
    scheduleRender();

    const searchBox = document.getElementById('db-search');
    if (searchBox) {
        searchBox.placeholder = `✅ ${matchedKey} imported!`;
        setTimeout(() => { searchBox.placeholder = "🔍 Search cloud database..."; }, 3000);
    }
    autoSaveState();
    return true;
}

async function pickPhoneContact() {
    if (!('contacts' in navigator && 'ContactsManager' in window)) {
        alert("Native Contact Picker isn't supported here. Use '📁 Import .vcf Contacts' or '📋 Paste Contact' right below.");
        return;
    }
    try {
        const supported = (typeof navigator.contacts.getProperties === 'function')
            ? await navigator.contacts.getProperties()
            : ['name', 'tel'];
        const props = ['name', 'tel'].filter(p => supported.includes(p));
        if (props.length === 0) {
            alert("⚠️ Browser blocked contact fields. Use '📁 Import .vcf Contacts' or '📋 Paste Contact' below.");
            return;
        }

        const contacts = await navigator.contacts.select(props, { multiple: false });
        if (!contacts || contacts.length === 0) {
            alert("⚠️ Chrome returned an empty contact (known Android Chrome bug).\n\nUse '📁 Import .vcf Contacts' to import your phonebook once, or '📋 Paste Contact' right below.");
            return;
        }

        const contact = contacts[0] || {};
        const nameList = Array.isArray(contact.name) ? contact.name : (contact.name ? [contact.name] : []);
        const rawName = nameList.find(n => n && String(n).trim() !== '') || '';

        let cPhone = '';
        const telList = Array.isArray(contact.tel) ? contact.tel : (contact.tel ? [contact.tel] : []);
        for (const t of telList) {
            const cleaned = String(t || '').replace(/[^0-9+]/g, '');
            if (cleaned) { cPhone = cleaned; break; }
        }

        if (!applyImportedContactToForm(rawName, cPhone)) {
            alert("⚠️ Selected contact had no readable name or phone number.");
        }
    } catch (ex) {
        if (ex && ex.name !== 'AbortError') {
            alert("⚠️ Contact picker error: " + ex.message + "\nUse '📁 Import .vcf Contacts' or '📋 Paste Contact' below.");
        }
    }
}

function decodeQuotedPrintableUTF8(str) {
    try {
        const bytes = [];
        for (let i = 0; i < str.length; i++) {
            if (str[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(str.substr(i + 1, 2))) {
                bytes.push(parseInt(str.substr(i + 1, 2), 16));
                i += 2;
            } else {
                bytes.push(str.charCodeAt(i));
            }
        }
        return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
    } catch (e) {
        return str;
    }
}

function parseVCardText(rawText) {
    const text = String(rawText || '')
        .replace(/=\r?\n/g, '')          // Quoted-printable soft breaks
        .replace(/\r?\n[ \t]/g, '');     // Standard vCard line folding

    const cards = text.split(/BEGIN:VCARD/i).slice(1);
    const results = [];

    cards.forEach(block => {
        const lines = block.split(/\r?\n/);
        let fn = '', nFallback = '', phone = '', address = '';

        lines.forEach(line => {
            const colonIdx = line.indexOf(':');
            if (colonIdx === -1) return;
            const meta = line.slice(0, colonIdx).toUpperCase();
            let val = line.slice(colonIdx + 1).trim();
            if (!val) return;

            if (meta.includes('QUOTED-PRINTABLE')) {
                val = decodeQuotedPrintableUTF8(val);
            }

            if (meta === 'FN' || meta.startsWith('FN;')) {
                if (!fn) fn = val;
            } else if (meta === 'N' || meta.startsWith('N;')) {
                if (!nFallback) {
                    const parts = val.split(';').map(s => s.trim()).filter(Boolean);
                    if (parts.length >= 2) nFallback = (parts[1] + ' ' + parts[0]).trim();
                    else if (parts.length === 1) nFallback = parts[0];
                }
            } else if (meta === 'TEL' || meta.startsWith('TEL;') || meta.includes('.TEL')) {
                if (!phone) {
                    const cleaned = val.replace(/[^0-9+]/g, '');
                    if (cleaned) phone = cleaned;
                }
            } else if (meta === 'ADR' || meta.startsWith('ADR;')) {
                if (!address) {
                    address = val.split(';').map(s => s.trim()).filter(Boolean).join(', ');
                }
            }
        });

        const finalName = sanitizeCustomerKey(fn || nFallback);
        if (finalName || phone) {
            results.push({ name: finalName || phone, phone, address });
        }
    });

    return results;
}

function handleVCFFileUpload(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
        const parsed = parseVCardText(e.target.result);
        event.target.value = '';

        if (parsed.length === 0) {
            alert("⚠️ No readable contacts found in that .vcf file.");
            return;
        }

        if (parsed.length === 1) {
            const c = parsed[0];
            applyImportedContactToForm(c.name, c.phone, c.address);
            alert(`✅ Imported ${c.name} (${c.phone || 'no number'})`);
            return;
        }

        if (!confirm(`Found ${parsed.length} contacts in "${file.name}".\n\nImport all into your Cloud Customer Ledger & Search? (Existing balances will NOT be overwritten)`)) {
            return;
        }

        const batchUpdates = {};
        let addedCount = 0;
        let updatedCount = 0;

        parsed.forEach(c => {
            const matchedKey = findMatchedCustomerKey(c.name) || c.name;
            if (!cloudCustomers[matchedKey]) {
                cloudCustomers[matchedKey] = {
                    balance: "0",
                    openingBalance: "0",
                    phone: c.phone || "",
                    address: c.address || ""
                };
                batchUpdates[matchedKey] = cloudCustomers[matchedKey];
                addedCount++;
            } else {
                let touched = false;
                if (c.phone && !cloudCustomers[matchedKey].phone) {
                    cloudCustomers[matchedKey].phone = c.phone;
                    touched = true;
                }
                if (c.address && !cloudCustomers[matchedKey].address) {
                    cloudCustomers[matchedKey].address = c.address;
                    touched = true;
                }
                if (touched) {
                    batchUpdates[matchedKey] = cloudCustomers[matchedKey];
                    updatedCount++;
                }
            }
        });

        if (Object.keys(batchUpdates).length > 0) {
            queueDatabaseWrite('nwh/customers', 'update', batchUpdates);
            populateCustomerList();
            scheduleRender();
        }
        alert(`✅ Bulk import complete!\n• Added: ${addedCount} new contacts\n• Updated: ${updatedCount} existing contacts\n\nYou can now search any of them in "Search cloud database..."`);
    };
    reader.readAsText(file);
}

async function pasteContactFromClipboard() {
    let raw = '';
    if (navigator.clipboard && navigator.clipboard.readText) {
        try { raw = (await navigator.clipboard.readText() || '').trim(); } catch (e) {}
    }
    if (!raw) {
        raw = prompt("Paste contact name & phone (e.g. Bipson Collection Kohalpur 9845071700):");
        if (!raw) return;
    }

    // Extract phone number (7-15 digits, optional + / spaces / dashes)
    const phoneMatch = raw.match(/(?:\+?\d[\d\s\-]{6,16}\d)/);
    let phone = '';
    let namePart = raw;
    if (phoneMatch) {
        phone = phoneMatch[0].replace(/[^0-9+]/g, '');
        namePart = raw.replace(phoneMatch[0], ' ').replace(/[:,\-\n\r]+/g, ' ').replace(/\s+/g, ' ').trim();
    }

    if (!namePart && !phone) {
        alert("⚠️ Could not read a contact name or phone number.");
        return;
    }

    applyImportedContactToForm(namePart || phone, phone);
}

function saveCustomerOnly() {
    const name = document.getElementById('customer-name').value.trim();
    if (!name) { alert("Enter a customer name first."); return; }
    const safeName = sanitizeCustomerKey(name);
    const phone = document.getElementById('customer-phone').value.trim();
    const address = document.getElementById('customer-address').value.trim();

    if (!cloudCustomers[safeName]) cloudCustomers[safeName] = { balance: "0", openingBalance: "0" };
    cloudCustomers[safeName].phone = phone;
    cloudCustomers[safeName].address = address;

    document.getElementById('customer-name').value = safeName;
    queueDatabaseWrite('nwh/customers/' + safeName, 'set', cloudCustomers[safeName]);
    populateCustomerList();
    scheduleRender();
    alert(`✅ Saved details for ${safeName}`);
}

const debouncedSearchDB = debounce(() => {
    const q = document.getElementById('db-search').value.toLowerCase().trim();
    const res = document.getElementById('search-results');
    if (!q) { res.style.display = 'none'; return; }

    let html = '';
    let custMatches = 0;
    Object.keys(cloudCustomers || {}).forEach(c => {
        if (custMatches >= 25) return;
        const phone = String(cloudCustomers[c]?.phone || '');
        if (c.toLowerCase().includes(q) || (phone && phone.toLowerCase().includes(q))) {
            html += `<div class="sr-item" onclick="document.getElementById('customer-name').value='${escapeJsStr(c)}'; triggerCustomerAutoFill(); document.getElementById('db-search').value=''; document.getElementById('search-results').style.display='none';"><span>👤 ${escapeHtmlAttr(c)}</span><small style="color:var(--text3)">${escapeHtmlAttr(phone)}</small></div>`;
            custMatches++;
        }
    });
    let billMatches = 0;
    for (let i = allBills.length - 1; i >= 0 && billMatches < 15; i--) {
        const b = allBills[i];
        if (String(b.invoiceNum || '').includes(q) || String(b.customer || '').toLowerCase().includes(q)) {
            html += `<div class="sr-item" onclick="loadBillForEdit('${b.key}'); document.getElementById('db-search').value=''; document.getElementById('search-results').style.display='none';">🧾 Invoice #${escapeHtmlAttr(b.invoiceNum)} - ${escapeHtmlAttr(b.customer)}</div>`;
            billMatches++;
        }
    }

    if (html) {
        res.innerHTML = html;
        res.style.display = 'block';
    } else {
        res.innerHTML = '<div style="padding:10px;text-align:center;color:var(--text3);font-size:0.8rem;">No results found</div>';
        res.style.display = 'block';
    }
}, 250);

// ============================================================
// CATALOG NORMALIZATION, RECOVERY & INVENTORY MANAGEMENT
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

function recoverCatalogFromBillHistory(silent = false) {
    if (!Array.isArray(allBills) || allBills.length === 0) {
        if (!silent) alert("⚠️ No bills loaded yet. Wait for '🟢 Synced' and tap again.");
        return;
    }

    const mergedMap = new Map();

    // 1. Seed from all past bills (oldest -> newest so latest rate/code wins)
    allBills.forEach(b => {
        if (!b || !Array.isArray(b.items)) return;
        b.items.forEach(it => {
            const desc = (it.desc || '').trim();
            if (!desc || desc.toLowerCase() === 'item') return;
            const key = desc.toLowerCase();
            const prev = mergedMap.get(key) || { name: desc, code: '', rate: '', category: '' };
            const rateNum = parseFloat(it.rate) || 0;
            mergedMap.set(key, {
                name: desc,
                code: (it.code || '').trim() || prev.code,
                rate: rateNum > 0 ? String(rateNum) : prev.rate,
                category: prev.category
            });
        });
    });

    // 2. Overlay current catalog items so existing tags/rates are preserved
    let existingCount = 0;
    getNormalizedCatalog().forEach(it => {
        existingCount++;
        const key = it.name.toLowerCase();
        const prev = mergedMap.get(key);
        mergedMap.set(key, {
            name: it.name,
            code: it.code || (prev ? prev.code : ''),
            rate: it.rate || (prev ? prev.rate : ''),
            category: it.category || (prev ? prev.category : '')
        });
    });

    const recoveredList = Array.from(mergedMap.values()).sort((a, b) => a.name.localeCompare(b.name));
    const newlyAdded = Math.max(0, recoveredList.length - existingCount);

    inventoryList = recoveredList;
    inventoryLoadedFromCloud = true;
    safeSetLocal('nwh_inventory', JSON.stringify(inventoryList));
    renderInventory();
    renderInventoryCatalog();
    buildCategoryFilters();
    queueDatabaseWrite('nwh/inventory', 'set', inventoryList);

    if (!silent) {
        alert(`✅ Catalog recovered!\n• Total items now: ${recoveredList.length}\n• Restored from past bills: ${newlyAdded}`);
    }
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
    if (!container) return;
    const catalog = getNormalizedCatalog();
    if (catalog.length === 0) {
        container.innerHTML = `<div class="empty-state">No items in catalog.<br><br><button class="btn btn-green btn-sm" onclick="recoverCatalogFromBillHistory(false)">🔄 Recover from Bill History</button></div>`;
        return;
    }
    let html = `<table class="h-table"><thead><tr><th>Item</th><th>Code</th><th>Base Rate</th><th>Action</th></tr></thead><tbody>`;
    catalog.forEach((it) => {
        html += `<tr>
            <td><strong>${escapeHtmlAttr(it.name)}</strong>${it.category ? `<br><span style="font-size:10px;color:var(--text3)">${escapeHtmlAttr(it.category)}</span>` : ''}</td>
            <td>${escapeHtmlAttr(it.code || '—')}</td>
            <td>NRS ${escapeHtmlAttr(it.rate || '—')}</td>
            <td><button class="btn btn-red btn-sm" onclick="deleteCatalogItem('${escapeJsStr(it.name)}')">🗑️</button></td>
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

    if (!name) { alert("Garment description is required"); return; }

    const target = name.toLowerCase();
    const idx = (inventoryList || []).findIndex(raw => {
        const norm = normalizeCatalogItem(raw);
        return norm && norm.name.toLowerCase() === target;
    });
    const newItem = { name, code, rate, category: cat };
    if (idx >= 0) inventoryList[idx] = newItem;
    else inventoryList.push(newItem);

    safeSetLocal('nwh_inventory', JSON.stringify(inventoryList));
    renderInventory();
    renderInventoryCatalog();
    buildCategoryFilters();
    queueDatabaseWrite('nwh/inventory', 'set', inventoryList);

    document.getElementById('new-item-catalog-input').value = '';
    document.getElementById('new-item-code-input').value = '';
    document.getElementById('new-item-rate-input').value = '';
    document.getElementById('new-item-cat-input').value = '';

    alert("✅ Saved to catalog");
}

function deleteCatalogItem(itemName) {
    if (!itemName) return;
    if (confirm(`Delete "${itemName}" from catalog?`)) {
        const target = itemName.toLowerCase();
        inventoryList = (inventoryList || []).filter(raw => {
            const norm = normalizeCatalogItem(raw);
            return norm && norm.name.toLowerCase() !== target;
        });
        safeSetLocal('nwh_inventory', JSON.stringify(inventoryList));
        renderInventory();
        renderInventoryCatalog();
        buildCategoryFilters();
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
    // SAFETY LOCK: Never overwrite cloud inventory before Firebase has loaded the existing catalog
    if (!inventoryLoadedFromCloud) return;

    let changed = false;
    const catalog = getNormalizedCatalog();
    const catalogNames = catalog.map(c => c.name.toLowerCase());

    items.forEach(it => {
        const desc = (it.desc || '').trim();
        if (desc && desc.toLowerCase() !== 'item' && !catalogNames.includes(desc.toLowerCase())) {
            inventoryList.push({ name: desc, code: it.code || '', rate: it.rate || '', category: '' });
            catalogNames.push(desc.toLowerCase());
            changed = true;
        }
    });
    if (changed) {
        safeSetLocal('nwh_inventory', JSON.stringify(inventoryList));
        renderInventory();
        renderInventoryCatalog();
        buildCategoryFilters();
        queueDatabaseWrite('nwh/inventory', 'set', inventoryList);
    }
}

// ============================================================
// CATEGORY FILTERS & LIVE SUGGESTION BAR (SHOWS CUSTOMER RATES)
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
    if (!bar) return;

    const query = (target.value || '').trim().toLowerCase();
    const isCustomerField = (target.id === 'customer-name' || target.id === 'slip-customer');

    if (isCustomerField) {
        bar.innerHTML = '';
        const custNames = Object.keys(cloudCustomers || {});
        const filtered = query
            ? custNames.filter(n => n.toLowerCase().includes(query) || String(cloudCustomers[n]?.phone || '').includes(query))
            : custNames;
        if (filtered.length === 0) { bar.style.display = 'none'; return; }

        filtered.slice(0, 15).forEach(name => {
            const btn = document.createElement('button');
            btn.className = 's-btn';
            const baki = getCustomerTrueBalance(name);
            btn.innerHTML = `<span>${escapeHtmlAttr(name)}</span>${baki > 0 ? `<small>Due: ${baki}</small>` : ''}`;

            btn.onmousedown = (e) => e.preventDefault();
            btn.ontouchstart = (e) => e.preventDefault();

            btn.onclick = () => {
                target.value = name;
                triggerCustomerAutoFill();
                bar.style.display = 'none';
                autoSaveState();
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

        const currentCust = (document.getElementById('customer-name')?.value || '').trim();

        filtered.slice(0, 15).forEach(it => {
            const btn = document.createElement('button');
            btn.className = 's-btn';
            const rateInfo = getCustomerItemRate(currentCust, it.name);
            let metaHtml = '';
            const parts = [];
            if (it.code) parts.push(escapeHtmlAttr(it.code));
            if (rateInfo.rate) {
                if (rateInfo.source === 'customer') {
                    parts.push(`<span style="color:#34d399;font-weight:700;">★ Rs.${escapeHtmlAttr(rateInfo.rate)}</span>`);
                } else {
                    parts.push(`Rs.${escapeHtmlAttr(rateInfo.rate)}`);
                }
            }
            if (parts.length) metaHtml = `<small>${parts.join(' • ')}</small>`;
            btn.innerHTML = `<span>${escapeHtmlAttr(it.name)}</span>${metaHtml}`;

            btn.onmousedown = (e) => e.preventDefault();
            btn.ontouchstart = (e) => e.preventDefault();

            btn.onclick = () => {
                target.value = it.name;
                if (target.classList.contains('item-desc')) {
                    const row = target.closest('tr');
                    const rateInp = row ? row.querySelector('.rate') : null;
                    if (rateInp) rateInp.dataset.manualRate = 'false';
                    checkAndAutoFillRate(target, true);
                }
                if (target.classList.contains('poka-desc-inp')) syncPokaCountValue();
                bar.style.display = 'none';
                autoSaveState();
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

function applyLang() { document.querySelectorAll('.L[data-k]').forEach(el => { const k = el.getAttribute('data-k'); if (STR[lang][k]) el.textContent = STR[lang][k]; }); }
function toggleLang() {
    lang = lang === 'en' ? 'np' : 'en';
    document.getElementById('lang-btn').textContent = lang === 'en' ? 'नेपाली' : 'English';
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
const NM = ['बैशाख','जेठ','असार','श्रावण','भाद्र','आश्विन','कार्तिक','मंसिर','पौष','माघ','फाल्गुन','चैत्र'];
let selCalY = 2080, selCalM = 1, selCalD = 1;

function adToBS(y, m, d) {
    const ref = Date.UTC(1943, 3, 14);
    const inp = Date.UTC(y, m - 1, d);
    let days = Math.round((inp - ref) / 86400000);
    for (let i = 0; i < ND.length; i++) {
        const [yr, mo] = ND[i];
        for (let j = 0; j < 12; j++) {
            if (days < mo[j]) return { year: yr, month: j + 1, day: days + 1, monthName: NM[j] };
            days -= mo[j];
        }
    }
    return null;
}
function bsToAd(bsY, bsM, bsD) {
    let days = 0;
    for (let i = 0; i < ND.length; i++) {
        if (ND[i][0] < bsY) {
            for (let j = 0; j < 12; j++) days += ND[i][1][j];
        } else if (ND[i][0] === bsY) {
            for (let j = 0; j < bsM - 1; j++) days += ND[i][1][j];
            break;
        }
    }
    days += (bsD - 1);
    const ref = Date.UTC(1943, 3, 14);
    return new Date(ref + days * 86400000);
}
function getBsMonthStartDayOfWeek(bsY, bsM) {
    let days = 0;
    for (let i = 0; i < ND.length; i++) {
        if (ND[i][0] < bsY) {
            for (let j = 0; j < 12; j++) days += ND[i][1][j];
        } else if (ND[i][0] === bsY) {
            for (let j = 0; j < bsM - 1; j++) days += ND[i][1][j];
            break;
        }
    }
    return (3 + days) % 7;
}

function updateBSDate() {
    const adValInput = document.getElementById('current-date-ad');
    if (!adValInput) return;
    const adVal = adValInput.value;
    if (!adVal) { document.getElementById('bs-date-inp').value = ''; return; }
    const [y, m, d] = adVal.split('-').map(Number);
    const bsData = adToBS(y, m, d);
    if (bsData) {
        selCalY = bsData.year; selCalM = bsData.month; selCalD = bsData.day;
        document.getElementById('bs-date-inp').value = `📅 ${bsData.day} ${bsData.monthName} ${bsData.year}`;
        const popup = document.getElementById('np-cal-popup');
        if (popup && popup.style.display === 'block') {
            document.getElementById('np-cal-y').value = selCalY;
            document.getElementById('np-cal-m').value = selCalM;
            renderNpCal();
        }
    }
}

function populateCustomerList() {
    const list = document.getElementById('customer-list');
    if (list) {
        list.innerHTML = '';
        Object.keys(cloudCustomers || {}).sort().forEach(name => {
            const option = document.createElement('option');
            option.value = name;
            list.appendChild(option);
        });
    }
    const tList = document.getElementById('transport-list');
    if (tList) {
        const transports = new Set();
        (allBills || []).forEach(b => { if (b && b.transportName) transports.add(b.transportName.trim()); });
        (allPokas || []).forEach(p => { if (p && p.transport) transports.add(p.transport.trim()); });
        tList.innerHTML = '';
        Array.from(transports).sort().forEach(t => {
            const option = document.createElement('option');
            option.value = t;
            tList.appendChild(option);
        });
    }
}

function initNpCal() {
    const ySel = document.getElementById('np-cal-y');
    if (!ySel) return;
    ySel.innerHTML = '';
    for (let i = 0; i < ND.length; i++) ySel.innerHTML += `<option value="${ND[i][0]}">${ND[i][0]}</option>`;
    const mSel = document.getElementById('np-cal-m');
    mSel.innerHTML = '';
    NM.forEach((m, i) => mSel.innerHTML += `<option value="${i + 1}">${m}</option>`);

    document.addEventListener('click', function(e) {
        const popup = document.getElementById('np-cal-popup');
        const inp = document.getElementById('bs-date-inp');
        if (popup && popup.style.display === 'block' && !popup.contains(e.target) && e.target !== inp) {
            popup.style.display = 'none';
        }
    });
}

function toggleNpCal() {
    const popup = document.getElementById('np-cal-popup');
    const inp = document.getElementById('bs-date-inp');
    if (!popup || !inp) return;
    if (popup.style.display === 'block') { popup.style.display = 'none'; }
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
    if (m === 1) { m = 12; y--; } else { m--; }
    if (y >= 2000) { document.getElementById('np-cal-m').value = m; document.getElementById('np-cal-y').value = y; renderNpCal(); }
}
function nextNpMonth() {
    let m = parseInt(document.getElementById('np-cal-m').value, 10);
    let y = parseInt(document.getElementById('np-cal-y').value, 10);
    if (m === 12) { m = 1; y++; } else { m++; }
    if (y <= 2099) { document.getElementById('np-cal-m').value = m; document.getElementById('np-cal-y').value = y; renderNpCal(); }
}
function renderNpCal() {
    const y = parseInt(document.getElementById('np-cal-y').value, 10);
    const m = parseInt(document.getElementById('np-cal-m').value, 10);
    const startDow = getBsMonthStartDayOfWeek(y, m);
    let totalDays = 30;
    const yData = ND.find(d => d[0] === y);
    if (yData) totalDays = yData[1][m - 1];
    let html = '';
    for (let i = 0; i < startDow; i++) html += `<div class="np-day empty"></div>`;
    for (let d = 1; d <= totalDays; d++) {
        let isSel = (d === selCalD && y === selCalY && m === selCalM);
        html += `<div class="np-day ${isSel ? 'active' : ''}" onclick="selectNpDate(${y},${m},${d})">${d}</div>`;
    }
    const grid = document.getElementById('np-cal-grid');
    if (grid) grid.innerHTML = html;
}
function selectNpDate(y, m, d) {
    selCalY = y; selCalM = m; selCalD = d;
    document.getElementById('bs-date-inp').value = `📅 ${d} ${NM[m - 1]} ${y}`;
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
    injectEnhancedUIButtons();
    initNpCal();
    initSuggestionBar();
    syncQueue = await loadOutboxFromIDB();

    const cachedInv = safeGetLocal('nwh_inventory');
    if (cachedInv) {
        try {
            const parsed = JSON.parse(cachedInv);
            if (Array.isArray(parsed)) {
                inventoryList = parsed;
                renderInventory();
                renderInventoryCatalog();
                buildCategoryFilters();
            }
        } catch(e) {}
    }

    if (document.getElementById('current-date-ad')) document.getElementById('current-date-ad').value = todayStr;
    if (document.getElementById('cash-paid-date')) document.getElementById('cash-paid-date').value = todayStr;
    if (document.getElementById('slip-date')) document.getElementById('slip-date').value = todayStr;
    if (document.getElementById('slip-ref')) document.getElementById('slip-ref').value = 'PK-' + Math.floor(1000 + Math.random() * 9000);
    if (document.getElementById('invoice-number')) document.getElementById('invoice-number').innerText = cloudNextInvoice;

    updateBSDate();
    addRow();
    addNoteRow();
    addPokaGroup(null, '', true);
    clearSignature();

    try { if (sessionStorage.getItem('rkp_unlocked') === '1') unlockAppSession(); } catch (e) {}
};

function toggleDark() {
    const h = document.documentElement, d = h.getAttribute('data-theme') === 'dark';
    h.setAttribute('data-theme', d ? 'light' : 'dark');
    document.getElementById('dark-btn').innerText = d ? '🌙' : '☀️';
}
function switchTab(name) {
    document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.getElementById('panel-' + name).classList.add('active');
    document.getElementById('tab-' + name).classList.add('active');
    if (name === 'ledger') renderLedger(true);
    if (name === 'history') renderHistory();
    if (name === 'packing') renderPokaHistory();
    if (name === 'inventory') renderInventoryCatalog();
}
function filterHistory() {
    const qEl = document.getElementById('history-search'); if (!qEl) return;
    const q = qEl.value.toLowerCase();
    const rows = document.querySelectorAll('#history-container .h-table tbody tr');
    rows.forEach(r => { r.style.display = r.innerText.toLowerCase().includes(q) ? '' : 'none'; });
}
function filterLedger() {
    const qEl = document.getElementById('ledger-search'); if (!qEl) return;
    const q = qEl.value.toLowerCase();
    const cards = document.querySelectorAll('#ledger-container .ledger-card');
    cards.forEach(c => { c.style.display = c.innerText.toLowerCase().includes(q) ? '' : 'none'; });
}

// ============================================================
// CAMERA BARCODE SCANNER (RAPID FIRE CONTINUOUS MODE)
// ============================================================
let scannerStream = null;
let scannerInterval = null;
let _audioCtx = null;

function playScanBeep() {
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        if (!_audioCtx) _audioCtx = new AudioCtx();
        if (_audioCtx.state === 'suspended') _audioCtx.resume();
        const osc = _audioCtx.createOscillator();
        const gain = _audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(1046.5, _audioCtx.currentTime);
        gain.gain.setValueAtTime(0.15, _audioCtx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, _audioCtx.currentTime + 0.12);
        osc.connect(gain);
        gain.connect(_audioCtx.destination);
        osc.start();
        osc.stop(_audioCtx.currentTime + 0.12);
    } catch (e) {}
}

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
                            status.innerHTML = `<span style="color:var(--green)">✅ Scanned: ${escapeHtmlAttr(rawCode)} (Added)</span>`;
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

    const emptyRow = Array.from(document.querySelectorAll('#invoice-items tr')).find(
        r => !r.querySelector('.item-desc').value.trim() && (parseFloat(r.querySelector('.qty').value) || 0) === 0
    );

    if (emptyRow) {
        emptyRow.querySelector('.item-desc').value = descToUse;
        emptyRow.querySelector('.item-code').value = codeToUse;
        emptyRow.querySelector('.qty').value = 1;
        checkAndAutoFillRate(emptyRow.querySelector('.item-desc'), true);
    } else {
        const existingRow = Array.from(document.querySelectorAll('#invoice-items tr')).find(
            r => r.querySelector('.item-desc').value.trim().toLowerCase() === descToUse.toLowerCase()
        );
        if (existingRow) {
            const qtyInput = existingRow.querySelector('.qty');
            qtyInput.value = (parseInt(qtyInput.value, 10) || 0) + 1;
        } else {
            addRow(descToUse, 1, '', codeToUse);
            const lastRow = document.getElementById('invoice-items').lastElementChild;
            if (lastRow) checkAndAutoFillRate(lastRow.querySelector('.item-desc'), true);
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

function addPokaGroup(items = null, vatVal = '', silent = false) {
    const container = document.getElementById('poka-groups-container');
    if (!container) return;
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
    if (!silent) throttledAutoSave();
}

function addPokaItemRow(pokaId, desc = '', formula = '', mult = '10') {
    const tbody = document.getElementById(`poka-items-tbody-${pokaId}`);
    if (!tbody) return;
    const div = document.createElement('div');
    div.className = 'poka-item-row';
    div.style = "background:var(--surface2); padding:12px; border-radius:10px; border:1px solid var(--border);";
    div.innerHTML = `
        <div style="display:flex; justify-content:space-between; margin-bottom:10px; gap:10px;">
            <input type="text" class="inp poka-desc-inp" placeholder="Type Garment Description..." value="${escapeHtmlAttr(desc)}" list="inventory-list" style="flex:1; font-weight:600; font-size:0.9rem; padding:10px;" oninput="syncPokaCountValue(); throttledAutoSave();">
            <button class="del-row" onclick="this.closest('.poka-item-row').remove(); syncPokaCountValue(); throttledAutoSave();" style="padding:8px 14px; font-size:1rem; background:#fee2e2; color:#991b1b; border-radius:8px; border:none; cursor:pointer;">✕</button>
        </div>
        <div style="display:flex; align-items:center; gap:8px;">
            <input type="text" class="inp poka-formula-inp" placeholder="e.g. 11+13+5" value="${escapeHtmlAttr(formula)}" oninput="evaluatePokaRowSum(this); syncPokaCountValue(); throttledAutoSave();" style="flex:2; font-family:'Plus Jakarta Sans', sans-serif; font-size:1rem; font-weight:600; padding:10px;">
            <span style="font-size:1.2rem; color:var(--text3); font-weight:bold;">×</span>
            <input type="number" class="inp poka-mult-inp" value="${escapeHtmlAttr(mult)}" oninput="evaluatePokaRowSum(this); throttledAutoSave();" style="flex:1; max-width:70px; font-family:'Plus Jakarta Sans', sans-serif; font-size:1rem; font-weight:600; padding:10px; text-align:center;">
            <div style="min-width:65px; text-align:right;">
                <span class="poka-row-sum-output" style="font-family:'Plus Jakarta Sans', sans-serif; font-size:1.15rem; font-weight:700; color:var(--accent);">0</span>
            </div>
        </div>
    `;
    tbody.appendChild(div);
    if (formula) evaluatePokaRowSum(div.querySelector('.poka-formula-inp'));
}

function evaluatePokaRowSum(inputElement) {
    const row = inputElement.closest('.poka-item-row');
    if (!row) return;
    const formulaVal = row.querySelector('.poka-formula-inp').value;
    const multVal = parseFloat(row.querySelector('.poka-mult-inp').value) || 1;
    const outputSpan = row.querySelector('.poka-row-sum-output');

    let clean = formulaVal.replace(/[^0-9+\-*/().]/g, '').replace(/\b0+(\d+)/g, '$1').replace(/[+\-*/.]+$/, '');
    if (!clean) { outputSpan.innerText = '0'; return; }

    try {
        let baseSum = new Function('return (' + clean + ')')();
        if (typeof baseSum === 'number' && isFinite(baseSum)) {
            let total = Math.round(baseSum * multVal);
            outputSpan.innerText = total.toLocaleString('en-IN');
        } else { outputSpan.innerText = '0'; }
    } catch(e) { outputSpan.innerText = '...'; }
}

function removePokaGroup(id) {
    const el = document.getElementById(`poka-wrapper-${id}`);
    if (el) { el.remove(); renumberPokaGroups(); throttledAutoSave(); }
}

function renumberPokaGroups() {
    const wrappers = document.querySelectorAll('.poka-card-wrapper');
    wrappers.forEach((wrapper, index) => {
        const headerSpan = wrapper.querySelector('.poka-header-title');
        if (headerSpan) headerSpan.innerText = `📦 Poka #${index + 1}`;
    });
    syncPokaCountValue();
}

function syncPokaCountValue() {
    let activeGroups = 0;
    document.querySelectorAll('.poka-card-wrapper').forEach(group => {
        const hasContent = Array.from(group.querySelectorAll('.poka-item-row')).some(row => {
            const d = (row.querySelector('.poka-desc-inp')?.value || '').trim();
            const f = (row.querySelector('.poka-formula-inp')?.value || '').trim();
            return d !== '' || f !== '';
        });
        if (hasContent) activeGroups++;
    });
    const input = document.getElementById('total-poka');
    if (input) input.value = activeGroups > 0 ? activeGroups : '';
}

function savePokaDraft() {
    const customer = document.getElementById('slip-customer').value.trim() || 'Walk-in / Unknown';
    const transport = document.getElementById('slip-transport') ? document.getElementById('slip-transport').value.trim() : '';
    const ref = document.getElementById('slip-ref').value || 'PK-N/A';
    const date = document.getElementById('slip-date').value || todayStr;
    const vatBillNo = document.getElementById('slip-vat') ? document.getElementById('slip-vat').value.trim() : '';
    const structuredPokas = [];
    document.querySelectorAll('.poka-card-wrapper').forEach((group, index) => {
        const pItems = [];
        const pVat = group.querySelector('.poka-vat-inp')?.value.trim() || '';
        group.querySelectorAll('.poka-item-row').forEach(row => {
            const desc = row.querySelector('.poka-desc-inp').value.trim();
            const formula = row.querySelector('.poka-formula-inp').value.trim();
            const mult = row.querySelector('.poka-mult-inp').value.trim();
            const sum = row.querySelector('.poka-row-sum-output').innerText;
            if (desc || formula) {
                let displayFormula = formula;
                if (mult && mult !== '1') displayFormula = `(${formula}) × ${mult}`;
                pItems.push({ desc: desc || 'Garment Item', formula: displayFormula, total: sum });
            }
        });
        if (pItems.length > 0) structuredPokas.push({ pokaNum: index + 1, vat: pVat, items: pItems });
    });
    if (structuredPokas.length === 0) { alert("Please add at least one item before saving."); return; }

    const pokaKey = generateOfflinePushKey('nwh/pokas');
    const pokaData = { customer, transport, ref, date, vatBillNo, pokaDetails: structuredPokas, totalPoka: structuredPokas.length };
    allPokasMap.set(pokaKey, { key: pokaKey, ...pokaData });
    queueDatabaseWrite('nwh/pokas/' + pokaKey, 'set', pokaData);
    schedulePokaRender();

    alert(`✅ Packing Slip Draft saved!`);
    clearAutoSave();

    document.getElementById('poka-groups-container').innerHTML = '';
    document.getElementById('slip-ref').value = 'PK-' + Math.floor(1000 + Math.random() * 9000);
    document.getElementById('slip-customer').value = '';
    if (document.getElementById('slip-transport')) document.getElementById('slip-transport').value = '';
    if (document.getElementById('slip-vat')) document.getElementById('slip-vat').value = '';
    addPokaGroup(null, '', true);
}

function renderPokaHistory() {
    const c = document.getElementById('saved-pokas-container');
    if (!c) return;
    if (!allPokas.length) { c.innerHTML = `<div class="empty-state"><div class="icon">📁</div><div class="L">No saved drafts</div></div>`; return; }

    const frag = document.createDocumentFragment();
    const table = document.createElement('table'); table.className = 'h-table';
    table.innerHTML = `<thead><tr><th>Date & Ref</th><th>Customer / Transport</th><th>Bundles</th><th>Actions</th></tr></thead>`;
    const tbody = document.createElement('tbody');
    allPokas.forEach(p => {
        if (!p) return;
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td><strong style="color:var(--accent);">${escapeHtmlAttr(p.ref || 'N/A')}</strong><br><span style="font-size:10px">${escapeHtmlAttr(p.date || '')}</span></td>
            <td><strong>${escapeHtmlAttr(p.customer || 'Unknown')}</strong>${p.transport ? `<br><span style="font-size:11px;color:var(--text2);">🚚 ${escapeHtmlAttr(p.transport)}</span>` : ''}</td>
            <td><span class="badge b-green">${p.totalPoka || 0} Poka</span></td>
            <td style="white-space:nowrap;">
                <button class="btn btn-ghost btn-sm" onclick="loadPokaDraft('${p.key}')">⬇️ Load</button>
                <button class="btn btn-red btn-sm" onclick="deletePokaDraft('${p.key}')">🗑️</button>
            </td>`;
        tbody.appendChild(tr);
    });
    table.appendChild(tbody); frag.appendChild(table);
    c.innerHTML = ''; c.appendChild(frag);
}

function loadPokaDraft(key) {
    const p = allPokas.find(x => x && x.key === key);
    if (!p) return;
    document.getElementById('slip-customer').value = p.customer !== 'Walk-in / Unknown' ? p.customer : '';
    if (document.getElementById('slip-transport')) document.getElementById('slip-transport').value = p.transport || '';
    document.getElementById('slip-ref').value = p.ref || '';
    document.getElementById('slip-date').value = p.date || todayStr;
    if (document.getElementById('slip-vat')) document.getElementById('slip-vat').value = p.vatBillNo || '';

    document.getElementById('poka-groups-container').innerHTML = '';
    if (p.pokaDetails && p.pokaDetails.length > 0) {
        p.pokaDetails.forEach(group => addPokaGroup(group.items, group.vat || '', true));
    } else { addPokaGroup(null, '', true); }
    if (p.customer && p.customer !== 'Walk-in / Unknown') {
        document.getElementById('customer-name').value = p.customer; triggerCustomerAutoFill();
    }
    if (p.transport && document.getElementById('transport-name')) document.getElementById('transport-name').value = p.transport;
    throttledAutoSave();
}

function deletePokaDraft(key) {
    if (confirm("Are you sure you want to delete this Poka draft?")) {
        allPokasMap.delete(key);
        queueDatabaseWrite('nwh/pokas/' + key, 'remove', null);
        schedulePokaRender();
    }
}

function syncPokasToInvoice() {
    const vatList = []; const aggregatedMap = new Map();
    const slipCust = document.getElementById('slip-customer').value.trim();
    if (slipCust && !document.getElementById('customer-name').value.trim()) {
        document.getElementById('customer-name').value = slipCust; triggerCustomerAutoFill();
    }
    const slipTrans = document.getElementById('slip-transport') ? document.getElementById('slip-transport').value.trim() : '';
    if (slipTrans && document.getElementById('transport-name')) document.getElementById('transport-name').value = slipTrans;

    document.querySelectorAll('.poka-card-wrapper').forEach((group, index) => {
        const pVat = group.querySelector('.poka-vat-inp')?.value.trim() || '';
        if (pVat) vatList.push({ pNum: index + 1, vat: pVat });

        group.querySelectorAll('.poka-item-row').forEach(row => {
            const desc = row.querySelector('.poka-desc-inp').value.trim();
            const sum = parseInt(row.querySelector('.poka-row-sum-output').innerText.replace(/,/g, ''), 10) || 0;
            if (desc && sum > 0) {
                const key = desc.toLowerCase();
                if (aggregatedMap.has(key)) aggregatedMap.get(key).qty += sum;
                else aggregatedMap.set(key, { desc, qty: sum });
            }
        });
    });

    if (aggregatedMap.size === 0) { alert("⚠️ No valid items to sync."); return; }

    document.querySelectorAll('#invoice-items tr[data-from-poka="true"]').forEach(r => r.remove());
    let addedCount = 0;
    aggregatedMap.forEach(({ desc, qty }) => {
        const emptyRow = Array.from(document.querySelectorAll('#invoice-items tr')).find(
            r => !r.querySelector('.item-desc').value.trim() && (parseFloat(r.querySelector('.qty').value) || 0) === 0
        );
        if (emptyRow) {
            emptyRow.dataset.fromPoka = 'true';
            emptyRow.querySelector('.item-desc').value = desc;
            emptyRow.querySelector('.qty').value = qty;
            checkAndAutoFillRate(emptyRow.querySelector('.item-desc'), true);
        } else {
            addRow(desc, qty, '', '');
            const lastRow = document.getElementById('invoice-items').lastElementChild;
            if (lastRow) {
                lastRow.dataset.fromPoka = 'true';
                checkAndAutoFillRate(lastRow.querySelector('.item-desc'), true);
            }
        }
        addedCount++;
    });

    if (document.getElementById('vat-bill-no')) {
        if (vatList.length > 0) {
            const uniqueVats = [...new Set(vatList.map(v => v.vat))];
            if (uniqueVats.length === 1 && vatList.length === document.querySelectorAll('.poka-card-wrapper').length) {
                document.getElementById('vat-bill-no').value = uniqueVats[0];
            } else { document.getElementById('vat-bill-no').value = vatList.map(v => `${v.vat} (P${v.pNum})`).join(', '); }
        } else {
            const slipVat = document.getElementById('slip-vat') ? document.getElementById('slip-vat').value.trim() : '';
            if (slipVat) document.getElementById('vat-bill-no').value = slipVat;
        }
    }
    syncPokaCountValue(); calc(); throttledAutoSave();
    alert(`✅ Synced ${addedCount} garment types from Pokas to the main invoice!`);
    switchTab('invoice');
}

// ============================================================
// INVOICE CORE (WITH PER-CUSTOMER RATE AUTO-FILL)
// ============================================================
function checkAndAutoFillRate(inputElement, forceRefresh = false) {
    const row = inputElement.closest('tr');
    if (!row) return;
    const desc = inputElement.value.trim();
    if (!desc) return;

    const rateInp = row.querySelector('.rate');
    const codeInp = row.querySelector('.item-code');

    const catalog = getNormalizedCatalog();
    const matched = catalog.find(c => c.name.toLowerCase() === desc.toLowerCase());
    if (matched && matched.code && !codeInp.value) {
        codeInp.value = matched.code;
    }

    const currentCust = (document.getElementById('customer-name')?.value || '').trim();
    const rateInfo = getCustomerItemRate(currentCust, desc);

    const canAutoSet = !rateInp.value ||
        (forceRefresh && rateInp.dataset.manualRate !== 'true') ||
        rateInp.dataset.autoRate === 'true';

    if (rateInfo.rate && canAutoSet) {
        rateInp.value = rateInfo.rate;
        rateInp.dataset.autoRate = 'true';
        rateInp.dataset.rateSource = rateInfo.source;
        rateInp.style.color = rateInfo.source === 'customer' ? 'var(--green)' : '';
        rateInp.title = rateInfo.source === 'customer'
            ? `Customer's last rate for ${desc}`
            : `Catalog base rate`;
        calc();
    }
}

function manualRateOverride(inputElement) {
    inputElement.dataset.manualRate = 'true';
    inputElement.dataset.autoRate = 'false';
    inputElement.dataset.rateSource = 'manual';
    inputElement.style.color = '';
    inputElement.title = '';
    calc();
}

function addRow(desc = '', qty = '', rate = '', code = '') {
    const tbody = document.getElementById('invoice-items'); if (!tbody) return;
    const tr = document.createElement('tr');
    tr.innerHTML = `<td><input type="text" class="ti item-desc" placeholder="Type item..." value="${escapeHtmlAttr(desc)}" list="inventory-list" oninput="checkAndAutoFillRate(this); throttledAutoSave();"></td>
        <td><input type="text" class="ti r item-code" placeholder="—" value="${escapeHtmlAttr(code)}" style="text-align:center;" oninput="throttledAutoSave()"></td>
        <td><input type="number" class="ti r qty" placeholder="0" min="0" value="${escapeHtmlAttr(qty)}" oninput="calc(); throttledAutoSave();"></td>
        <td style="position:relative;"><input type="number" class="ti r rate" placeholder="0" min="0" value="${escapeHtmlAttr(rate)}" oninput="manualRateOverride(this); throttledAutoSave();"></td>
        <td class="amount">0</td>
        <td class="no-print"><button class="del-row" onclick="this.closest('tr').remove();calc();throttledAutoSave();">✕</button></td>`;
    tbody.appendChild(tr);
    if (rate) {
        const rateInp = tr.querySelector('.rate');
        if (rateInp) rateInp.dataset.manualRate = 'true';
    }
    if (qty || rate) calc();
}

function addNoteRow(date = '', text = '') {
    const c = document.getElementById('notes-container');
    if (!c) return;
    const row = document.createElement('div');
    row.className = 'note-row';
    row.style = 'display:flex; gap:8px; margin-bottom:8px; align-items:center;';
    row.innerHTML = `
        <input type="text" class="inp note-date" placeholder="Date/Ref" style="flex:1" value="${escapeHtmlAttr(date)}" oninput="throttledAutoSave()">
        <input type="text" class="inp note-text" placeholder="Note description..." style="flex:3" value="${escapeHtmlAttr(text)}" oninput="throttledAutoSave()">
        <button class="del-row" onclick="this.closest('.note-row').remove(); throttledAutoSave();" style="padding: 6px 12px; background: #fee2e2; color: #991b1b; border-radius:8px; border:none; cursor:pointer;">✕</button>
    `;
    c.appendChild(row);
}

function calc() {
    let sub = 0;
    document.querySelectorAll('#invoice-items tr').forEach(r => {
        const q = parseFloat(r.querySelector('.qty').value) || 0;
        const rt = parseFloat(r.querySelector('.rate').value) || 0;
        const a = q * rt;
        r.querySelector('.amount').innerText = Math.round(a).toLocaleString('en-IN');
        sub += a;
    });
    document.getElementById('items-total').innerText = Math.round(sub).toLocaleString('en-IN');
    const tr = parseFloat(document.getElementById('transport-expense').value) || 0;
    const disc = parseFloat(document.getElementById('discount-amount').value) || 0;
    const cb = (sub + tr) - disc;
    document.getElementById('current-bill').innerText = Math.round(cb).toLocaleString('en-IN');
    const pb = parseFloat(document.getElementById('prev-balance').value) || 0;
    const gt = cb + pb;
    document.getElementById('grand-total').innerText = Math.round(gt).toLocaleString('en-IN');
    const cp = parseFloat(document.getElementById('cash-paid').value) || 0;
    const totalPaid = cp + (editBillKey ? editBillModalPaymentsSum : 0);
    document.getElementById('remaining-balance').innerText = Math.round(gt - totalPaid).toLocaleString('en-IN');
}

function clearForm() {
    if (!confirm('Clear all form data?')) return;
    resetFormInputsSilently();
    clearAutoSave();
}

function resetFormInputsSilently() {
    isRestoringDraft = true;
    ['customer-name','customer-phone','customer-address','transport-name','bilti-no','total-poka','transport-expense','discount-amount','prev-balance','cash-paid','db-search','slip-customer','slip-transport','vat-bill-no','slip-vat'].forEach(id => {
        let el = document.getElementById(id); if (el) el.value = '';
    });

    document.getElementById('current-date-ad').value = todayStr;
    updateBSDate();
    document.getElementById('cash-paid-date').value = todayStr;
    document.getElementById('slip-date').value = todayStr;
    document.getElementById('slip-ref').value = 'PK-' + Math.floor(1000 + Math.random() * 9000);

    document.getElementById('invoice-items').innerHTML = ''; addRow();
    document.getElementById('notes-container').innerHTML = '';
    document.getElementById('poka-groups-container').innerHTML = '';
    addNoteRow();
    addPokaGroup(null, '', true);

    clearSignature();

    editBillKey = null;
    editInvoiceNum = null;
    editOriginalCustomer = null;
    editBillModalPaymentsSum = 0;
    pendingBill = null;

    calc();
    document.getElementById('tab-invoice').innerHTML = `🧾 <span class="L" data-k="New Invoice">New Invoice</span>`;
    document.getElementById('invoice-number').innerText = cloudNextInvoice;
    isRestoringDraft = false;
    clearAutoSave();
}

// ============================================================
// SIGNATURE PAD LOGIC
// ============================================================
function clearSignature() {
    const img = document.getElementById('bill-sig-img');
    if (img) {
        img.src = EMPTY_IMG;
        img.style.display = 'none';
    }
}

function openSignaturePad() {
    document.getElementById('sig-pad-modal').classList.add('open');
    setTimeout(initSignaturePad, 100);
}

function initSignaturePad() {
    sigPadCanvas = document.getElementById('large-sig-canvas');
    if (!sigPadCanvas) return;

    sigPadCanvas.width = sigPadCanvas.offsetWidth;
    sigPadCanvas.height = sigPadCanvas.offsetHeight;
    sigPadCtx = sigPadCanvas.getContext('2d');
    sigPadCtx.lineWidth = 3;
    sigPadCtx.lineCap = 'round';
    sigPadCtx.strokeStyle = '#0f172a';

    sigPadCanvas.onmousedown = (e) => { isDrawing = true; sigPadCtx.beginPath(); sigPadCtx.moveTo(e.offsetX, e.offsetY); };
    sigPadCanvas.onmousemove = (e) => { if (isDrawing) { sigPadCtx.lineTo(e.offsetX, e.offsetY); sigPadCtx.stroke(); } };
    sigPadCanvas.onmouseup = () => isDrawing = false;
    sigPadCanvas.onmouseout = () => isDrawing = false;

    sigPadCanvas.ontouchstart = (e) => { e.preventDefault(); isDrawing = true; const rect = sigPadCanvas.getBoundingClientRect(); sigPadCtx.beginPath(); sigPadCtx.moveTo(e.touches[0].clientX - rect.left, e.touches[0].clientY - rect.top); };
    sigPadCanvas.ontouchmove = (e) => { e.preventDefault(); if (isDrawing) { const rect = sigPadCanvas.getBoundingClientRect(); sigPadCtx.lineTo(e.touches[0].clientX - rect.left, e.touches[0].clientY - rect.top); sigPadCtx.stroke(); } };
    sigPadCanvas.ontouchend = () => isDrawing = false;
}

function clearLargeSignature() {
    if (sigPadCtx && sigPadCanvas) {
        sigPadCtx.clearRect(0, 0, sigPadCanvas.width, sigPadCanvas.height);
    }
}

function saveLargeSignature() {
    if (!sigPadCanvas) return;
    const dataUrl = sigPadCanvas.toDataURL('image/png');
    const img = document.getElementById('bill-sig-img');
    if (img) {
        img.src = dataUrl;
        img.style.display = 'block';
    }
    closeModal('sig-pad-modal');
}

// ============================================================
// EXTRACT & PREVIEW
// ============================================================
function extractPendingBillData() {
    const rawName = document.getElementById('customer-name').value.trim() || 'Walk-in Customer';
    const safeName = sanitizeCustomerKey(rawName) || 'Walk-in Customer';
    const currentBaki = document.getElementById('remaining-balance').innerText.replace(/,/g, '');
    const billDate = document.getElementById('current-date-ad').value;
    const rawBS = document.getElementById('bs-date-inp').value;
    const billDateBS = rawBS ? rawBS.replace('📅 ', '') + ' BS' : '';

    const items = [];
    document.querySelectorAll('#invoice-items tr').forEach(row => {
        const desc = row.querySelector('.item-desc').value.trim(),
            qty = row.querySelector('.qty').value,
            rate = row.querySelector('.rate').value,
            code = row.querySelector('.item-code').value.trim(),
            amount = row.querySelector('.amount').innerText.replace(/,/g, '');
        if (desc || qty > 0) items.push({ desc: desc || 'Item', qty: qty || 0, rate: rate || 0, code: code || '', amount });
    });

    const notesArr = [];
    document.querySelectorAll('.note-row').forEach(row => {
        const d = row.querySelector('.note-date').value;
        const t = row.querySelector('.note-text').value.trim();
        if (d || t) notesArr.push({ date: d, text: t });
    });

    const structuredPokas = [];
    document.querySelectorAll('.poka-card-wrapper').forEach((group, index) => {
        const pNum = index + 1;
        const pVat = group.querySelector('.poka-vat-inp')?.value.trim() || '';
        const pItems = [];
        group.querySelectorAll('.poka-item-row').forEach(row => {
            const desc = row.querySelector('.poka-desc-inp').value.trim();
            const formula = row.querySelector('.poka-formula-inp').value.trim();
            const mult = row.querySelector('.poka-mult-inp').value.trim();
            const sum = row.querySelector('.poka-row-sum-output').innerText;
            if (desc || formula) {
                let displayFormula = formula;
                if (mult && mult !== '1') displayFormula = `(${formula}) × ${mult}`;
                pItems.push({ desc: desc || 'Garment Item', formula: displayFormula, total: sum });
            }
        });
        if (pItems.length > 0) structuredPokas.push({ pokaNum: pNum, vat: pVat, items: pItems });
    });

    const totalPaid = Math.round((parseFloat(document.getElementById('cash-paid').value) || 0) + (editBillKey ? editBillModalPaymentsSum : 0));

    return {
        invoiceNum: editInvoiceNum || cloudNextInvoice,
        vatBillNo: document.getElementById('vat-bill-no') ? document.getElementById('vat-bill-no').value.trim() : '',
        transportName: document.getElementById('transport-name') ? document.getElementById('transport-name').value.trim() : '',
        biltiNo: document.getElementById('bilti-no') ? document.getElementById('bilti-no').value.trim() : '',
        date: billDate, dateBS: billDateBS, customer: safeName,
        phone: document.getElementById('customer-phone').value || '',
        address: document.getElementById('customer-address').value || '',
        billNotes: notesArr, pokaDetails: structuredPokas,
        totalPoka: document.getElementById('total-poka').value || '0',
        transport: document.getElementById('transport-expense').value || '0',
        discount: document.getElementById('discount-amount').value || '0',
        prevBalance: document.getElementById('prev-balance').value || '0',
        billAmount: document.getElementById('current-bill').innerText.replace(/,/g, ''),
        grandTotal: document.getElementById('grand-total').innerText.replace(/,/g, ''),
        paid: String(totalPaid),
        cashPaidDate: document.getElementById('cash-paid-date').value || todayStr,
        remaining: currentBaki, items
    };
}

function previewPackingSlip() {
    const bill = extractPendingBillData();
    const slipVat = document.getElementById('slip-vat') ? document.getElementById('slip-vat').value.trim() : '';
    const slipCust = document.getElementById('slip-customer').value.trim() || bill.customer;
    const slipTrans = (document.getElementById('slip-transport') ? document.getElementById('slip-transport').value.trim() : '') || bill.transportName;
    const activeVat = bill.vatBillNo || slipVat;

    if (!bill.pokaDetails || bill.pokaDetails.length === 0) {
        alert("No Poka bundle details have been added."); return;
    }
    const bizName = document.getElementById('biz-name').innerText || "Rabi Kapada Pasal";
    const slipDate = document.getElementById('slip-date').value || todayStr;
    const slipRef = document.getElementById('slip-ref').value || 'N/A';

    let htmlString = `<div style="padding: 10px; width: 100%; overflow-x: auto; background: #e2e8f0; -webkit-overflow-scrolling: touch;">
        <div id="actual-slip-to-render" style="width: 560px; min-width: 560px; min-height: 750px; background: #ffffff; color: #000000; font-family: 'Plus Jakarta Sans', Arial, sans-serif; box-sizing: border-box; margin: 0 auto; padding: 30px;">
            <div style="text-align: center; border-bottom: 2px solid #e2e8f0; padding-bottom: 16px; margin-bottom: 24px;">
                <h1 style="font-size: 22px; color: #1a1f36; margin: 0; text-transform: uppercase;">PACKING SLIP (POKA DETAILS)</h1>
                <h2 style="font-size: 15px; color: #4a5280; margin: 4px 0 0 0;">${escapeHtmlAttr(bizName)}</h2>
            </div>
            <table style="width: 100%; margin-bottom: 24px;">
                <tr>
                    <td style="width: 55%; vertical-align: top;">
                        <div style="background: #f7f9ff; padding: 10px 14px; border-left: 4px solid #8b5cf6; border-radius: 4px;">
                            <p style="font-size: 10px; font-weight: bold; color: #8892b0; margin: 0 0 3px 0;">SHIP TO:</p>
                            <p style="font-size: 14.5px; font-weight: bold; color: #1a1f36; margin: 0;">${escapeHtmlAttr(slipCust)}</p>
                            ${bill.phone ? `<p style="font-size: 12px; color: #4a5280; margin: 2px 0 0 0;">${escapeHtmlAttr(bill.phone)}</p>` : ''}
                            ${slipTrans ? `<p style="font-size: 12px; color: #059669; font-weight: 700; margin: 4px 0 0 0;">🚚 Transport: ${escapeHtmlAttr(slipTrans)}</p>` : ''}
                        </div>
                    </td>
                    <td style="width: 45%; vertical-align: top; text-align: right;">
                        <p style="font-size: 12px; color: #4a5280; margin: 0 0 3px 0;"><strong>Date:</strong> ${escapeHtmlAttr(slipDate)}</p>
                        <p style="font-size: 12px; color: #4a5280; margin: 0 0 3px 0;"><strong>Slip Ref:</strong> ${escapeHtmlAttr(slipRef)}</p>
                        ${activeVat ? `<p style="font-size: 12px; color: #7c3aed; font-weight: 700; margin: 0 0 3px 0;"><strong>VAT Bill No.</strong> ${escapeHtmlAttr(activeVat)}</p>` : ''}
                        <p style="font-size: 12px; color: #4a5280; margin: 0;"><strong>Total Bundles:</strong> ${bill.pokaDetails.length}</p>
                    </td>
                </tr>
            </table>`;

    bill.pokaDetails.forEach(p => {
        htmlString += `<div style="margin-bottom: 16px; border: 1.5px solid #cbd5e1; border-radius: 6px; overflow: hidden;">
            <div style="background: #f1f5f9; padding: 8px 12px; font-size: 12.5px; font-weight: 800; display:flex; justify-content:space-between; align-items:center;">
                <span>📦 Poka #${p.pokaNum}</span>
                ${p.vat ? `<span style="color:#7c3aed; font-size:12px; font-weight:700;">VAT Bill No. ${escapeHtmlAttr(p.vat)}</span>` : ''}
            </div>
            <table style="width: 100%; border-collapse: collapse; font-size: 12.5px;">
                <thead><tr style="background: #f8fafc; text-align: left; border-bottom: 1px solid #e2e8f0;">
                        <th style="padding: 8px 12px;">Garment Description</th><th style="padding: 8px 12px;">Breakdown</th><th style="padding: 8px 12px; text-align: right;">Total Pcs</th>
                </tr></thead>
                <tbody>${p.items.map(it => `
                        <tr style="border-bottom: 1px solid #e2e8f0;">
                            <td style="padding: 8px 12px; font-weight: bold;">${escapeHtmlAttr(it.desc)}</td>
                            <td style="padding: 8px 12px; font-family: 'Plus Jakarta Sans', sans-serif;">${escapeHtmlAttr(it.formula || '—')}</td>
                            <td style="padding: 8px 12px; text-align: right; font-weight: bold;">${escapeHtmlAttr(it.total)}</td>
                        </tr>
                    `).join('')}
                </tbody>
            </table></div>`;
    });
    htmlString += `</div></div>`;

    document.getElementById('slip-body').innerHTML = htmlString;
    document.getElementById('slip-modal').classList.add('open');
}

function previewBill() {
    pendingBill = extractPendingBillData();
    generatePreviewHTML(pendingBill);
}

function generatePreviewHTML(bill) {
    let rowsHtml = "";
    bill.items.forEach((it) => {
        rowsHtml += `<tr style="border-bottom: 1px solid #f1f5f9;">
            <td style="padding: 8px 6px; font-size: 12.5px; color: #1a1f36; font-weight: 500; width: 44%; word-break: break-word;">${escapeHtmlAttr(it.desc)}</td>
            <td style="padding: 8px 4px; font-size: 12px; color: #8892b0; text-align: center; width: 10%;">${escapeHtmlAttr(it.code || '—')}</td>
            <td style="padding: 8px 4px; font-size: 12.5px; color: #1a1f36; text-align: right; width: 13%;">${escapeHtmlAttr(it.qty)}</td>
            <td style="padding: 8px 4px; font-size: 12.5px; color: #1a1f36; text-align: right; width: 14%;">${escapeHtmlAttr(it.rate)}</td>
            <td style="padding: 8px 6px; font-size: 12.5px; color: #000000; text-align: right; font-weight: 800; width: 19%;">${parseInt(it.amount || 0, 10).toLocaleString('en-IN')}</td>
        </tr>`;
    });

    const bizName = document.getElementById('biz-name').innerText || "Rabi Kapada Pasal";

    let htmlString = `<div style="padding: 10px; width: 100%; overflow-x: auto; background: #e2e8f0; -webkit-overflow-scrolling: touch;">
        <div id="actual-bill-to-render" style="width: 560px; min-width: 560px; min-height: 820px; display: flex; flex-direction: column; justify-content: space-between; background: #ffffff; color: #000000; font-family: 'Plus Jakarta Sans', Arial, sans-serif; padding: 35px 30px; margin: 0 auto; box-sizing: border-box; border-radius: 4px; box-shadow: 0 4px 15px rgba(0,0,0,0.08);">
            <div>
                <table style="width: 100%; border-bottom: 1px solid #f1f5f9; padding-bottom: 12px; margin-bottom: 18px;">
                    <tr>
                        <td style="vertical-align: top;">
                            <h1 style="font-size: 23px; font-weight: 800; color: #1a1f36; margin: 0; letter-spacing: -0.3px;">${escapeHtmlAttr(bizName)}</h1>
                            <p style="font-size: 12px; color: #64748b; margin: 3px 0 0 0;">Wholesale Garment Manufacturer & Distributor</p>
                        </td>
                        <td style="vertical-align: top; text-align: right;">
                            <h2 style="font-size: 19px; color: #a0aec0; margin: 0; letter-spacing: 1px; font-weight: 700;">INVOICE</h2>
                            <p style="font-size: 14px; font-weight: 800; color: #1a1f36; margin: 2px 0 0 0;">#${escapeHtmlAttr(bill.invoiceNum)}</p>
                            ${bill.vatBillNo ? `<p style="font-size: 12px; font-weight: 700; color: #7c3aed; margin: 2px 0 0 0;">VAT Bill No. ${escapeHtmlAttr(bill.vatBillNo)}</p>` : ''}
                            <p style="font-size: 12px; color: #4a5280; margin: 2px 0 0 0;">${escapeHtmlAttr(bill.date)}</p>
                            <p style="font-size: 11px; color: #64748b; margin: 1px 0 0 0;">${escapeHtmlAttr(bill.dateBS || "")}</p>
                        </td>
                    </tr>
                </table>

                <div style="background: #f7f9ff; padding: 12px 14px; border-left: 4px solid #8b5cf6; margin-bottom: 20px; border-radius: 4px; display:flex; justify-content:space-between; align-items:flex-start;">
                    <div>
                        <p style="font-size: 10px; font-weight: 700; color: #8892b0; margin: 0 0 3px 0; text-transform: uppercase;">BILL TO:</p>
                        <p style="font-size: 15px; font-weight: 800; color: #1a1f36; margin: 0;">${escapeHtmlAttr(bill.customer)}</p>
                        ${bill.address ? `<p style="font-size: 12px; color: #4a5280; margin: 2px 0 0 0;">${escapeHtmlAttr(bill.address)}</p>` : ''}
                        ${bill.phone ? `<p style="font-size: 12px; color: #4a5280; margin: 2px 0 0 0;">📞 ${escapeHtmlAttr(bill.phone)}</p>` : ''}
                    </div>
                    ${(bill.transportName || bill.biltiNo) ? `
                    <div style="text-align:right;">
                        ${bill.transportName ? `<p style="font-size: 11.5px; font-weight: 700; color: #059669; margin: 0;">🚚 ${escapeHtmlAttr(bill.transportName)}</p>` : ''}
                        ${bill.biltiNo ? `<p style="font-size: 11px; font-weight: 600; color: #4a5280; margin: 3px 0 0 0;">🎫 Bilti/LR: ${escapeHtmlAttr(bill.biltiNo)}</p>` : ''}
                    </div>` : ''}
                </div>

                <table style="width: 100%; border-collapse: collapse; margin-bottom: 20px; table-layout: fixed;">
                    <thead><tr style="background: #8b5cf6; color: #ffffff;">
                        <th style="padding: 8px 6px; font-size: 12px; font-weight: 700; text-align: left; width: 44%;">Description</th>
                        <th style="padding: 8px 4px; font-size: 12px; font-weight: 700; text-align: center; width: 10%;">Code</th>
                        <th style="padding: 8px 4px; font-size: 12px; font-weight: 700; text-align: right; width: 13%;">Qty</th>
                        <th style="padding: 8px 4px; font-size: 12px; font-weight: 700; text-align: right; width: 14%;">Rate</th>
                        <th style="padding: 8px 6px; font-size: 12px; font-weight: 700; text-align: right; width: 19%;">Total (NRS)</th>
                    </tr></thead>
                    <tbody>${rowsHtml}</tbody>
                </table>

                <table style="width: 100%; border-collapse: collapse; margin-top: 6px;">
                    <tr>
                        <td style="width: 44%; vertical-align: top; padding-right: 14px;">
                            ${(bill.billNotes && bill.billNotes.length > 0) ? `
                            <div style="padding: 10px 12px; background: #f8fafc; border-left: 3px solid #8b5cf6; border-radius: 4px;">
                                <p style="margin: 0 0 4px 0; font-size: 10px; font-weight: 700; color: #8892b0; text-transform: uppercase;">REMARKS / NOTES:</p>
                                ${bill.billNotes.map(n => `<p style="margin: 2px 0; font-size: 11.5px; color: #4a5280; font-family: monospace;">${escapeHtmlAttr(n.date ? n.date + ' ' : '')}${escapeHtmlAttr(n.text)}</p>`).join('')}
                            </div>` : ''}
                        </td>
                        <td style="width: 56%; vertical-align: top;">
                            <table style="width: 100%; border-collapse: collapse; font-size: 12.5px;">
                                <tr>
                                    <td style="padding: 4px 0; color: #4a5280;">Items Subtotal:</td>
                                    <td style="padding: 4px 0; text-align: right; font-weight: 700; color: #1a1f36;">NRS ${parseInt(document.getElementById('items-total').innerText.replace(/,/g, '') || 0, 10).toLocaleString('en-IN')}</td>
                                </tr>
                                ${parseFloat(bill.transport) > 0 ? `
                                <tr>
                                    <td style="padding: 4px 0; color: #4a5280;">Transport (+):</td>
                                    <td style="padding: 4px 0; text-align: right; color: #1a1f36;">NRS ${parseInt(bill.transport || 0, 10).toLocaleString('en-IN')}</td>
                                </tr>` : ''}
                                ${parseFloat(bill.discount) > 0 ? `
                                <tr>
                                    <td style="padding: 4px 0; color: #dc2626;">Discount (-):</td>
                                    <td style="padding: 4px 0; text-align: right; color: #dc2626;">NRS ${parseInt(bill.discount || 0, 10).toLocaleString('en-IN')}</td>
                                </tr>` : ''}
                                <tr style="background: #f8fafc; font-weight: 700;">
                                    <td style="padding: 6px 4px; color: #1a1f36;">Today's Bill:</td>
                                    <td style="padding: 6px 4px; text-align: right; color: #1a1f36;">NRS ${parseInt(bill.billAmount || 0, 10).toLocaleString('en-IN')}</td>
                                </tr>
                                <tr>
                                    <td style="padding: 4px 0; color: #4a5280;">Purano Baki (+):</td>
                                    <td style="padding: 4px 0; text-align: right; color: #4a5280;">NRS ${parseInt(bill.prevBalance || 0, 10).toLocaleString('en-IN')}</td>
                                </tr>
                                ${parseFloat(bill.totalPoka) > 0 ? `
                                <tr>
                                    <td style="padding: 4px 0; font-weight: 700; color: #4a5280;">📦 Total Poka:</td>
                                    <td style="padding: 4px 0; text-align: right; font-weight: 800; color: #dc2626;">${escapeHtmlAttr(bill.totalPoka)}</td>
                                </tr>` : ''}
                                <tr style="background: #f5f3ff; color: #8b5cf6; font-weight: 700;">
                                    <td style="padding: 6px 4px;">Jamma Total:</td>
                                    <td style="padding: 6px 4px; text-align: right;">NRS ${parseInt(bill.grandTotal || 0, 10).toLocaleString('en-IN')}</td>
                                </tr>
                                <tr style="color: #059669;">
                                    <td style="padding: 4px 0; font-weight: 600;">Nagad Paid (-):</td>
                                    <td style="padding: 4px 0; text-align: right; font-weight: 700;">NRS ${parseInt(bill.paid || 0, 10).toLocaleString('en-IN')}</td>
                                </tr>
                                <tr style="background: #fee2e2; color: #dc2626; font-size: 14px; font-weight: 800;">
                                    <td style="padding: 7px 4px;">Remaining Baki:</td>
                                    <td style="padding: 7px 4px; text-align: right;">NRS ${parseInt(bill.remaining || 0, 10).toLocaleString('en-IN')}</td>
                                </tr>
                            </table>
                        </td>
                    </tr>
                </table>
            </div>
            <table style="width: 100%; margin-top: 35px; border-collapse: collapse;">
                <tr>
                    <td style="width: 50%; vertical-align: bottom;">
                        <div style="width: 170px; text-align: left;">
                            <div style="border-top: 1px dashed #cbd5e1; padding-top: 6px; font-size: 10.5px; color: #94a3b8; text-transform: uppercase;">Customer Signature</div>
                        </div>
                    </td>
                    <td style="width: 50%; vertical-align: bottom; text-align: right;">
                        <div style="width: 210px; margin-left: auto; text-align: center;">
                            <img id="bill-sig-img" src="${EMPTY_IMG}" style="width: 190px; height: 60px; object-fit: contain; display: none; margin-bottom: 2px;" />
                            <button id="sign-btn" onclick="openSignaturePad()" style="width: 100%; padding: 10px 0; border: 1.5px dashed #cbd5e1; background: #f8fafc; border-radius: 6px; cursor: pointer; margin-bottom: 4px; color: #64748b; font-weight: 700; font-size: 11.5px; font-family: inherit;">✏️ Tap to Sign</button>
                            <div style="border-top: 1px solid #cbd5e1; padding-top: 4px; font-size: 10.5px; color: #64748b; text-transform: uppercase;">Authorized Signature & Stamp</div>
                        </div>
                    </td>
                </tr>
            </table>
        </div>
    </div>`;
    document.getElementById('preview-body').innerHTML = htmlString;
    document.getElementById('preview-modal').classList.add('open');
}

// ============================================================
// DIRECT-RENDER GPU-SAFE CAPTURE ENGINE (BLOB + MULTI-DL SAFE)
// ============================================================
let isExporting = false;
let activeDownloadBlobUrl = null;
let downloadToastTimer = null;

function showDownloadReadyBar(blobUrl, filename, blob) {
    if (activeDownloadBlobUrl && activeDownloadBlobUrl !== blobUrl) {
        try { URL.revokeObjectURL(activeDownloadBlobUrl); } catch (e) {}
    }
    activeDownloadBlobUrl = blobUrl;

    let bar = document.getElementById('dl-fallback-toast');
    if (!bar) {
        bar = document.createElement('div');
        bar.id = 'dl-fallback-toast';
        bar.style.cssText = 'position:fixed;left:12px;right:12px;bottom:14px;z-index:10001;background:#1a1f36;color:#fff;padding:12px 14px;border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,0.35);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:0.82rem;';
        document.body.appendChild(bar);
    }

    bar.innerHTML = `
        <span style="font-weight:600;flex:1;min-width:140px;">✅ Saved: ${escapeHtmlAttr(filename)}</span>
        <div style="display:flex;gap:6px;align-items:center;">
            <a id="dl-manual-link" href="${blobUrl}" download="${escapeHtmlAttr(filename)}" style="background:#4f46e5;color:#fff;text-decoration:none;padding:7px 12px;border-radius:8px;font-weight:700;">⬇️ Tap to Download</a>
            <button id="dl-manual-share" style="background:#10b981;color:#fff;border:none;padding:7px 10px;border-radius:8px;font-weight:700;cursor:pointer;">📤 Share</button>
            <button onclick="dismissDownloadReadyBar()" style="background:rgba(255,255,255,0.15);color:#fff;border:none;padding:7px 10px;border-radius:8px;cursor:pointer;">✕</button>
        </div>
    `;
    bar.style.display = 'flex';

    const shareBtn = document.getElementById('dl-manual-share');
    if (shareBtn) {
        shareBtn.onclick = async () => {
            try {
                const file = new File([blob], filename, { type: blob.type || 'image/png' });
                if (navigator.canShare && navigator.canShare({ files: [file] })) {
                    await navigator.share({ files: [file], title: filename });
                } else {
                    document.getElementById('dl-manual-link')?.click();
                }
            } catch (e) {}
        };
    }

    if (downloadToastTimer) clearTimeout(downloadToastTimer);
    downloadToastTimer = setTimeout(dismissDownloadReadyBar, 25000);
}

function dismissDownloadReadyBar() {
    const bar = document.getElementById('dl-fallback-toast');
    if (bar) bar.style.display = 'none';
}

function triggerBlobDownload(blob, filename) {
    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = filename;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    setTimeout(() => {
        if (link.parentNode) link.parentNode.removeChild(link);
    }, 1000);
    showDownloadReadyBar(blobUrl, filename, blob);
}

function releaseCanvasMemory(canvas) {
    if (!canvas) return;
    try {
        canvas.width = 0;
        canvas.height = 0;
    } catch (e) {}
}

function captureElementToCanvas(targetElement, callback) {
    if (!targetElement) {
        alert("Error: Element to capture was not found.");
        if (callback) callback(null);
        return;
    }

    const width = targetElement.offsetWidth || 560;
    const renderHolder = document.createElement('div');
    renderHolder.style.cssText = `position:fixed;left:0;top:0;z-index:100;background:#ffffff;width:${width}px;box-sizing:border-box;padding:0;margin:0;pointer-events:none;`;

    const clonedEl = targetElement.cloneNode(true);
    clonedEl.removeAttribute('id');
    clonedEl.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));
    renderHolder.appendChild(clonedEl);
    document.body.appendChild(renderHolder);

    const maxSafeHeight = 7500;
    const targetHeight = renderHolder.offsetHeight || targetElement.offsetHeight || 1000;
    let safeScale = 2;
    if ((targetHeight * safeScale) > maxSafeHeight) {
        safeScale = Math.max(1, maxSafeHeight / targetHeight);
    }

    const options = {
        scale: safeScale,
        useCORS: true,
        allowTaint: true,
        backgroundColor: '#ffffff',
        logging: false,
        scrollX: 0,
        scrollY: 0,
        x: 0,
        y: 0,
        width: width,
        height: targetHeight,
        windowWidth: width,
        windowHeight: targetHeight
    };

    requestAnimationFrame(() => {
        html2canvas(renderHolder, options).then(canvas => {
            if (renderHolder.parentNode) renderHolder.parentNode.removeChild(renderHolder);
            callback(canvas);
        }).catch(error => {
            console.error("Capture error:", error);
            if (renderHolder.parentNode) renderHolder.parentNode.removeChild(renderHolder);
            alert("Error rendering document: " + error.message);
            callback(null);
        });
    });
}

function downloadElementAsImage(targetElement, filename, callback) {
    captureElementToCanvas(targetElement, (canvas) => {
        if (!canvas || canvas.width === 0 || canvas.height === 0) {
            if (callback) callback();
            return;
        }
        canvas.toBlob((blob) => {
            releaseCanvasMemory(canvas);
            if (blob) triggerBlobDownload(blob, filename);
            if (callback) callback();
        }, 'image/png');
    });
}

function shareElementAsImageNative(targetElement, filename, shareText, callback) {
    captureElementToCanvas(targetElement, (canvas) => {
        if (!canvas || canvas.width === 0 || canvas.height === 0) {
            if (callback) callback();
            return;
        }
        canvas.toBlob(async (blob) => {
            releaseCanvasMemory(canvas);
            if (!blob) { if (callback) callback(); return; }
            const file = new File([blob], filename, { type: 'image/png' });
            if (navigator.canShare && navigator.canShare({ files: [file] })) {
                try {
                    await navigator.share({ files: [file], title: filename, text: shareText || '' });
                } catch (e) {
                    if (e && e.name !== 'AbortError') triggerBlobDownload(blob, filename);
                }
            } else {
                triggerBlobDownload(blob, filename);
            }
            if (callback) callback();
        }, 'image/png');
    });
}

function downloadElementAsPDF(targetElement, filename, callback) {
    captureElementToCanvas(targetElement, (canvas) => {
        if (!canvas || canvas.width === 0 || canvas.height === 0) {
            if (callback) callback();
            return;
        }
        try {
            const { jsPDF } = window.jspdf;
            const imgData = canvas.toDataURL('image/jpeg', 0.94);
            const pdf = new jsPDF('p', 'mm', 'a4');
            const pageWidth = pdf.internal.pageSize.getWidth();
            const pageHeight = pdf.internal.pageSize.getHeight();
            const imgWidth = pageWidth;
            const imgHeight = (canvas.height * imgWidth) / canvas.width;

            let heightLeft = imgHeight;
            let position = 0;
            pdf.addImage(imgData, 'JPEG', 0, position, imgWidth, imgHeight);
            heightLeft -= pageHeight;
            while (heightLeft > 5) {
                position = heightLeft - imgHeight;
                pdf.addPage();
                pdf.addImage(imgData, 'JPEG', 0, position, imgWidth, imgHeight);
                heightLeft -= pageHeight;
            }
            const pdfBlob = pdf.output('blob');
            const pdfName = filename.replace(/\.(png|pdf)$/i, '') + '.pdf';
            releaseCanvasMemory(canvas);
            triggerBlobDownload(pdfBlob, pdfName);
        } catch (err) {
            releaseCanvasMemory(canvas);
            alert("PDF export error: " + err.message);
        }
        if (callback) callback();
    });
}

// Packing Slip Export Handlers
function downloadSlipOnly() {
    const targetElement = document.getElementById('actual-slip-to-render');
    const safeCust = document.getElementById('slip-customer').value.trim().replace(/[^a-zA-Z0-9]/g, '_') || 'Slip';
    downloadElementAsImage(targetElement, `PackingSlip-${safeCust}.png`, () => {
        closeModal('slip-modal');
    });
}
function downloadSlipOnlyPDF() {
    const targetElement = document.getElementById('actual-slip-to-render');
    const safeCust = document.getElementById('slip-customer').value.trim().replace(/[^a-zA-Z0-9]/g, '_') || 'Slip';
    downloadElementAsPDF(targetElement, `PackingSlip-${safeCust}.pdf`, () => {
        closeModal('slip-modal');
    });
}
function shareSlipOnlyNative() {
    const targetElement = document.getElementById('actual-slip-to-render');
    const safeCust = document.getElementById('slip-customer').value.trim().replace(/[^a-zA-Z0-9]/g, '_') || 'Slip';
    shareElementAsImageNative(targetElement, `PackingSlip-${safeCust}.png`, `📦 Packing Slip for ${safeCust}`);
}

// ============================================================
// COMMIT BILL TO DATABASE & BRUTAL DOM RESET ON CLOSE
// ============================================================
function commitPendingBillToDatabase() {
    if (!pendingBill) return;
    saveNewItems(pendingBill.items);

    if (editBillKey) {
        const existing = allBillsMap.get(editBillKey) || allBills.find(b => b.key === editBillKey) || {};
        const updatedBill = { ...existing, ...pendingBill, key: editBillKey };
        if (existing.payments) updatedBill.payments = existing.payments;

        allBillsMap.set(editBillKey, updatedBill);
        const idx = allBills.findIndex(b => b.key === editBillKey);
        if (idx >= 0) allBills[idx] = updatedBill;
        else allBills.push(updatedBill);

        queueDatabaseWrite('nwh/bills/' + editBillKey, 'update', pendingBill);
        saveCustomerCustomRates(pendingBill.customer, pendingBill.items);

        if (editOriginalCustomer && editOriginalCustomer !== pendingBill.customer) {
            recalculateCustomerLedger(editOriginalCustomer);
        }
        recalculateCustomerLedger(pendingBill.customer);
        scheduleRender();
    } else {
        const realBillKey = generateOfflinePushKey('nwh/bills');
        const newBillObj = { key: realBillKey, ...pendingBill };

        allBillsMap.set(realBillKey, newBillObj);
        allBills.push(newBillObj);
        allBills.sort((a, b) => {
            const dateCmp = String(a.date || '').localeCompare(String(b.date || ''));
            if (dateCmp !== 0) return dateCmp;
            return (parseInt(a.invoiceNum, 10) || 0) - (parseInt(b.invoiceNum, 10) || 0);
        });

        if (!cloudCustomers[pendingBill.customer]) {
            cloudCustomers[pendingBill.customer] = { openingBalance: pendingBill.prevBalance || "0" };
        }
        cloudCustomers[pendingBill.customer].phone = pendingBill.phone;
        cloudCustomers[pendingBill.customer].address = pendingBill.address;
        cloudCustomers[pendingBill.customer].balance = pendingBill.remaining;

        queueDatabaseWrite('nwh/customers/' + pendingBill.customer, 'set', cloudCustomers[pendingBill.customer]);
        saveCustomerCustomRates(pendingBill.customer, pendingBill.items);
        queueDatabaseWrite('nwh/bills/' + realBillKey, 'set', pendingBill);

        cloudNextInvoice = (parseInt(cloudNextInvoice, 10) || 1001) + 1;
        safeSetLocal('nwh_next_inv', String(cloudNextInvoice));
        queueDatabaseWrite('nwh/nextInvoiceNumber', 'set', cloudNextInvoice);

        recalculateCustomerLedger(pendingBill.customer);
        scheduleRender();
    }
}

function brutalResetAfterDownload() {
    pendingBill = null;
    editBillKey = null;
    editInvoiceNum = null;
    editOriginalCustomer = null;
    editBillModalPaymentsSum = 0;
    const pBody = document.getElementById('preview-body'); if (pBody) pBody.innerHTML = '';
    resetFormInputsSilently();
    clearAutoSave();
}

function confirmAndDownload() {
    if (!pendingBill || isExporting) return;
    isExporting = true;
    const billSnap = { ...pendingBill };
    commitPendingBillToDatabase();
    const targetElement = document.getElementById('actual-bill-to-render');
    const signBtnNode = targetElement ? targetElement.querySelector('#sign-btn') : null;
    const prevSignBtnDisplay = signBtnNode ? signBtnNode.style.display : '';
    if (signBtnNode) signBtnNode.style.display = 'none';

    const confirmBtn = document.getElementById('confirm-btn-text');
    if (confirmBtn) confirmBtn.innerText = '⏳ Saving...';
    const safeCust = (billSnap.customer || 'Invoice').replace(/[^a-zA-Z0-9]/g, '_');

    downloadElementAsImage(targetElement, `Invoice-${billSnap.invoiceNum}-${safeCust}.png`, () => {
        if (signBtnNode) signBtnNode.style.display = prevSignBtnDisplay;
        if (confirmBtn) confirmBtn.innerText = '💾 Confirm & PNG';
        isExporting = false;
        closeModal('preview-modal');
        brutalResetAfterDownload();
    });
}

function confirmAndShareNative() {
    if (!pendingBill || isExporting) return;
    isExporting = true;
    const billSnap = { ...pendingBill };
    commitPendingBillToDatabase();
    const targetElement = document.getElementById('actual-bill-to-render');
    const signBtnNode = targetElement ? targetElement.querySelector('#sign-btn') : null;
    const prevSignBtnDisplay = signBtnNode ? signBtnNode.style.display : '';
    if (signBtnNode) signBtnNode.style.display = 'none';

    const safeCust = (billSnap.customer || 'Invoice').replace(/[^a-zA-Z0-9]/g, '_');
    const caption = `🏪 Rabi Kapada Pasal\n📄 Invoice #${billSnap.invoiceNum}\n👤 ${billSnap.customer}\n🧾 Bill: NRS ${parseInt(billSnap.billAmount || 0, 10).toLocaleString('en-IN')}\n🔴 Baki: NRS ${parseInt(billSnap.remaining || 0, 10).toLocaleString('en-IN')}`;

    shareElementAsImageNative(targetElement, `Invoice-${billSnap.invoiceNum}-${safeCust}.png`, caption, () => {
        if (signBtnNode) signBtnNode.style.display = prevSignBtnDisplay;
        isExporting = false;
        closeModal('preview-modal');
        brutalResetAfterDownload();
    });
}

function shareWA() {
    const bill = extractPendingBillData();
    if (!bill || !bill.customer) { alert("Enter customer details first."); return; }
    let msg = `🏪 *Rabi Kapada Pasal*\n\n📄 *Invoice Draft / Details*\n👤 Customer: ${bill.customer}\n`;
    if (bill.items && bill.items.length > 0) {
        msg += `\n📦 *Items:*\n`;
        bill.items.forEach(it => {
            msg += `- ${it.desc} (${it.qty} pcs)\n`;
        });
    }
    msg += `\n💵 *Total Bill:* NRS ${parseInt(bill.billAmount || 0, 10).toLocaleString('en-IN')}`;
    if (parseFloat(bill.remaining) > 0) msg += `\n🔴 *Baki (Remaining):* NRS ${parseInt(bill.remaining || 0, 10).toLocaleString('en-IN')}`;

    const cu = cloudCustomers[bill.customer];
    let phone = (cu && cu.phone) ? cu.phone.replace(/\D/g, '') : '';
    if (phone) {
        window.open('https://wa.me/' + phone + '?text=' + encodeURIComponent(msg), '_blank');
    } else {
        window.open('https://api.whatsapp.com/send?text=' + encodeURIComponent(msg), '_blank');
    }
}

function confirmAndDownloadPDF() {
    if (!pendingBill || isExporting) return;
    isExporting = true;
    const billSnap = { ...pendingBill };
    commitPendingBillToDatabase();
    const targetElement = document.getElementById('actual-bill-to-render');
    const signBtnNode = targetElement ? targetElement.querySelector('#sign-btn') : null;
    const prevSignBtnDisplay = signBtnNode ? signBtnNode.style.display : '';
    if (signBtnNode) signBtnNode.style.display = 'none';

    const safeCust = (billSnap.customer || 'Invoice').replace(/[^a-zA-Z0-9]/g, '_');

    downloadElementAsPDF(targetElement, `Invoice-${billSnap.invoiceNum}-${safeCust}.pdf`, () => {
        if (signBtnNode) signBtnNode.style.display = prevSignBtnDisplay;
        isExporting = false;
        closeModal('preview-modal');
        brutalResetAfterDownload();
    });
}

function deleteBill(key) {
    const b = allBills.find(x => x.key === key);
    if (!b) return;

    if (confirm(`⚠️ Are you sure you want to delete Invoice #${b.invoiceNum} for ${b.customer}?`)) {
        const custName = b.customer;
        allBillsMap.delete(key);
        allBills = allBills.filter(x => x.key !== key);
        queueDatabaseWrite('nwh/bills/' + key, 'remove', null);
        recalculateCustomerLedger(custName);
        closeModal('bill-modal');
        scheduleRender();
    }
}

function deleteCustomer(name) {
    if (!name) return;
    if (confirm(`⚠️ Are you sure you want to delete customer "${name}" and all their bills?`)) {
        const safePathName = sanitizeCustomerKey(name);

        queueDatabaseWrite('nwh/customers/' + safePathName, 'remove', null);

        if (Array.isArray(allBills)) {
            allBills.forEach(b => {
                if (b && b.customer === name && b.key) {
                    allBillsMap.delete(b.key);
                    queueDatabaseWrite('nwh/bills/' + b.key, 'remove', null);
                }
            });
        }

        delete cloudCustomers[name];
        allBills = allBills.filter(b => b.customer !== name);

        closeModal('bill-modal');
        scheduleRender();
    }
}

function loadBillForEdit(key) {
    const bill = allBills.find(b => b.key === key);
    if (!bill) return;

    editBillKey = bill.key;
    editInvoiceNum = bill.invoiceNum;
    editOriginalCustomer = bill.customer;

    document.getElementById('customer-name').value = bill.customer || '';
    document.getElementById('customer-phone').value = bill.phone || '';
    document.getElementById('customer-address').value = bill.address || '';
    if (document.getElementById('vat-bill-no')) document.getElementById('vat-bill-no').value = bill.vatBillNo || '';
    if (document.getElementById('transport-name')) document.getElementById('transport-name').value = bill.transportName || '';
    if (document.getElementById('bilti-no')) document.getElementById('bilti-no').value = bill.biltiNo || '';

    document.getElementById('current-date-ad').value = bill.date || todayStr;
    updateBSDate();
    if (bill.cashPaidDate) document.getElementById('cash-paid-date').value = bill.cashPaidDate;

    const itemsTbody = document.getElementById('invoice-items');
    itemsTbody.innerHTML = '';
    if (bill.items && bill.items.length > 0) {
        bill.items.forEach(it => addRow(it.desc, it.qty, it.rate, it.code));
    } else {
        addRow();
    }

    const notesContainer = document.getElementById('notes-container');
    if (notesContainer) {
        notesContainer.innerHTML = '';
        if (bill.billNotes && bill.billNotes.length > 0) {
            bill.billNotes.forEach(n => addNoteRow(n.date, n.text));
        } else { addNoteRow(); }
    }

    const pokaContainer = document.getElementById('poka-groups-container');
    if (pokaContainer) {
        pokaContainer.innerHTML = '';
        if (bill.pokaDetails && bill.pokaDetails.length > 0) {
            bill.pokaDetails.forEach(group => addPokaGroup(group.items, group.vat || '', true));
        } else {
            addPokaGroup(null, '', true);
        }
    }

    document.getElementById('total-poka').value = bill.totalPoka || '';
    document.getElementById('transport-expense').value = bill.transport || '';
    document.getElementById('discount-amount').value = bill.discount || '';
    document.getElementById('prev-balance').value = bill.prevBalance || '';

    editBillModalPaymentsSum = 0;
    if (bill.payments && typeof bill.payments === 'object') {
        Object.values(bill.payments).forEach(p => { if (p) editBillModalPaymentsSum += (parseFloat(p.amount) || 0); });
    }
    const initialCashPaid = Math.max(0, (parseFloat(bill.paid) || 0) - editBillModalPaymentsSum);
    document.getElementById('cash-paid').value = initialCashPaid || '';

    document.getElementById('invoice-number').innerText = bill.invoiceNum;
    document.getElementById('tab-invoice').innerHTML = `🧾 <span style="color:var(--red);">Editing #${bill.invoiceNum}</span>`;

    calc();
    closeModal('bill-modal');
    switchTab('invoice');
}

// ============================================================
// PAYMENT AUDIT TRAIL & REVERSAL
// ============================================================
function reverseBillPayment(billKey, payId) {
    const b = allBills.find(x => x.key === billKey);
    if (!b || !b.payments || !b.payments[payId]) return;
    const p = b.payments[payId];
    const amt = parseFloat(p.amount) || 0;

    if (!confirm(`Reverse payment of NRS ${amt.toLocaleString('en-IN')} (${p.date || ''})?`)) return;

    b.paid = String(Math.max(0, (parseFloat(b.paid) || 0) - amt));
    delete b.payments[payId];

    queueDatabaseWrite(`nwh/bills/${billKey}/payments/${payId}`, 'remove', null);
    queueDatabaseWrite(`nwh/bills/${billKey}/paid`, 'set', b.paid);

    recalculateCustomerLedger(b.customer);
    closeModal('bill-modal');
    scheduleRender();
}

function showBillDetail(key) {
    const b = allBills.find(x => x.key === key); if (!b) return;
    document.getElementById('modal-title').innerText = `Invoice #${b.invoiceNum} — ${b.customer}`;

    let iHtml = '';
    if (b.items && b.items.length) {
        iHtml = `<div style="margin:12px 0;border:1px solid var(--border);border-radius:10px;overflow:hidden;"><table style="width:100%;border-collapse:collapse;font-size:.79rem;"><thead><tr style="background:var(--surface2);"><th style="padding:7px 10px;text-align:left;">Item</th><th style="padding:7px 10px;text-align:right;">Qty</th><th style="padding:7px 10px;text-align:right;">Rate</th><th style="padding:7px 10px;text-align:right;">Total</th></tr></thead><tbody>`;
        b.items.forEach(it => { iHtml += `<tr style="border-top:1px solid var(--border)"><td style="padding:6px 10px">${escapeHtmlAttr(it.desc)}</td><td style="padding:6px 10px;text-align:right">${escapeHtmlAttr(it.qty)}</td><td style="padding:6px 10px;text-align:right">${escapeHtmlAttr(it.rate || '')}</td><td style="padding:6px 10px;text-align:right;font-weight:500">${parseInt(it.amount || 0, 10).toLocaleString('en-IN')}</td></tr>`; });
        iHtml += '</tbody></table></div>';
    }

    let payHistoryHtml = '';
    if (b.payments && typeof b.payments === 'object' && Object.keys(b.payments).length > 0) {
        payHistoryHtml = `<div class="sec-div">Recorded Payments</div>`;
        Object.entries(b.payments).forEach(([pid, p]) => {
            if (!p) return;
            payHistoryHtml += `<div class="d-row" style="align-items:center;">
                <span>${escapeHtmlAttr(p.date || '')} • <strong>${escapeHtmlAttr(p.mode || 'Cash')}</strong> ${p.note ? `(${escapeHtmlAttr(p.note)})` : ''}</span>
                <span style="display:flex;align-items:center;gap:8px;">
                    <strong style="color:var(--green);">NRS ${parseInt(p.amount || 0, 10).toLocaleString('en-IN')}</strong>
                    <button class="btn btn-red btn-sm" onclick="reverseBillPayment('${key}','${escapeJsStr(pid)}')" title="Reverse Payment">↩️</button>
                </span>
            </div>`;
        });
    }

    const baki = parseInt(b.remaining, 10) || 0;

    document.getElementById('modal-body').innerHTML = `
        <div class="d-row"><span class="d-label">Date</span><span class="d-val">${escapeHtmlAttr(b.date)} / ${escapeHtmlAttr(b.dateBS || '')}</span></div>
        ${b.vatBillNo ? `<div class="d-row"><span class="d-label" style="color:var(--accent);">VAT Bill #</span><span class="d-val" style="color:var(--accent);">${escapeHtmlAttr(b.vatBillNo)}</span></div>` : ''}
        ${b.transportName ? `<div class="d-row"><span class="d-label">🚚 Transport</span><span class="d-val">${escapeHtmlAttr(b.transportName)} ${b.biltiNo ? `(Bilti: ${escapeHtmlAttr(b.biltiNo)})` : ''}</span></div>` : ''}
        ${iHtml}
        <div class="d-row"><span class="d-label">Bill Amount</span><span class="d-val">NRS ${parseInt(b.billAmount || 0, 10).toLocaleString('en-IN')}</span></div>
        <div class="d-row"><span class="d-label">Purano Baki</span><span class="d-val">NRS ${parseInt(b.prevBalance || 0, 10).toLocaleString('en-IN')}</span></div>
        <div class="d-row"><span class="d-label">Paid</span><span class="d-val" style="color:var(--green)">NRS ${parseInt(b.paid || 0, 10).toLocaleString('en-IN')}</span></div>
        <div class="d-row"><span class="d-label" style="color:var(--red)">Remaining</span><span class="d-val" style="color:var(--red)">NRS ${baki.toLocaleString('en-IN')}</span></div>
        ${payHistoryHtml}
        <div style="display:flex; gap:8px; margin-top:16px; flex-wrap:wrap;">
            <button class="btn btn-ghost" style="flex:1; justify-content:center; border-color:var(--accent); color:var(--accent);" onclick="loadBillForEdit('${key}')">✏️ Edit Bill</button>
            ${baki > 0 ? `<button class="btn btn-green" style="flex:1; justify-content:center;" onclick="openPayModal('${key}','${escapeJsStr(b.customer || '')}',${baki})">💰 Pay</button>` : ''}
            <button class="btn btn-ghost" style="flex:1; justify-content:center; border-color:var(--red); color:var(--red);" onclick="deleteBill('${key}')">🗑️ Delete Bill</button>
        </div>
    `;
    document.getElementById('bill-modal').classList.add('open');
}

function showCustDetail(name) {
    const cu = cloudCustomers[name] || {};
    const baki = getCustomerTrueBalance(name);
    const safeName = escapeJsStr(name);

    let custPaymentsHtml = '';
    const custBills = getCustomerBillsChronological(name);
    const recentPayments = [];
    custBills.forEach(b => {
        if (b.payments && typeof b.payments === 'object') {
            Object.entries(b.payments).forEach(([pid, p]) => {
                if (p) recentPayments.push({ billKey: b.key, invNum: b.invoiceNum, pid, ...p });
            });
        }
    });

    if (recentPayments.length > 0) {
        custPaymentsHtml = `<div class="sec-div">Recent Ledger Payments</div>`;
        recentPayments.slice(-5).reverse().forEach(p => {
            custPaymentsHtml += `<div class="d-row" style="align-items:center;font-size:0.8rem;">
                <span>${escapeHtmlAttr(p.date || '')} (${escapeHtmlAttr(p.mode || 'Cash')}) #${escapeHtmlAttr(p.invNum)}</span>
                <span style="display:flex;align-items:center;gap:6px;">
                    <strong style="color:var(--green);">NRS ${parseInt(p.amount || 0, 10).toLocaleString('en-IN')}</strong>
                    <button class="btn btn-red btn-sm" onclick="reverseBillPayment('${p.billKey}','${escapeJsStr(p.pid)}')">↩️</button>
                </span>
            </div>`;
        });
    }

    let custRatesHtml = '';
    const custRates = getAllCustomerRatesSummary(name);
    if (custRates.length > 0) {
        custRatesHtml = `<div class="sec-div">Customer's Last Agreed Rates</div><div style="max-height:130px;overflow-y:auto;border:1px solid var(--border);border-radius:8px;padding:4px 10px;">`;
        custRates.slice(-10).reverse().forEach(r => {
            custRatesHtml += `<div class="d-row" style="font-size:0.78rem;padding:5px 0;">
                <span class="d-label">${escapeHtmlAttr(r.name)}</span>
                <span class="d-val" style="color:var(--green);">NRS ${Math.round(r.rate).toLocaleString('en-IN')}</span>
            </div>`;
        });
        custRatesHtml += `</div>`;
    }

    document.getElementById('modal-title').innerText = `👤 ${name}`;
    document.getElementById('modal-body').innerHTML = `
        <div class="d-row"><span class="d-label">📞 Phone</span><span class="d-val">${escapeHtmlAttr(cu.phone || '—')}</span></div>
        <div class="d-row"><span class="d-label">📍 Address</span><span class="d-val">${escapeHtmlAttr(cu.address || '—')}</span></div>
        <div class="d-row" style="font-size:.92rem;font-weight:700"><span class="d-label" style="color:${baki > 0 ? 'var(--red)' : 'var(--green)'}">🔴 Total Baki</span><span class="d-val" style="color:${baki > 0 ? 'var(--red)' : 'var(--green)'}">NRS ${baki.toLocaleString('en-IN')}</span></div>
        ${custRatesHtml}
        ${custPaymentsHtml}
        <button class="btn btn-ghost" style="width:100%; justify-content:center; margin-top:12px; border-color:var(--accent); color:var(--accent);" onclick="showLedgerStatement('${safeName}')">📜 View Statement of Account</button>
        <button class="btn btn-ghost" style="width:100%; justify-content:center; margin-top:8px;" onclick="openLedgerAdjustmentModal('${safeName}')">⚖️ Adjust / Fix Legacy Baki</button>
        ${baki > 0 ? `<button class="btn btn-green" style="width:100%;justify-content:center;margin-top:8px;" onclick="payFromLedger('${safeName}',${baki})">💰 Record Payment (FIFO)</button>` : ''}
        <button class="btn btn-red" style="width:100%;justify-content:center;margin-top:8px;" onclick="deleteCustomer('${safeName}')">🗑️ Delete Customer</button>
    `;
    document.getElementById('bill-modal').classList.add('open');
}

// ============================================================
// CHRONOLOGICAL STATEMENT OF ACCOUNT
// ============================================================
let _activeStatementCust = '';

function refreshCurrentStatement() {
    if (_activeStatementCust) showLedgerStatement(_activeStatementCust);
}

function formatDualDateCell(adDateStr) {
    if (!adDateStr || adDateStr === '—') return '—';
    const parts = adDateStr.split('-').map(Number);
    if (parts.length === 3 && !isNaN(parts[0])) {
        const bs = adToBS(parts[0], parts[1], parts[2]);
        if (bs) {
            return `<div style="font-weight:600;color:#1a1f36;">${escapeHtmlAttr(adDateStr)}</div><div style="font-size:10px;color:#64748b;font-family:'Tiro Devanagari Hindi',serif;">${bs.day} ${bs.monthName} ${bs.year}</div>`;
        }
    }
    return escapeHtmlAttr(adDateStr);
}

function showLedgerStatement(custName) {
    _activeStatementCust = custName;
    document.getElementById('ls-cust-name').innerText = custName;
    const cu = cloudCustomers[custName] || {};
    let subInfo = [];
    if (cu.address) subInfo.push(cu.address);
    if (cu.phone) subInfo.push('📞 ' + cu.phone);
    document.getElementById('ls-cust-sub').innerText = subInfo.join(' • ');

    const rangeMode = document.getElementById('ls-range-filter') ? document.getElementById('ls-range-filter').value : 'all';
    let cutoffDate = '';
    let periodText = 'Period: All Time';

    if (rangeMode === '30d') {
        const d = new Date();
        d.setDate(d.getDate() - 30);
        cutoffDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        periodText = `From ${cutoffDate} to Today`;
    } else if (rangeMode === 'month') {
        const d = new Date();
        cutoffDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
        periodText = `This Month (${cutoffDate} – Today)`;
    }

    const periodEl = document.getElementById('ls-period-label');
    if (periodEl) periodEl.innerText = periodText;

    const list = document.getElementById('ledger-statement-list');
    if (!list) return;
    list.innerHTML = '';

    let events = [];
    const custBills = getCustomerBillsChronological(custName);
    const openingBal = getCustomerOpeningBalance(custName, custBills);

    custBills.forEach((b, idx) => {
        const billTotal = parseFloat(b.billAmount) || 0;
        const totalPaidOnBill = parseFloat(b.paid) || 0;
        const billInvSeq = parseInt(b.invoiceNum, 10) || (idx + 1);

        let detailsLabel = `<strong>Invoice #${escapeHtmlAttr(b.invoiceNum || 'N/A')}</strong>`;
        if (b.vatBillNo) detailsLabel += ` <span style="color:#7c3aed;font-size:10.5px;">(VAT: ${escapeHtmlAttr(b.vatBillNo)})</span>`;
        if (b.transportName) detailsLabel += `<div style="font-size:10px;color:#64748b;">🚚 ${escapeHtmlAttr(b.transportName)}${b.biltiNo ? ' • Bilti: ' + escapeHtmlAttr(b.biltiNo) : ''}</div>`;

        events.push({
            date: b.date || '—',
            seq: billInvSeq * 1000,
            descHtml: detailsLabel,
            debit: billTotal,
            credit: 0
        });

        let modalPaymentsSum = 0;
        if (b.payments && typeof b.payments === 'object') {
            Object.values(b.payments).forEach((p, pIdx) => {
                if (!p) return;
                const amt = parseFloat(p.amount) || 0;
                modalPaymentsSum += amt;
                const pDate = p.date || b.date || '—';
                const seqNum = (pDate === b.date)
                    ? (billInvSeq * 1000 + 200 + pIdx)
                    : (billInvSeq * 1000 + 500 + pIdx);

                events.push({
                    date: pDate,
                    seq: seqNum,
                    descHtml: `Payment Received <span style="color:#059669;font-weight:600;">(${escapeHtmlAttr(p.mode || 'Cash')})</span>${p.note ? `<div style="font-size:10px;color:#64748b;">${escapeHtmlAttr(p.note)}</div>` : ''}`,
                    debit: 0,
                    credit: amt
                });
            });
        }

        const initialPaid = Math.max(0, Math.round(totalPaidOnBill - modalPaymentsSum));
        if (initialPaid > 0) {
            events.push({
                date: b.cashPaidDate || b.date || '—',
                seq: billInvSeq * 1000 + 100,
                descHtml: `Cash Paid on Bill #${escapeHtmlAttr(b.invoiceNum || '')}`,
                debit: 0,
                credit: initialPaid
            });
        }
    });

    events.sort((a, b) => {
        const dateCmp = String(a.date).localeCompare(String(b.date));
        if (dateCmp !== 0) return dateCmp;
        return a.seq - b.seq;
    });

    let runningBal = openingBal;
    const visibleEvents = [];

    events.forEach(e => {
        if (cutoffDate && e.date !== '—' && e.date < cutoffDate) {
            runningBal += e.debit;
            runningBal -= e.credit;
        } else {
            visibleEvents.push(e);
        }
    });

    let totalDebit = 0;
    let totalCredit = 0;

    let listHtml = `<tr style="border-bottom:1px solid #e2e8f0; background:#f8fafc;">
        <td style="padding:8px;">—</td>
        <td style="padding:8px; font-weight:700; color:#4a5280;">${cutoffDate ? 'Balance Brought Forward (B/F)' : 'Opening Balance (Purano Baki)'}</td>
        <td style="text-align:right; padding:8px;">${runningBal > 0 ? Math.round(runningBal).toLocaleString('en-IN') : '—'}</td>
        <td style="text-align:right; padding:8px;">—</td>
        <td style="text-align:right; font-weight:800; padding:8px; color:#1a1f36;">${Math.round(runningBal).toLocaleString('en-IN')}</td>
    </tr>`;

    visibleEvents.forEach((e, i) => {
        runningBal += e.debit;
        runningBal -= e.credit;
        totalDebit += e.debit;
        totalCredit += e.credit;
        const rowBg = i % 2 === 1 ? '#fafbff' : '#ffffff';

        listHtml += `<tr style="border-bottom:1px solid #f1f5f9; background:${rowBg};">
            <td style="padding:8px; vertical-align:top;">${formatDualDateCell(e.date)}</td>
            <td style="padding:8px; vertical-align:top;">${e.descHtml}</td>
            <td style="text-align:right; padding:8px; vertical-align:top; font-weight:600; color:#1a1f36;">${e.debit > 0 ? Math.round(e.debit).toLocaleString('en-IN') : ''}</td>
            <td style="text-align:right; padding:8px; vertical-align:top; color:#059669; font-weight:700;">${e.credit > 0 ? Math.round(e.credit).toLocaleString('en-IN') : ''}</td>
            <td style="text-align:right; padding:8px; vertical-align:top; font-weight:800; color:${runningBal > 0 ? '#dc2626' : '#059669'};">${Math.round(runningBal).toLocaleString('en-IN')}</td>
        </tr>`;
    });

    list.innerHTML = listHtml;

    const netBal = Math.round(runningBal);
    const closingEl = document.getElementById('ls-closing-bal');
    if (closingEl) {
        closingEl.innerText = `NRS ${netBal.toLocaleString('en-IN')}`;
        closingEl.style.color = netBal > 0 ? '#dc2626' : '#059669';
    }
    if (document.getElementById('ls-sum-debit')) document.getElementById('ls-sum-debit').innerText = `NRS ${Math.round(totalDebit).toLocaleString('en-IN')}`;
    if (document.getElementById('ls-sum-credit')) document.getElementById('ls-sum-credit').innerText = `NRS ${Math.round(totalCredit).toLocaleString('en-IN')}`;
    if (document.getElementById('ls-sum-net')) document.getElementById('ls-sum-net').innerText = `NRS ${netBal.toLocaleString('en-IN')}`;

    closeModal('bill-modal');
    document.getElementById('ledger-statement-modal').classList.add('open');
}

function shareStatementWA() {
    const custName = document.getElementById('ls-cust-name').innerText;
    const cu = cloudCustomers[custName];
    if (!cu || !cu.phone) { alert("No phone number found for this customer."); return; }
    const baki = getCustomerTrueBalance(custName);
    const msg = `🏪 *Rabi Kapada Pasal*\n\nNamaste *${custName}*,\nAccount Summary:\n🔴 *Total Due: NRS ${baki.toLocaleString('en-IN')}*`;
    window.open('https://wa.me/' + cu.phone.replace(/\D/g, '') + '?text=' + encodeURIComponent(msg), '_blank');
}

function downloadLedgerStatement() {
    const targetElement = document.getElementById('ledger-statement-render');
    const custName = document.getElementById('ls-cust-name').innerText || 'Customer';
    const safeCust = custName.replace(/[^a-zA-Z0-9]/g, '_');
    const btn = document.getElementById('ls-download-btn');
    if (btn) btn.innerText = '⏳ Saving...';

    downloadElementAsImage(targetElement, `Statement-${safeCust}.png`, () => {
        if (btn) btn.innerText = '🖼️ Save PNG';
    });
}

function shareStatementImageNative() {
    const targetElement = document.getElementById('ledger-statement-render');
    const custName = document.getElementById('ls-cust-name').innerText || 'Customer';
    const safeCust = custName.replace(/[^a-zA-Z0-9]/g, '_');
    const baki = getCustomerTrueBalance(custName);
    shareElementAsImageNative(targetElement, `Statement-${safeCust}.png`, `📜 Statement of Account - ${custName} (Closing Due: NRS ${baki.toLocaleString('en-IN')})`);
}

function downloadLedgerStatementPDF() {
    const targetElement = document.getElementById('ledger-statement-render');
    const custName = document.getElementById('ls-cust-name').innerText || 'Customer';
    const safeCust = custName.replace(/[^a-zA-Z0-9]/g, '_');
    downloadElementAsPDF(targetElement, `Statement-${safeCust}.pdf`);
}

function payFromLedger(name, baki) {
    _payCust = name;
    _payKey = '';

    document.getElementById('pay-modal-title').innerText = `💰 Payment — ${name}`;
    document.getElementById('pay-baki-display').innerText = `NRS ${Math.round(baki).toLocaleString('en-IN')}`;
    document.getElementById('pay-amount-inp').value = '';
    document.getElementById('pay-note-inp').value = '';
    document.getElementById('pay-date-inp').value = todayStr;
    if (document.getElementById('pay-mode-inp')) document.getElementById('pay-mode-inp').value = 'Cash';

    closeModal('bill-modal');
    document.getElementById('pay-modal').classList.add('open');
}

function openPayModal(key, cust, baki) {
    _payKey = key;
    _payCust = cust;
    document.getElementById('pay-modal-title').innerText = `💰 Payment — ${cust}`;
    document.getElementById('pay-baki-display').innerText = `NRS ${Math.round(baki).toLocaleString('en-IN')}`;
    document.getElementById('pay-amount-inp').value = '';
    document.getElementById('pay-note-inp').value = '';
    document.getElementById('pay-date-inp').value = todayStr;
    if (document.getElementById('pay-mode-inp')) document.getElementById('pay-mode-inp').value = 'Cash';

    closeModal('bill-modal');
    document.getElementById('pay-modal').classList.add('open');
}

// ============================================================
// TRUE MULTI-BILL FIFO PAYMENT ALLOCATION
// ============================================================
function applyPaymentToSingleBill(bill, allocAmt, payDate, payMode, note) {
    const payId = generateOfflinePushKey(`nwh/bills/${bill.key}/payments`);
    const newPaid = Math.round((parseFloat(bill.paid) || 0) + allocAmt);
    const entry = { amount: Math.round(allocAmt), date: payDate, mode: payMode, note };

    bill.paid = newPaid.toString();
    if (!bill.payments || typeof bill.payments !== 'object') bill.payments = {};
    bill.payments[payId] = entry;

    queueDatabaseWrite(`nwh/bills/${bill.key}/paid`, 'set', newPaid.toString());
    queueDatabaseWrite(`nwh/bills/${bill.key}/payments/${payId}`, 'set', entry);
}

function confirmPayment() {
    const amount = parseFloat(document.getElementById('pay-amount-inp').value) || 0;
    const note = document.getElementById('pay-note-inp').value.trim();
    const payDate = document.getElementById('pay-date-inp').value || todayStr;
    const payMode = document.getElementById('pay-mode-inp') ? document.getElementById('pay-mode-inp').value : 'Cash';

    if (amount <= 0) { alert('Enter a valid amount'); return; }

    const custBills = _payCust ? getCustomerBillsChronological(_payCust) : [];

    if (_payKey) {
        const specificBill = allBills.find(b => b.key === _payKey);
        if (specificBill) {
            const billOwnUnpaid = Math.max(0, (parseFloat(specificBill.billAmount) || 0) - (parseFloat(specificBill.paid) || 0));
            const directAlloc = custBills.length > 1 && billOwnUnpaid > 0 ? Math.min(amount, billOwnUnpaid) : amount;
            applyPaymentToSingleBill(specificBill, directAlloc, payDate, payMode, note);

            let leftover = amount - directAlloc;
            if (leftover > 0 && custBills.length > 1) {
                for (const b of custBills) {
                    if (b.key === specificBill.key || leftover <= 0) continue;
                    const bUnpaid = Math.max(0, (parseFloat(b.billAmount) || 0) - (parseFloat(b.paid) || 0));
                    if (bUnpaid > 0) {
                        const spill = Math.min(leftover, bUnpaid);
                        applyPaymentToSingleBill(b, spill, payDate, payMode, note);
                        leftover -= spill;
                    }
                }
                if (leftover > 0) {
                    const latest = custBills[custBills.length - 1];
                    applyPaymentToSingleBill(latest, leftover, payDate, payMode, note);
                }
            }
        }
    } else if (custBills.length > 0) {
        let remainingToAllocate = amount;
        for (const b of custBills) {
            if (remainingToAllocate <= 0) break;
            const bOwnUnpaid = Math.max(0, (parseFloat(b.billAmount) || 0) - (parseFloat(b.paid) || 0));
            if (bOwnUnpaid > 0) {
                const alloc = Math.min(remainingToAllocate, bOwnUnpaid);
                applyPaymentToSingleBill(b, alloc, payDate, payMode, note);
                remainingToAllocate -= alloc;
            }
        }
        if (remainingToAllocate > 0) {
            const latestBill = custBills[custBills.length - 1];
            applyPaymentToSingleBill(latestBill, remainingToAllocate, payDate, payMode, note);
        }
    }

    let finalBal = 0;
    if (_payCust) {
        if (custBills.length > 0) {
            finalBal = recalculateCustomerLedger(_payCust);
        } else {
            const currentCustBal = getCustomerTrueBalance(_payCust);
            finalBal = Math.max(0, Math.round(currentCustBal - amount));
            if (!cloudCustomers[_payCust]) cloudCustomers[_payCust] = {};
            cloudCustomers[_payCust].balance = finalBal.toString();
            cloudCustomers[_payCust].openingBalance = finalBal.toString();
            queueDatabaseWrite('nwh/customers/' + _payCust, 'set', cloudCustomers[_payCust]);
        }

        document.getElementById('rec-date').innerText = payDate;
        document.getElementById('rec-cust').innerText = _payCust;
        if (document.getElementById('rec-mode')) document.getElementById('rec-mode').innerText = payMode;
        document.getElementById('rec-amt').innerText = Math.round(amount).toLocaleString('en-IN');
        document.getElementById('rec-baki').innerText = Math.round(finalBal).toLocaleString('en-IN');
        document.getElementById('rec-note').innerText = note || '—';
    }

    closeModal('pay-modal');
    document.getElementById('receipt-modal').classList.add('open');
    scheduleRender();
}

function shareReceiptWA() {
    const amt = document.getElementById('rec-amt').innerText;
    const baki = document.getElementById('rec-baki').innerText;
    const mode = document.getElementById('rec-mode') ? document.getElementById('rec-mode').innerText : 'Cash';
    const note = document.getElementById('rec-note').innerText;
    let msg = `🏪 *Rabi Kapada Pasal*\n✅ Payment Received: *NRS ${amt}* (${mode})\n🔴 Remaining Baki: *NRS ${baki}*`;
    if (note !== '—') msg += `\n📝 Note: ${note}`;

    const phone = cloudCustomers[_payCust]?.phone || '';
    window.open('https://wa.me/' + phone.replace(/\D/g, '') + '?text=' + encodeURIComponent(msg), '_blank');
}

function shareReceiptImageNative() {
    const targetElement = document.getElementById('thermal-receipt');
    const safeCustName = (_payCust || 'Customer').replace(/[^a-zA-Z0-9]/g, '_');
    const amt = document.getElementById('rec-amt').innerText;
    shareElementAsImageNative(targetElement, `Receipt-${safeCustName}.png`, `✅ Payment Receipt: NRS ${amt} - ${_payCust}`);
}

function downloadReceiptImage() {
    const targetElement = document.getElementById('thermal-receipt');
    const btn = document.querySelector('#receipt-modal .btn-primary');
    if (btn) btn.innerText = '⏳ Saving...';

    const safeCustName = (_payCust || 'Customer').replace(/[^a-zA-Z0-9]/g, '_');
    downloadElementAsImage(targetElement, `Receipt-${safeCustName}.png`, () => {
        if (btn) btn.innerText = '🖼️ Save PNG';
    });
}

function closeModal(id) { document.getElementById(id).classList.remove('open'); }

// ============================================================
// DOM VIRTUALIZATION FOR HISTORY & LEDGER
// ============================================================
function renderHistory() {
    const c = document.getElementById('history-container');
    if (!c) return;
    if (!allBills || !allBills.length) { c.innerHTML = `<div class="empty-state">No bills yet</div>`; return; }

    const frag = document.createDocumentFragment();
    const table = document.createElement('table');
    table.className = 'h-table';
    table.innerHTML = `<thead><tr><th>#</th><th>Customer</th><th>Bill</th><th>Paid</th><th>Baki</th></tr></thead>`;
    const tbody = document.createElement('tbody');

    for (let i = allBills.length - 1; i >= 0; i--) {
        const b = allBills[i];
        const baki = parseInt(b.remaining, 10) || 0;
        const tr = document.createElement('tr');
        tr.onclick = () => showBillDetail(b.key);
        tr.innerHTML = `
            <td><span style="font-weight:700;color:var(--accent)">#${escapeHtmlAttr(b.invoiceNum)}</span><br><span style="font-size:10px">${escapeHtmlAttr(b.date)}</span></td>
            <td><strong>${escapeHtmlAttr(b.customer)}</strong>${b.transportName ? `<br><span style="font-size:10px;color:var(--text3);">🚚 ${escapeHtmlAttr(b.transportName)}</span>` : ''}</td>
            <td>NRS ${parseInt(b.billAmount || 0, 10).toLocaleString('en-IN')}</td>
            <td style="color:var(--green)">${parseInt(b.paid || 0, 10).toLocaleString('en-IN')}</td>
            <td><span class="badge ${baki > 0 ? 'b-red' : 'b-green'}">${baki.toLocaleString('en-IN')}</span></td>
        `;
        tbody.appendChild(tr);
    }

    table.appendChild(tbody);
    frag.appendChild(table);
    c.innerHTML = '';
    c.appendChild(frag);
}

function renderLedger(resetLimit = false) {
    const c = document.getElementById('ledger-container');
    if (!c) return;

    const allCustNames = new Set(Object.keys(cloudCustomers || {}));
    if (Array.isArray(allBills)) {
        allBills.forEach(b => { if (b && b.customer) allCustNames.add(b.customer); });
    }

    if (!allCustNames.size) { c.innerHTML = `<div class="empty-state">No customers yet</div>`; return; }

    let totalMarketBaki = 0;
    const frag = document.createDocumentFragment();

    Array.from(allCustNames).sort().forEach(name => {
        const cu = cloudCustomers[name] || {};
        const baki = getCustomerTrueBalance(name);
        if (baki > 0) totalMarketBaki += baki;
        const attrName = escapeHtmlAttr(name);

        const div = document.createElement('div');
        div.className = 'ledger-card';
        div.onclick = () => showCustDetail(name);
        div.innerHTML = `<div style="flex:1; pointer-events:none;"><div class="lc-name">${attrName}</div><div class="lc-phone" style="margin-top:2px;">${escapeHtmlAttr(cu.phone || '—')}</div></div><div style="text-align:right; pointer-events:none;"><div class="lc-baki ${baki > 0 ? 'due' : 'ok'}">NRS ${Math.round(baki).toLocaleString('en-IN')}</div><span class="badge ${baki > 0 ? 'b-red' : 'b-green'}">${baki > 0 ? 'Due' : 'Cleared'}</span></div>`;
        frag.appendChild(div);
    });

    c.innerHTML = '';
    c.appendChild(frag);

    const totalBadge = document.getElementById('ledger-total-badge');
    if (totalBadge) {
        totalBadge.innerText = `Total Due: NRS ${Math.round(totalMarketBaki).toLocaleString('en-IN')}`;
    }
}

// ============================================================
// SERVICE WORKER REGISTRATION (AUTO-CACHE CLEARING)
// ============================================================
if ('serviceWorker' in navigator) {
    window.addEventListener('load', async () => {
        try {
            const regs = await navigator.serviceWorker.getRegistrations();
            for (const reg of regs) await reg.update();
            await navigator.serviceWorker.register('./sw.js');
        } catch (err) {
            console.warn('ServiceWorker update failed:', err);
        }
    });
}
