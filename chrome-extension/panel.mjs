import {
  BeforeSubmitError, COLUMNS, FORM_ID, LABELS, digest, exportCsv, normalizeImport, planRows, runBatch, targetView,
} from "./batch.mjs";
import {DiagnosticSession} from "./diagnostic.mjs";
import {operateForm} from "./form.mjs";

const get = (id) => document.getElementById(id);
const tabId = Number(new URL(location.href).searchParams.get("tab"));
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const recordPrefix = "result:";
const jobPrefix = "job:";
const batchLock = "gform-batch";
const readinessTimeoutMs = 12000;
const manualLogin = "Login secara manual di tab Google Form dengan akun yang sama, lalu jalankan Dry Run dan Resume.";
let ledger = {};
let pausedJobs = new Set();
let data = null;
let checked = null;
let busy = false;
let running = false;
let stopRequested = false;
const diagnostic = new DiagnosticSession(tabId);
let diagnosticStatus = "Belum ada data diagnostik.";
let diagnosticError = false;

class SubmitDiagnostic extends Error {}

function logSubmit(row, stage, details = {}) {
  console.info(`[gform-submit] ${stage} ${JSON.stringify({row, ...details})}`);
}

function message(text, error = false) {
  get("status").textContent = text;
  get("status").dataset.error = String(error);
}

function setDiagnosticStatus(text, error = false) {
  diagnosticStatus = text;
  diagnosticError = Boolean(error);
  get("diag-status").textContent = diagnosticStatus;
  get("diag-status").dataset.error = String(diagnosticError);
}

function bounds() {
  return [get("start-row").valueAsNumber, get("end-row").valueAsNumber];
}

function pendingResult() {
  return Object.entries(ledger).find(([, item]) => item.status === "pending");
}

function startBlockReason(plan, matchesJob) {
  if (busy) return running ? "Pengiriman di panel ini sedang berjalan." : "Panel sedang memproses permintaan.";
  if (!data) return "Impor prepared_data.json terlebih dahulu.";
  if (!plan) return "Pilih rentang baris yang valid.";
  if (!plan.ready.length) {
    return plan.pending
      ? "Tidak ada baris siap. Data berstatus pending harus diverifikasi sebelum dikirim ulang."
      : "Tidak ada baris siap dalam rentang ini.";
  }
  if (!checked) return "Jalankan Dry Run untuk rentang ini.";
  if (!get("permission").checked) return "Centang konfirmasi izin pemilik form.";
  if (matchesJob) return "Pengiriman untuk rentang ini dijeda. Gunakan Resume.";
  return "";
}

