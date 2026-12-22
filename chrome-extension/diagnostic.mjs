import {FORM_ID, LABELS} from "./batch.mjs";
import {operateForm} from "./form.mjs";

const privateKeyPattern = /(?:cookie|cookies|token|tokens|credential|credentials|password|secret|authorization|session)/i;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function maskDiagnosticText(value) {
  return String(value ?? "").replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "<email>");
}

export function safeDiagnosticUrl(raw) {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const url = new URL(raw);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return null;
  }
}

function safeMessage(error) {
  return maskDiagnosticText(error?.message ?? error ?? "Kesalahan tidak dikenal")
    .replace(/https?:\/\/[^\s"'<>)]+/g, (candidate) => safeDiagnosticUrl(candidate) ?? "<url>")
    .slice(0, 320);
}

function maskString(value) {
  return maskDiagnosticText(value)
    .replace(/https?:\/\/[^\s"'<>)]+/g, (candidate) => safeDiagnosticUrl(candidate) ?? "<url>");
}

export function sanitizeDiagnostic(value, depth = 0) {
  if (depth > 16) return "<depth-limit>";
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "string") return maskString(value);
  if (Array.isArray(value)) return value.map((item) => sanitizeDiagnostic(item, depth + 1));
  if (typeof value === "object") {
    const clean = {};
    for (const [key, item] of Object.entries(value)) {
      if (privateKeyPattern.test(key) || item === undefined) continue;
      clean[key] = sanitizeDiagnostic(item, depth + 1);
    }
    return clean;
  }
  return undefined;
}

// Chrome serializes this function for injection, so all DOM helpers stay inside it.
export function diagnosticProbeInjected() {
  const mask = (value) => String(value ?? "").replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "<email>");
  const safeUrl = (raw) => {
    try {
      const url = new URL(raw);
      return `${url.protocol}//${url.host}${url.pathname}`;
    } catch {
      return null;
    }
  };
  const visible = (element) => Boolean(element?.getClientRects().length) &&
    getComputedStyle(element).visibility === "visible";
  const hasExtensionRuntime = typeof globalThis.chrome?.runtime?.id === "string" &&
    globalThis.chrome.runtime.id.length > 0;
  const executionContext = hasExtensionRuntime ? "isolated-extension" : "main-page";
  const normalizePath = (pathname) => pathname.replace(/^\/forms\/u\/[0-9]+\//, "/forms/");
  const formIdMatch = normalizePath(location.pathname).match(/\/forms\/d\/e\/([^/]+)\//);
  const responsePath = formIdMatch ? `/forms/d/e/${formIdMatch[1]}/formResponse` : null;
  const pathOk = (value) => {
    try {
      const url = new URL(value, location.href);
      return Boolean(responsePath) && url.origin === location.origin &&
        normalizePath(url.pathname) === responsePath;
    } catch {
      return false;
    }
  };
  const responseForms = [...document.querySelectorAll('form[method="POST" i]')]
    .filter((form) => pathOk(form.action));
  const form = responseForms.length === 1 ? responseForms[0] : null;
  const emailBoxes = [...document.querySelectorAll("[data-user-email-address]")];
  const boxesInForm = form ? [...form.querySelectorAll("[data-user-email-address]")] : [];
  const visibleBoxesInForm = boxesInForm.filter(visible);
  const emailBox = visibleBoxesInForm.length === 1 ? visibleBoxesInForm[0] : null;
  const exact = emailBox
    ? [...emailBox.querySelectorAll('[role="checkbox"]')].filter((element) =>
        visible(element) && /^(Rekam|Record)\b/iu.test(element.getAttribute("aria-label") ?? ""))
    : [];
  const allCheckboxes = [...document.querySelectorAll('[role="checkbox"], input[type="checkbox"]')];

  const safeToken = (value, limit) => mask(value).slice(0, limit);
  const safeClassList = (element) => [...(element.classList ?? [])]
    .slice(0, 24).map((token) => safeToken(token, 64));

  const describe = (element) => {
    const rect = element.getBoundingClientRect();
    const label = element.closest("label");
    const labelText = element.getAttribute("aria-label") ?? "";
    const ariaChecked = element.getAttribute("aria-checked");
    const chain = [];
    for (let node = element; node && chain.length < 10; node = node.parentElement) {
      chain.push(node.tagName.toLowerCase() +
        (node.id ? `#${safeToken(node.id, 80)}` : "") +
        (node.getAttribute("role") ? `[${safeToken(node.getAttribute("role"), 40)}]` : ""));
    }
    return {
      tag: element.tagName,
      id: element.id ? safeToken(element.id, 80) : null,
      role: element.getAttribute("role"),
      ariaLabelCategory: /^(Rekam|Record)\b/iu.test(labelText) ? "record-email"
        : /^Tidak$/iu.test(labelText.trim()) ? "tidak" : labelText ? "other" : "none",
      ariaChecked,
      ariaCheckedBoolean: ariaChecked === "true" ? true : ariaChecked === "false" ? false : null,
      checkedProperty: "checked" in element ? Boolean(element.checked) : null,
      defaultChecked: "defaultChecked" in element ? Boolean(element.defaultChecked) : null,
      matchesCheckedPseudo: Boolean(element.matches(":checked")),
      className: safeClassList(element).join(" "),
      classNameList: safeClassList(element),
      visible: visible(element),
      isConnected: Boolean(element.isConnected),
      hasShadowRoot: Boolean(element.shadowRoot),
      exactExtensionLocatorMatch: exact.includes(element),
      inResponseForm: Boolean(form && form.contains(element)),
      inEmailBox: Boolean(emailBox && emailBox.contains(element)),
      rect: {
        x: Math.round(rect.x), y: Math.round(rect.y),
        w: Math.round(rect.width), h: Math.round(rect.height),
      },
      path: chain,
      label: label ? {
        htmlFor: label.htmlFor ? safeToken(label.htmlFor, 80) : null,
        control: label.control
          ? label.control.tagName + (label.control.id ? `#${safeToken(label.control.id, 80)}` : "")
          : null,
        matchesControl: label.control === element,
      } : null,
      children: [...element.children].slice(0, 12).map((child) => ({
        tag: child.tagName,
        id: child.id ? safeToken(child.id, 80) : null,
        role: child.getAttribute("role"),
        ariaChecked: child.getAttribute("aria-checked"),
        checkedProperty: "checked" in child ? Boolean(child.checked) : null,
        classNameList: safeClassList(child),
      })),
    };
  };

  const checkboxReads = exact.map(describe);
  return {
    url: safeUrl(location.href),
    readyState: document.readyState,
    visibilityState: document.visibilityState,
    hasFocus: document.hasFocus(),
    isTop: window === window.top,
    frameCount: window.frames.length,
    iframeCount: document.querySelectorAll("iframe").length,
    executionContext,
    extensionContextPresent: hasExtensionRuntime,
    formCount: document.querySelectorAll("form").length,
    responseFormCount: responseForms.length,
    roleCheckboxCount: document.querySelectorAll('[role="checkbox"]').length,
    nativeCheckboxCount: document.querySelectorAll('input[type="checkbox"]').length,
    ariaCheckedCount: document.querySelectorAll("[aria-checked]").length,
    emailBoxesAllCount: emailBoxes.length,
    emailBoxesInFormCount: boxesInForm.length,
    emailBoxesInFormVisibleCount: visibleBoxesInForm.length,
    exactLocatorCount: exact.length,
    checkboxReads,
    allCheckboxes: allCheckboxes.slice(0, 20).map(describe),
    allAriaChecked: [...document.querySelectorAll("[aria-checked]")].slice(0, 40).map((element) => ({
      tag: element.tagName,
      id: element.id ? safeToken(element.id, 80) : null,
      role: element.getAttribute("role"),
      ariaChecked: element.getAttribute("aria-checked"),
      ariaLabelCategory: /^(Rekam|Record)\b/iu.test(element.getAttribute("aria-label") ?? "")
        ? "record-email"
        : /^Tidak$/iu.test((element.getAttribute("aria-label") ?? "").trim()) ? "tidak" : "other",
      visible: visible(element),
      inResponseForm: Boolean(form && form.contains(element)),
      inEmailBox: Boolean(element.closest("[data-user-email-address]")),
      exactExtensionLocatorMatch: exact.includes(element),
      classNameList: safeClassList(element),
    })),
  };
}

// Passive observer. It records only structural identifiers and allowlisted attribute state.
export function installDiagnosticObserverInjected() {
  const storageKey = "__gformDiagnosticObserverV1";
  const previous = globalThis[storageKey];
  if (previous?.observer) previous.observer.disconnect();
  const mask = (value) => String(value ?? "").replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "<email>");
  const safeUrl = (raw) => {
    try {
      const url = new URL(raw);
      return `${url.protocol}//${url.host}${url.pathname}`;
    } catch {
      return null;
    }
  };
  const hasExtensionRuntime = typeof globalThis.chrome?.runtime?.id === "string" &&
    globalThis.chrome.runtime.id.length > 0;
  const startedAt = performance.now();
  const state = globalThis[storageKey] = {
    startedAt,
    log: [],
    dropped: 0,
  };
  const marks = '[role="checkbox"], [role="radio"], input[type="checkbox"], ' +
    '[aria-checked], [data-user-email-address]';
  const describe = (node) => {
    if (node.nodeType !== 1) return String(node.nodeName);
    return node.tagName +
      (node.id ? `#${mask(node.id).slice(0, 80)}` : "") +
      (node.getAttribute("role") ? `[${mask(node.getAttribute("role")).slice(0, 40)}]` : "");
  };
  const relevant = (node) => node?.nodeType === 1 && (
    Boolean(node.matches?.(marks)) ||
    Boolean(node.closest?.(marks)) ||
    Boolean(node.querySelector?.(marks))
  );
  const safeAttribute = (attr, raw) => {
    if (raw === null) return null;
    if (attr === "data-user-email-address") return "<redacted>";
    if (attr === "style") return "<present>";
    if (attr === "class") {
      return String(raw).split(/\s+/u).filter(Boolean).slice(0, 24)
        .map((token) => mask(token).slice(0, 64));
    }
    return mask(raw).slice(0, 120);
  };
  const push = (entry) => {
    if (state.log.length < 600) {
      entry.t = Math.round(performance.now() - startedAt);
      state.log.push(entry);
    } else {
      state.dropped++;
    }
  };
  state.observer = new MutationObserver((records) => {
    for (const record of records) {
      const target = record.target.nodeType === 1
        ? record.target
        : record.target.parentElement;
      if (!target) continue;
      if (record.type === "attributes") {
        if (!relevant(target)) continue;
        push({
          kind: "attributes",
          target: describe(target),
          attr: record.attributeName,
          oldValue: safeAttribute(record.attributeName, record.oldValue),
          newValue: safeAttribute(record.attributeName, target.getAttribute(record.attributeName)),
        });
      } else {
        const added = [...record.addedNodes].filter(relevant).map(describe);
        const removed = [...record.removedNodes].filter(relevant).map(describe);
        if (!relevant(target) && !added.length && !removed.length) continue;
        push({kind: "childList", target: describe(target), added, removed});
      }
    }
  });
  state.observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeOldValue: true,
    attributeFilter: [
      "aria-checked", "checked", "class", "style", "role", "id", "for",
      "tabindex", "disabled", "aria-disabled", "data-user-email-address",
    ],
  });
  return {
    installed: true,
    replacedExisting: Boolean(previous),
    startedAtMs: Math.round(startedAt),
    url: safeUrl(location.href),
    visibilityState: document.visibilityState,
    hasFocus: document.hasFocus(),
    executionContext: hasExtensionRuntime ? "isolated-extension" : "main-page",
    extensionContextPresent: hasExtensionRuntime,
  };
}

export function collectDiagnosticObserverInjected(disconnect = true) {
  const storageKey = "__gformDiagnosticObserverV1";
  const state = globalThis[storageKey];
  const hasExtensionRuntime = typeof globalThis.chrome?.runtime?.id === "string" &&
    globalThis.chrome.runtime.id.length > 0;
  if (!state) {
    return {
      installed: false,
      elapsedMs: 0,
      count: 0,
      dropped: 0,
      logIncluded: false,
      log: [],
      executionContext: hasExtensionRuntime ? "isolated-extension" : "main-page",
    };
  }
  const output = {
    installed: true,
    elapsedMs: Math.round(performance.now() - state.startedAt),
    count: state.log.length,
    dropped: state.dropped,
    logIncluded: Boolean(disconnect),
    log: disconnect ? state.log : [],
    visibilityState: document.visibilityState,
    executionContext: hasExtensionRuntime ? "isolated-extension" : "main-page",
  };
  if (disconnect) {
    state.observer.disconnect();
    delete globalThis[storageKey];
  }
  return output;
}

function wrapExecution(execution, tabId, world) {
  return {
    tabId,
    world,
    frameId: execution.frameId ?? null,
    documentId: execution.documentId ?? null,
    result: execution.result ?? null,
  };
}

function describeTab(tab) {
  return {
    id: tab.id ?? null,
    windowId: tab.windowId ?? null,
    active: Boolean(tab.active),
    status: tab.status ?? null,
    discarded: Boolean(tab.discarded),
    url: safeDiagnosticUrl(tab.url),
  };
}

async function getBoundTab(tabId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) throw new Error("Tab yang terikat panel tidak ditemukan.");
  return tab;
}