function render() {
  let plan = null;
  if (data) {
    try {
      plan = planRows(data, ...bounds(), ledger);
      const pendingNote = plan.pending ? ` ${plan.pending} di antaranya berstatus pending.` : "";
      get("summary").textContent = `${plan.ready.length} siap, ${plan.skipped} dilewati.${pendingNote}`;
    } catch (error) {
      get("summary").textContent = error.message;
    }
  } else {
    get("summary").textContent = "Pilih file untuk melihat data yang siap dikirim.";
  }

  const previewRows = (plan?.ready ?? []).slice(0, 5).map((item) => {
    const row = document.createElement("tr");
    for (const value of [item.row, ...COLUMNS.map((column) => item.values[column])]) {
      const cell = row.insertCell();
      cell.textContent = String(value);
    }
    return row;
  });
  get("rows").replaceChildren(...previewRows);
  get("preview").hidden = !previewRows.length;

  const totals = Object.values(ledger);
  const confirmed = totals.filter((item) => item.status.startsWith("confirmed")).length;
  const pendingCount = totals.filter((item) => item.status === "pending").length;
  const pending = pendingResult();
  get("history").textContent = totals.length
    ? `${confirmed} terkonfirmasi, ${pendingCount} pending, dari ${totals.length} catatan lokal.`
    : "Belum ada pengiriman yang tercatat.";
  get("pending").hidden = !pending;
  get("pending-detail").textContent = pending
    ? `Status baris ${pending[1].row} (${pending[1].sheet}) belum pasti. Periksa bukti penerimaan `
      + "atau konfirmasi dengan pemilik form sebelum menandai hasil."
    : "";

  const matchesJob = pausedJobs.has(checked?.signature);
  const reason = startBlockReason(plan, matchesJob);
  get("start-reason").textContent = reason;
  get("start-reason").hidden = !reason;
  get("dry").disabled = busy || !plan || !tabId;
  get("test-fill").disabled = busy || !checked || bounds()[0] !== bounds()[1] || plan?.ready.length !== 1;
  get("start").disabled = Boolean(reason);
  get("resume").disabled = !matchesJob || Boolean(startBlockReason(plan, false));
  get("stop").disabled = !running || stopRequested;
  get("file").disabled = busy;
  get("permission").disabled = busy;
  for (const id of ["start-row", "end-row"]) get(id).disabled = busy || !data;
  get("csv").disabled = busy || !totals.length;
  get("resolve-confirmed").disabled = busy || !pending;
  get("resolve-not-sent").disabled = busy || !pending;
  get("diag-start").disabled = busy || !tabId || diagnostic.recording;
  get("diag-probe").disabled = busy || !tabId;
  get("diag-compare").disabled = busy || !tabId;
  get("diag-stop").disabled = busy || !diagnostic.recording;
  get("diag-export").disabled = busy || !diagnostic.hasData || diagnostic.recording;
  get("diag-status").textContent = diagnosticStatus;
  get("diag-status").dataset.error = String(diagnosticError);
}

async function refreshHistory() {
  const state = await chrome.storage.local.get(null);
  ledger = Object.fromEntries(Object.entries(state)
    .filter(([key]) => key.startsWith(recordPrefix))
    .map(([key, value]) => [key.slice(recordPrefix.length), value]));
  pausedJobs = new Set(Object.keys(state).filter((key) => key.startsWith(jobPrefix))
    .map((key) => key.slice(jobPrefix.length)));
  if (state.job?.paused) pausedJobs.add(state.job.signature);
}

async function exclusive(operation) {
  if (busy) return;
  busy = true;
  render();
  try {
    await operation();
  } catch (error) {
    const detail = error.cause instanceof SubmitDiagnostic ? ` ${error.cause.message}` : "";
    message(error.message + detail, true);
  } finally {
    busy = false;
    running = false;
    stopRequested = false;
    render();
  }
}

async function lockBatch(operation) {
  await navigator.locks.request(batchLock, {ifAvailable: true}, async (lock) => {
    if (!lock) throw new Error("Panel lain sedang memproses form. Selesaikan proses di panel tersebut.");
    await refreshHistory();
    await operation();
  });
}

async function inject(mode, account = null, values = null, documentId = null) {
  try {
    const [execution] = await chrome.scripting.executeScript({
      target: documentId ? {tabId, documentIds: [documentId]} : {tabId},
      func: operateForm,
      args: [FORM_ID, LABELS, mode, account, values],
      injectImmediately: mode === "readiness",
    });
    if (execution?.result && ["readiness", "submit", "submission-state"].includes(mode)) {
      return {...execution.result, documentId: execution.documentId};
    }
    return execution?.result;
  } catch (error) {
    if (mode === "receipt") return false;
    if (mode === "submission-state" || mode === "readiness") return null;
    throw new Error("Tab form tidak dapat diakses. Buka lagi panel dari toolbar pada tab form.", {cause: error});
  }
}

const activationTimeoutMs = 1500;
let panelTabId = null;
let panelWindowId = null;

async function rememberPanelTab() {
  if (panelTabId) return {id: panelTabId, windowId: panelWindowId};
  const tab = await chrome.tabs.getCurrent().catch(() => null);
  if (!tab?.id) return null;
  panelTabId = tab.id;
  panelWindowId = tab.windowId ?? null;
  return {id: panelTabId, windowId: panelWindowId};
}

async function waitForActive(id, active, timeout = activationTimeoutMs) {
  const deadline = performance.now() + timeout;
  for (;;) {
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (!tab) return false;
    if (Boolean(tab.active) === active) return true;
    if (performance.now() >= deadline) return false;
    await delay(25);
  }
}

// Google Forms commits option state in requestAnimationFrame, which Chrome pauses
// while the form tab is hidden. The form tab must be active while filling.
async function activateFormTab() {
  if (!tabId) throw new Error("Panel tidak memiliki tabId.");
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) throw new Error("Tab Google Form sudah ditutup.");
  await rememberPanelTab();
  if (tab.active) return true;
  await chrome.windows.update(tab.windowId, {focused: true}).catch(() => {});
  await chrome.tabs.update(tabId, {active: true});
  if (!await waitForActive(tabId, true)) {
    throw new Error("Tab Google Form tidak dapat diaktifkan. Pastikan tab tersebut masih terbuka.");
  }
  return true;
}

async function restoreTabFocus() {
  const panel = await rememberPanelTab();
  if (!panel) return false;
  const tab = await chrome.tabs.get(panel.id).catch(() => null);
  if (!tab) return false;
  await chrome.windows.update(tab.windowId, {focused: true}).catch(() => {});
  await chrome.tabs.update(panel.id, {active: true}).catch(() => {});
  return waitForActive(panel.id, true).catch(() => false);
}

async function inspectTab() {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!targetView(tab?.url)) {
    throw new Error("Buka form target, lalu klik ikon extension dari tab tersebut.");
  }
  const result = await inject("inspect");
  if (result?.error) throw new Error(result.error);
  if (!result || !targetView(result.url)) throw new Error("URL dan locator form tidak dapat diverifikasi.");
  return result;
}

async function selectionSignature(account) {
  const [start, end] = bounds();
  const rows = data.rows.filter(({row}) => row >= start && row <= end)
    .map(({row, key}) => [row, key]);
  return digest([data.sheet, start, end, rows, account]);
}

function invalidateCheck() {
  checked = null;
  get("permission").checked = false;
  get("account").textContent = "Akun belum diperiksa untuk rentang ini.";
}

async function dryRun() {
  invalidateCheck();
  await refreshHistory();
  const {ready, skipped} = planRows(data, ...bounds(), ledger);
  message("Memeriksa Google Form…");
  const result = await inspectTab();
  get("account").textContent = result.email ? `Akun di form: ${result.email}` : "Form belum menampilkan akun Google.";
  if (!result.ready) {
    throw new Error("Locator ditemukan. Login manual di tab form atau periksa akses, lalu jalankan Dry Run lagi.");
  }
  checked = {
    email: result.email,
    formUrl: targetView(result.url),
    signature: await selectionSignature(result.email),
  };
  message(`Dry Run selesai: ${ready.length} siap, ${skipped} dilewati. Tidak ada respons dikirim.`);
}