function normalizeCheckboxReads(snapshot) {
  return (snapshot?.result?.checkboxReads ?? []).map((item) => ({
    tag: item.tag,
    id: item.id,
    role: item.role,
    ariaChecked: item.ariaChecked,
    ariaCheckedBoolean: item.ariaCheckedBoolean,
    checkedProperty: item.checkedProperty,
    classNameList: item.classNameList,
    visible: item.visible,
    isConnected: item.isConnected,
    inResponseForm: item.inResponseForm,
    inEmailBox: item.inEmailBox,
    label: item.label,
  }));
}

function compareCheckboxWorlds(isolated, main) {
  const isolatedChecks = normalizeCheckboxReads(isolated);
  const mainChecks = normalizeCheckboxReads(main);
  const differences = [];
  if (isolated.result?.exactLocatorCount !== main.result?.exactLocatorCount) {
    differences.push("locatorCount");
  }
  if (JSON.stringify(isolatedChecks) !== JSON.stringify(mainChecks)) {
    differences.push("checkboxReads");
  }
  if (isolated.result?.ariaCheckedCount !== main.result?.ariaCheckedCount) {
    differences.push("ariaCheckedCount");
  }
  return {
    agree: differences.length === 0,
    differences,
    isolated: {
      count: isolatedChecks.length,
      first: isolatedChecks[0] ?? null,
      readings: isolatedChecks,
    },
    main: {
      count: mainChecks.length,
      first: mainChecks[0] ?? null,
      readings: mainChecks,
    },
  };
}

function compareSnapshots(first, second) {
  const firstIsolated = first.checkboxComparison.isolated;
  const secondIsolated = second.checkboxComparison.isolated;
  const firstCheckbox = firstIsolated.first;
  const secondCheckbox = secondIsolated.first;
  const sameDocumentId = Boolean(first.isolated.documentId) &&
    first.isolated.documentId === second.isolated.documentId;
  const sameFrameId = first.isolated.frameId === second.isolated.frameId &&
    first.main.frameId === second.main.frameId;
  const sameCheckboxId = firstCheckbox?.id === secondCheckbox?.id;
  const sameAriaChecked = firstCheckbox?.ariaChecked === secondCheckbox?.ariaChecked;
  const sameClassName = JSON.stringify(firstCheckbox?.classNameList ?? null) ===
    JSON.stringify(secondCheckbox?.classNameList ?? null);
  const sameCheckboxRead = JSON.stringify(firstIsolated.readings) ===
    JSON.stringify(secondIsolated.readings);
  return {
    agree: sameDocumentId && sameFrameId && sameCheckboxRead &&
      sameCheckboxId && sameAriaChecked && sameClassName,
    sameDocumentId,
    sameFrameId,
    sameCheckboxId,
    sameAriaChecked,
    sameClassName,
    sameCheckboxRead,
    active: {
      firstTabActive: first.tab.active,
      secondTabActive: second.tab.active,
      firstVisibilityState: first.isolated.result.visibilityState,
      secondVisibilityState: second.isolated.result.visibilityState,
    },
  };
}