async function testAutofill() {
  await lockBatch(async () => {
    const verified = checked;
    const [start, end] = bounds();
    const {ready} = planRows(data, start, end, ledger);
    if (!verified || start !== end || ready.length !== 1) {
      throw new Error("Pilih satu baris siap dan jalankan Dry Run sebelum Test Auto-fill.");
    }
    const tab = await chrome.tabs.get(tabId);
    if (targetView(tab.url) !== verified.formUrl) {
      invalidateCheck();
      throw new Error("Alamat form berubah. Jalankan Dry Run lagi.");
    }
    invalidateCheck();
    message(`Test Auto-fill baris ${ready[0].row} sedang berjalan tanpa pengiriman.`);
    await rememberPanelTab();
    const outcome = {ok: false};
    let diagnosticHooked = false;
    if (diagnostic.recording) {
      try {
        await diagnostic.beforeTestAutofill();
        diagnosticHooked = true;
      } catch (error) {
        setDiagnosticStatus(`Diagnostik gagal sebelum Test Auto-fill: ${error.message}`, true);
      }
    }
    try {
      await activateFormTab();
      const result = await inject("test-fill", verified.email, ready[0].values);
      if (!result?.fieldResults) throw new Error(result?.error || "Hasil Test Auto-fill tidak dapat diperiksa.");
      const failures = result.fieldResults.filter(({state}) => state !== "matched");
      const count = result.fieldResults.length;
      outcome.ok = failures.length === 0;
      outcome.total = count;
      outcome.matched = count - failures.length;
      outcome.failures = failures.map(({field, state}) => `${field} (${state})`);
      outcome.fields = result.fieldResults.map(({field, state}) => ({field, state}));
      const summary = `${count - failures.length}/${count} field cocok.`;
      const detail = failures.map(({field, state}) => `${field} (${state})`).join(", ");
      message(`Test Auto-fill: ${summary}${detail ? ` Gagal: ${detail}.` : ""} Tidak ada respons dikirim.`,
        Boolean(detail));
    } catch (error) {
      outcome.error = error.message;
      throw error;
    } finally {
      if (diagnosticHooked) {
        try {
          await diagnostic.afterTestAutofill(outcome);
          setDiagnosticStatus("Test Auto-fill terekam. Klik Hentikan Rekam untuk menyelesaikan.");
        } catch (error) {
          setDiagnosticStatus(`Diagnostik gagal setelah Test Auto-fill: ${error.message}`, true);
        }
      }
      await restoreTabFocus();
    }
  });
}

async function waitForForm(verified, {row, receipt} = {}) {
  const trace = (stage, details) => {
    if (row !== undefined) logSubmit(row, stage, details);
  };
  const isExpectedForm = (url) => receipt ? Boolean(targetView(url)) : targetView(url) === verified.formUrl;
  if (receipt) {
    if (!receipt.documentId) {
      throw new Error("Tab tidak lagi di dokumen konfirmasi respons sebelumnya.");
    }
    trace("navigation-start", {source: "receipt-link"});
    const opened = await inject("next-response", null, null, receipt.documentId);
    if (opened !== true) throw new Error(opened?.error || "Tautan respons baru tidak dapat dibuka.");
  }
  const deadline = performance.now() + readinessTimeoutMs;
  let previousProbe;
  let navigationLogged = false;
  let phase = "navigation";
  let detail = "Tab belum menyelesaikan navigasi ke Google Form target.";
  while (performance.now() < deadline) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error("Tab Google Form sudah ditutup.");
    if (tab.url?.startsWith("https://accounts.google.com/")) {
      trace("login-required", {surface: "google-account"});
      throw new Error(manualLogin);
    }
    if (tab.status === "complete" && !tab.pendingUrl && isExpectedForm(tab.url)) {
      if (receipt && !navigationLogged) {
        trace("navigation-complete");
        navigationLogged = true;
      }
      phase = "content-script";
      detail = "Pemeriksaan DOM belum dapat dijalankan di dokumen form baru.";
      const probe = await inject("readiness", verified.email);
      if (probe?.documentId && isExpectedForm(probe.url) &&
          (!receipt || probe.documentId !== receipt.documentId)) {
        if (probe.documentId !== previousProbe?.documentId) {
          trace("content-script-ready", {newDocument: Boolean(receipt)});
        }
        if (probe.account !== previousProbe?.account || probe.documentId !== previousProbe?.documentId) {
          trace("account-check", {state: probe.account});
        }
        if (probe.controls !== previousProbe?.controls || probe.dom !== previousProbe?.dom ||
            probe.documentId !== previousProbe?.documentId) {
          trace("form-controls-check", {state: probe.controls, dom: probe.dom});
        }
        previousProbe = probe;
        if (probe.account === "login-required") trace("login-required", {surface: "form-dialog"});
        if (probe.fatal) throw new Error(probe.detail);
        if (probe.ready) {
          trace("form-ready");
          return probe.documentId;
        }
        phase = probe.account === "matched" ? "form-controls" : "account";
        detail = probe.detail;
      }
    } else {
      phase = "navigation";
      detail = tab.url ? "Tab belum menyelesaikan navigasi ke Google Form target."
        : `Akses tab belum tersedia. Jika Google meminta login: ${manualLogin} `
          + "Buka kembali panel dari toolbar pada tab form jika diperlukan.";
    }
    await delay(150);
  }
  trace("readiness-timeout", {phase});
  if (phase === "account" && previousProbe?.account === "missing") throw new Error(manualLogin);
  throw new Error(`Batas waktu kesiapan form terlampaui. ${detail}`);
}

async function submitAndVerify(row, email, documentId) {
  let submitted;
  logSubmit(row.row, "submit-start");
  try {
    await activateFormTab();
  } catch (error) {
    throw new BeforeSubmitError(`Tab Google Form tidak dapat diaktifkan. ${error.message}`);
  }
  try {
    submitted = await inject("submit", email, row.values, documentId);
  } catch {
    logSubmit(row.row, "injection-interrupted");
  }
  if (submitted?.error) {
    logSubmit(row.row, "submit-error");
    if (submitted.blockedBeforeSubmit === true) throw new BeforeSubmitError(submitted.error);
    throw new SubmitDiagnostic(submitted.error);
  }
  const clickObserved = submitted?.clickObserved === true;
  logSubmit(row.row, "submit-result", {clickObserved});
  let lastState;
  let lastObservation;
  for (let attempt = 0; attempt < 60; attempt++) {
    const state = await inject("submission-state");
    lastState = state?.page ? {
      page: state.page,
      receipt: state.receipt,
      visibleAlerts: state.visibleAlerts,
      blockingOverlay: state.blockingOverlay,
      documentChanged: submitted?.documentId && state.documentId
        ? submitted.documentId !== state.documentId : null,
    } : {page: "unavailable"};
    const observation = JSON.stringify(lastState);
    if (observation !== lastObservation) {
      logSubmit(row.row, "page-observed", lastState);
      lastObservation = observation;
    }
    if (lastState.receipt) {
      logSubmit(row.row, "receipt-confirmed");
      return {documentId: state.documentId};
    }
    if (lastState.blockingOverlay) break;
    await delay(350);
  }
  logSubmit(row.row, lastState.blockingOverlay ? "receipt-blocked" : "receipt-timeout", {
    ...lastState, clickObserved,
  });
  if (lastState.blockingOverlay) {
    throw new SubmitDiagnostic("Google menampilkan dialog atau verifikasi tanpa konfirmasi penerimaan.");
  }
  if (lastState.page === "form" && clickObserved) {
    const alerts = lastState.visibleAlerts ? ` Peringatan terlihat: ${lastState.visibleAlerts}.` : "";
    throw new SubmitDiagnostic(`Klik teramati, tetapi halaman tetap di form.${alerts}`);
  }
  if (lastState.page === "response") {
    throw new SubmitDiagnostic("Halaman respons terbuka, tetapi teks konfirmasi penerimaan tidak dikenali.");
  }
  throw new SubmitDiagnostic("Klik atau halaman konfirmasi penerimaan tidak dapat diverifikasi.");
}

async function saveResult(row, status, sheet = data.sheet) {
  const entry = {row: row.row, sheet, status, updated: new Date().toISOString()};
  await chrome.storage.local.set({[`${recordPrefix}${row.key}`]: entry});
  ledger[row.key] = entry;
}