async function runExactInspect(tabId) {
  try {
    const [executed] = await chrome.scripting.executeScript({
      target: {tabId},
      func: operateForm,
      args: [FORM_ID, LABELS, "inspect", null, null],
    });
    const result = executed.result;
    return {
      tabId,
      frameId: executed.frameId ?? null,
      documentId: executed.documentId ?? null,
      result: result?.error
        ? {error: safeMessage(result.error)}
        : {
            ready: Boolean(result?.ready),
            accountPresent: Boolean(result?.email),
            url: safeDiagnosticUrl(result?.url),
          },
    };
  } catch (error) {
    return {tabId, error: safeMessage(error)};
  }
}

export async function probeTab(tabId) {
  const tab = await getBoundTab(tabId);
  let isolated;
  let main;
  try {
    [isolated] = await chrome.scripting.executeScript({
      target: {tabId},
      func: diagnosticProbeInjected,
    });
  } catch (error) {
    throw new Error(`Isolated world tidak dapat dibaca: ${safeMessage(error)}`);
  }
  try {
    [main] = await chrome.scripting.executeScript({
      target: {tabId},
      func: diagnosticProbeInjected,
      world: "MAIN",
    });
  } catch (error) {
    throw new Error(`MAIN world tidak dapat dibaca: ${safeMessage(error)}`);
  }
  const isolatedWorld = wrapExecution(isolated, tabId, "ISOLATED");
  const mainWorld = wrapExecution(main, tabId, "MAIN");
  const exactExtensionInspect = await runExactInspect(tabId);
  const isoResult = isolatedWorld.result ?? {};
  const mainResult = mainWorld.result ?? {};
  const verification = {
    sameTabId: isolatedWorld.tabId === mainWorld.tabId && isolatedWorld.tabId === tab.id,
    sameDocumentId: Boolean(isolatedWorld.documentId) &&
      isolatedWorld.documentId === mainWorld.documentId,
    sameFrameId: isolatedWorld.frameId === mainWorld.frameId,
    sameUrl: isoResult.url === mainResult.url,
    contextVerified: isoResult.executionContext === "isolated-extension" &&
      mainResult.executionContext === "main-page" &&
      isoResult.extensionContextPresent === true &&
      mainResult.extensionContextPresent === false,
    topFrameVerified: isolatedWorld.frameId === 0 && mainWorld.frameId === 0 &&
      isoResult.isTop === true && mainResult.isTop === true,
  };
  return {
    boundTabId: tabId,
    tabId,
    tab: describeTab(tab),
    isolated: isolatedWorld,
    main: mainWorld,
    verification,
    checkboxComparison: compareCheckboxWorlds(isolatedWorld, mainWorld),
    exactExtensionInspect,
  };
}

export async function installDiagnosticObservers(tabId) {
  const [isolated] = await chrome.scripting.executeScript({
    target: {tabId},
    func: installDiagnosticObserverInjected,
  });
  const [main] = await chrome.scripting.executeScript({
    target: {tabId},
    func: installDiagnosticObserverInjected,
    world: "MAIN",
  });
  return {
    isolated: wrapExecution(isolated, tabId, "ISOLATED"),
    main: wrapExecution(main, tabId, "MAIN"),
    comparison: {
      sameDocumentId: Boolean(isolated.documentId) &&
        isolated.documentId === main.documentId,
      sameFrameId: isolated.frameId === main.frameId,
    },
  };
}

export async function collectDiagnosticObservers(tabId, disconnect = true) {
  try {
    const [isolated] = await chrome.scripting.executeScript({
      target: {tabId},
      func: collectDiagnosticObserverInjected,
      args: [disconnect],
    });
    const [main] = await chrome.scripting.executeScript({
      target: {tabId},
      func: collectDiagnosticObserverInjected,
      args: [disconnect],
      world: "MAIN",
    });
    const isolatedWorld = wrapExecution(isolated, tabId, "ISOLATED");
    const mainWorld = wrapExecution(main, tabId, "MAIN");
    return {
      isolated: isolatedWorld,
      main: mainWorld,
      comparison: {
        sameDocumentId: Boolean(isolated.documentId) &&
          isolated.documentId === main.documentId,
        sameFrameId: isolated.frameId === main.frameId,
        isolatedCount: isolatedWorld.result?.count ?? 0,
        mainCount: mainWorld.result?.count ?? 0,
      },
    };
  } catch (error) {
    return {error: safeMessage(error)};
  }
}

async function findPanelTab() {
  const current = await chrome.tabs.getCurrent().catch(() => null);
  if (current?.id) return current;
  const panelUrl = chrome.runtime.getURL("index.html");
  const tabs = await chrome.tabs.query({}).catch(() => []);
  return tabs.find((tab) => tab.url?.startsWith(panelUrl)) ?? null;
}