async function begin(resume) {
  await lockBatch(async () => {
    const verified = checked;
    if (!verified || !get("permission").checked) throw new Error("Dry Run dan izin pemilik form wajib dikonfirmasi.");
    const {ready} = planRows(data, ...bounds(), ledger);
    if (!ready.length) throw new Error("Tidak ada baris siap dikirim.");
    if (resume && !pausedJobs.has(verified.signature)) {
      throw new Error("Impor kembali JSON dan pilih rentang serta akun yang sama untuk Resume.");
    }
    if (!resume && pausedJobs.has(verified.signature)) {
      throw new Error("Pengiriman untuk rentang ini dijeda. Gunakan Resume.");
    }
    try {
      await waitForForm(verified);
    } catch (error) {
      invalidateCheck();
      throw error;
    }
    const confirmation = `KIRIM ${ready.length}`;
    if (window.prompt(
      `Akun: ${verified.email}\nSheet: ${data.sheet}, baris ${bounds().join("–")}\n`
      + `Respons yang akan dikirim: ${ready.length}\nKetik ${confirmation} untuk menyetujui.`,
    ) !== confirmation) {
      message("Pengiriman dibatalkan.");
      return;
    }
    const jobKey = `${jobPrefix}${verified.signature}`;
    const {job: legacyJob} = await chrome.storage.local.get("job");
    await chrome.storage.local.set({[jobKey]: true});
    if (legacyJob?.signature === verified.signature) await chrome.storage.local.remove("job");
    pausedJobs.add(verified.signature);
    running = true;
    get("progress").max = ready.length;
    get("progress").value = 0;
    render();
    let receipt = null;
    let documentId;
    let count;
    try {
      count = await runBatch(ready, {
        stopped: () => stopRequested,
        prepare: async (row) => {
          message(`Memeriksa baris ${row.row}…`);
          logSubmit(row.row, "next-row-start");
          if (!stopRequested) await activateFormTab();
          try {
            documentId = await waitForForm(verified, {row: row.row, receipt});
          } catch (error) {
            invalidateCheck();
            throw error;
          }
        },
        record: async (row, status) => {
          await saveResult(row, status);
          if (status === "confirmed") {
            get("progress").value++;
            render();
          }
        },
        submit: async (row) => {
          message(`Menunggu konfirmasi Google untuk baris ${row.row}…`);
          receipt = await submitAndVerify(row, verified.email, documentId);
        },
      });
    } finally {
      await restoreTabFocus();
    }
    if (count === ready.length) {
      await chrome.storage.local.remove(jobKey);
      pausedJobs.delete(verified.signature);
      message(`${count} respons terkonfirmasi.`);
    } else {
      message(`Dijeda. ${count} respons terkonfirmasi pada sesi ini. Buka form lagi untuk Resume.`);
    }
    invalidateCheck();
  });
}

async function reconcile(status) {
  const key = pendingResult()?.[0];
  if (!key) return;
  await lockBatch(async () => {
    const entry = ledger[key];
    if (entry?.status !== "pending") {
      message("Status ini sudah diperbarui di panel lain.");
      return;
    }
    const phrase = status === "confirmed_manual" ? "TERKIRIM" : "BELUM TERKIRIM";
    if (window.prompt(`Setelah hasil dipastikan, ketik ${phrase} untuk baris ${entry.row}.`) !== phrase) {
      message("Status sebelumnya tetap tercatat.");
      return;
    }
    await saveResult({key, row: entry.row}, status, entry.sheet);
    invalidateCheck();
    message("Status diperbarui. Jalankan Dry Run lagi sebelum mengirim.");
  });
}