export async function compareTabActivity(tabId) {
  const panelTab = await findPanelTab();
  if (!panelTab?.id) throw new Error("Tab panel tidak dapat diverifikasi.");
  const originalTab = await getBoundTab(tabId);
  const windowId = panelTab.windowId ?? originalTab.windowId;
  const focusWindow = (windowId) => chrome.windows.update(windowId, {focused: true}).catch(() => {});
  const waitForActive = async (expected, timeout = 1500) => {
    const deadline = performance.now() + timeout;
    do {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (Boolean(tab?.active) === expected) return true;
      await delay(50);
    } while (performance.now() < deadline);
    return false;
  };
  await focusWindow(originalTab.windowId ?? windowId);
  await chrome.tabs.update(tabId, {active: true});
  const activeReached = await waitForActive(true);
  await delay(120);
  const active = await probeTab(tabId);
  await focusWindow(panelTab.windowId ?? windowId);
  await chrome.tabs.update(panelTab.id, {active: true});
  const backgroundReached = await waitForActive(false);
  await delay(120);
  const background = await probeTab(tabId);
  if (originalTab.active) {
    await focusWindow(originalTab.windowId ?? windowId);
    await chrome.tabs.update(tabId, {active: true});
  } else {
    await focusWindow(panelTab.windowId ?? windowId);
    await chrome.tabs.update(panelTab.id, {active: true});
  }
  const restored = await waitForActive(Boolean(originalTab.active));
  return {
    boundTabId: tabId,
    panelTabId: panelTab.id,
    windowId,
    formWindowId: originalTab.windowId ?? null,
    panelWindowId: panelTab.windowId ?? null,
    activation: {
      originallyActive: Boolean(originalTab.active),
      activeReached,
      backgroundReached,
      restoredToOriginal: restored,
    },
    active,
    background,
    comparison: compareSnapshots(active, background),
  };
}

export class DiagnosticSession {
  constructor(tabId) {
    this.tabId = tabId;
    this.boundTabId = tabId;
    this.createdAt = new Date().toISOString();
    this.events = [];
    this.recording = false;
  }

  get hasData() {
    return this.events.length > 0;
  }

  recordEvent(event) {
    const clean = sanitizeDiagnostic(event);
    this.events.push(clean);
    return clean;
  }

  async start() {
    if (!Number.isFinite(this.tabId) || !this.tabId) {
      throw new Error("Panel tidak memiliki tabId.");
    }
    if (this.recording) throw new Error("Diagnostik sedang merekam.");
    const observer = await installDiagnosticObservers(this.tabId);
    let snapshot;
    try {
      snapshot = await probeTab(this.tabId);
    } catch (error) {
      await collectDiagnosticObservers(this.tabId, true);
      throw error;
    }
    this.recording = true;
    return this.recordEvent({
      type: "recording-start",
      at: new Date().toISOString(),
      observer,
      snapshot,
    });
  }

  async probe(label = "manual") {
    const snapshot = await probeTab(this.tabId);
    return this.recordEvent({
      type: "probe",
      at: new Date().toISOString(),
      label,
      snapshot,
    });
  }

  async compareActivity() {
    const result = await compareTabActivity(this.tabId);
    return this.recordEvent({
      type: "compare-tab-activity",
      at: new Date().toISOString(),
      result,
    });
  }

  async stop() {
    if (!this.recording) throw new Error("Diagnostik tidak sedang merekam.");
    const observerLogs = await collectDiagnosticObservers(this.tabId, true);
    let snapshot;
    try {
      snapshot = await probeTab(this.tabId);
    } catch (error) {
      snapshot = {error: safeMessage(error)};
    }
    this.recording = false;
    return this.recordEvent({
      type: "recording-stop",
      at: new Date().toISOString(),
      observerLogs,
      snapshot,
    });
  }

  async beforeTestAutofill() {
    if (!this.recording) return null;
    const snapshot = await probeTab(this.tabId);
    return this.recordEvent({
      type: "test-autofill-before",
      at: new Date().toISOString(),
      snapshot,
    });
  }

  async afterTestAutofill(outcome = {}) {
    if (!this.recording) return null;
    const observerProgress = await collectDiagnosticObservers(this.tabId, false);
    let snapshot;
    try {
      snapshot = await probeTab(this.tabId);
    } catch (error) {
      snapshot = {error: safeMessage(error)};
    }
    return this.recordEvent({
      type: "test-autofill-after",
      at: new Date().toISOString(),
      outcome,
      observerProgress,
      snapshot,
    });
  }

  report() {
    return sanitizeDiagnostic({
      schema: "gform-diagnostic-v1",
      temporary: true,
      createdAt: this.createdAt,
      exportedAt: new Date().toISOString(),
      boundTabId: this.tabId,
      privacy: {
        captures: [
          "tabId, windowId, frameId, documentId, and execution context",
          "checkbox/radio/email-box structure, ARIA state, and class/visibility mutations",
          "read-only probes while the form tab is active and in the background",
          "before/during/after Test Auto-fill snapshots and passive observer timelines",
        ],
        excludes: [
          "email addresses", "customer data", "cookies", "tokens",
          "credentials", "submission history",
        ],
      },
      events: this.events,
    });
  }

  exportJson() {
    return JSON.stringify(this.report(), null, 2);
  }
}