get("file").addEventListener("change", () => void exclusive(async () => {
  invalidateCheck();
  data = null;
  get("source").textContent = "Belum ada file yang dipilih.";
  const file = get("file").files[0];
  if (!file) return;
  if (file.size > 10_000_000) throw new Error("JSON terlalu besar. Ekspor rentang yang lebih kecil.");
  message("Membaca file JSON…");
  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    throw new Error("File tidak dapat dibaca sebagai JSON.");
  }
  data = await normalizeImport(parsed);
  get("source").textContent = `Sheet ${data.sheet}, ${data.rows.length} baris ekspor.`;
  get("start-row").value = data.range[0];
  get("end-row").value = data.range[1];
  message("Data impor siap diperiksa.");
}));
for (const id of ["start-row", "end-row"]) get(id).addEventListener("input", () => {
  invalidateCheck();
  render();
});
get("permission").addEventListener("change", render);
get("dry").addEventListener("click", () => void exclusive(dryRun));
get("test-fill").addEventListener("click", () => void exclusive(testAutofill));
get("start").addEventListener("click", () => void exclusive(() => begin(false)));
get("resume").addEventListener("click", () => void exclusive(() => begin(true)));
get("stop").addEventListener("click", () => {
  stopRequested = true;
  render();
  message("Stop diminta. Respons yang sedang dikirim tetap diperiksa.");
});
get("resolve-confirmed").addEventListener("click", () => void exclusive(() => reconcile("confirmed_manual")));
get("resolve-not-sent").addEventListener("click", () => void exclusive(() => reconcile("not_sent")));
get("csv").addEventListener("click", () => {
  const url = URL.createObjectURL(new Blob([exportCsv(ledger)], {type: "text/csv;charset=utf-8"}));
  const link = document.createElement("a");
  link.href = url;
  link.download = "submission_results.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
async function diagnosticAction(label, operation) {
  await exclusive(async () => {
    try {
      await operation();
    } catch (error) {
      setDiagnosticStatus(`${label} gagal: ${error.message}`, true);
      throw error;
    }
  });
}
get("diag-start").addEventListener("click", () => void diagnosticAction("Mulai rekam", async () => {
  await diagnostic.start();
  setDiagnosticStatus(`Merekam diagnostik pasif (${diagnostic.events.length} event). Jalankan Test Auto-fill, lalu klik Hentikan Rekam.`);
}));
get("diag-probe").addEventListener("click", () => void diagnosticAction("Probe", async () => {
  const event = await diagnostic.probe("manual");
  const comparison = event.snapshot.checkboxComparison;
  const isolatedValue = comparison.isolated.first?.ariaChecked ?? "n/a";
  const mainValue = comparison.main.first?.ariaChecked ?? "n/a";
  setDiagnosticStatus(`Probe selesai: isolated=${isolatedValue}, MAIN=${mainValue}, ${comparison.agree ? "pembacaan sama" : "pembacaan berbeda"}.`);
}));
get("diag-compare").addEventListener("click", () => void diagnosticAction("Perbandingan", async () => {
  const event = await diagnostic.compareActivity();
  const result = event.result;
  const activeValue = result.active.checkboxComparison.isolated.first?.ariaChecked ?? "n/a";
  const backgroundValue = result.background.checkboxComparison.isolated.first?.ariaChecked ?? "n/a";
  setDiagnosticStatus(`Perbandingan selesai: aktif=${activeValue}, background=${backgroundValue}, ${result.comparison.agree ? "hasil sama" : "hasil berbeda"}.`);
}));
get("diag-stop").addEventListener("click", () => void diagnosticAction("Hentikan rekam", async () => {
  const event = await diagnostic.stop();
  const isolatedCount = event.observerLogs?.isolated?.result?.count ?? 0;
  const mainCount = event.observerLogs?.main?.result?.count ?? 0;
  setDiagnosticStatus(`Rekaman dihentikan. ${diagnostic.events.length} event dan ${isolatedCount + mainCount} perubahan DOM siap diekspor.`);
}));
get("diag-export").addEventListener("click", () => {
  if (busy || !diagnostic.hasData || diagnostic.recording) return;
  const url = URL.createObjectURL(new Blob([diagnostic.exportJson()], {type: "application/json;charset=utf-8"}));
  const link = document.createElement("a");
  link.href = url;
  link.download = "gform-diagnostic.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  setDiagnosticStatus("Diagnostic JSON diekspor.");
  render();
});
chrome.storage.onChanged.addListener(() => {
  if (!busy) void exclusive(refreshHistory);
});
void exclusive(async () => {
  await refreshHistory();
  message("Pilih prepared_data.json untuk memulai.");
});
