// Chrome serializes this function for injection, so all DOM helpers stay inside it.
export async function operateForm(formId, labels, mode, expectedEmail, values) {
  const testing = mode === "test-fill";
  const testReload = "Muat ulang tab Google Form setelah Test Auto-fill sebelum menjalankan Dry Run lagi.";
  const normalize = (text = "") => text.trim().replace(/\s+/gu, " ");
  const path = location.pathname.replace(/^\/forms\/u\/[0-9]+\//, "/forms/");
  const base = `/forms/d/e/${formId}`;
  const responsePath = `${base}/formResponse`;
  const validOrigin = location.origin === "https://docs.google.com";
  const visible = (element) => Boolean(element?.getClientRects().length) &&
    getComputedStyle(element).visibility === "visible";
  const enabled = (element) => visible(element) && !element.matches(":disabled") &&
    !element.closest('[aria-disabled="true"]') && !element.readOnly;
  const unique = (matches, label) => {
    if (matches.length !== 1) throw new Error(`Tidak menemukan satu kontrol untuk ${label}.`);
    return matches[0];
  };
  const select = (root, query) => Array.from(root.querySelectorAll(query)).filter(visible);
  const dialogs = () => select(document, '[role="dialog"], [role="alertdialog"], dialog[open]');
  const loginDialog = () => dialogs().some((dialog) =>
    /login untuk melanjutkan|masuk untuk melanjutkan|sign in to continue|you (?:must|need to) sign in/iu
      .test(normalize(dialog.innerText)));
  const blockingOverlay = () =>
    dialogs().length > 0 || select(document, 'iframe[src*="/challenge"], iframe[src*="/bframe"]').length > 0;
  const manualLogin = "Login secara manual di tab Google Form dengan akun yang sama, lalu jalankan Dry Run dan Resume.";
  const isReceipt = () => validOrigin && path === responsePath && !document.querySelector("form") &&
    select(document, "div, p").some((element) => element.childElementCount === 0 &&
      /^(?:Your response has been recorded|(?:Tanggapan|Jawaban|Respons) Anda telah (?:direkam|dicatat|tercatat))\.?$/iu
        .test(normalize(element.textContent)));
  const log = (stage, details) =>
    console.info(`[gform-submit] ${stage} ${JSON.stringify(details)}`);
  const audit = (stage, details) =>
    console.info(`[gform-autofill] ${stage} ${JSON.stringify(details)}`);

  function blockSubmissionForTest() {
    if (globalThis.gformAutofillTestGuard) return;
    const cancel = (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      audit("submit-blocked", {event: event.type});
    };
    window.addEventListener("submit", cancel, true);
    window.addEventListener("click", (event) => {
      const button = event.target instanceof Element
        ? event.target.closest('button, [role="button"], input[type="submit"], input[type="image"]')
        : null;
      if (button && (button.matches("input, button:not([type]), button[type=submit]") ||
          /^(Kirim|Submit)$/iu.test(normalize(button.getAttribute("aria-label") || button.innerText)))) {
        cancel(event);
      }
    }, true);
    globalThis.gformAutofillTestGuard = true;
  }

  function openNextResponse() {
    if (!isReceipt() || blockingOverlay()) {
      throw new Error("Dokumen konfirmasi respons sebelumnya tidak dapat diverifikasi.");
    }
    const links = select(document, "a[href]").filter((link) => {
      const label = normalize(link.getAttribute("aria-label") || link.innerText);
      if (!enabled(link) ||
          !/^(?:Submit another response|Kirim (?:respons|tanggapan|jawaban) lain(?:nya)?)$/iu.test(label)) {
        return false;
      }
      const destination = new URL(link.href);
      const target = link.target || document.querySelector("base[target]")?.target || "_self";
      return destination.origin === location.origin &&
        destination.pathname.replace(/^\/forms\/u\/[0-9]+\//, "/forms/") === `${base}/viewform` &&
        !destination.username && !destination.password && !destination.searchParams.has("edit2") &&
        target.toLowerCase() === "_self" && !link.hasAttribute("download");
    });
    if (links.length !== 1) {
      throw new Error("Tautan Submit another response tidak tersedia di tab ini. "
        + "Buka respons baru secara manual, lalu jalankan Dry Run dan Resume.");
    }
    links[0].click();
    return true;
  }

  const setAnswer = (input, value) => {
    input.focus();
    input.value = value;
    input.dispatchEvent(new Event("input", {bubbles: true}));
    input.dispatchEvent(new Event("change", {bubbles: true}));
    input.blur();
  };

  function checkTarget() {
    const currentPath = location.pathname.replace(/^\/forms\/u\/[0-9]+\//, "/forms/");
    if (!validOrigin || currentPath !== `${base}/viewform` || new URLSearchParams(location.search).has("edit2")) {
      throw new Error("Tab tidak berada di Google Form target.");
    }
    if (loginDialog()) throw new Error(manualLogin);
    if (blockingOverlay()) {
      throw new Error("Form menampilkan dialog atau verifikasi. Periksa tab Google Form.");
    }
  }

  function readForm() {
    return unique(select(document, 'form[method="POST" i]').filter((element) => {
      const action = new URL(element.action);
      const actionPath = action.pathname.replace(/^\/forms\/u\/[0-9]+\//, "/forms/");
      return action.origin === location.origin && actionPath === responsePath;
    }), "form target");
  }

  function readAccount(form) {
    const emailBox = unique(select(form, "[data-user-email-address]"), "akun Google");
    const address = normalize(emailBox.getAttribute("data-user-email-address") ?? "");
    const email = /^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(address) ? address : null;
    return {email, emailBox};
  }

  function readControls(form = readForm(), account = readAccount(form)) {
    const {email, emailBox} = account;
    const collectEmail = unique(select(emailBox, '[role="checkbox"]').filter((element) =>
      /^(Rekam|Record)\b/iu.test(element.getAttribute("aria-label") ?? "")), "rekam email");
    const submit = testing ? null : unique(select(form, '[role="button"], button').filter((element) =>
      /^(Kirim|Submit)$/iu.test(normalize(element.getAttribute("aria-label") || element.innerText))), "Kirim");
    const questions = select(form, '[role="listitem"]').map((item) => {
      const heading = select(item, '[role="heading"][aria-level="3"]')[0];
      const text = heading?.querySelector(".M7eMe")?.textContent ?? heading?.textContent;
      return {item, title: normalize(text).replace(/\s*\*$/u, "")};
    }).filter(({title}) => title);
    const getQuestion = (title, alternative) => unique(
      questions.filter((question) => [title, alternative].includes(question.title)), title,
    ).item;
    const fields = Object.entries(labels).map(([column, title]) => {
      const alternative = ["E", "F"].includes(column) ? `${title} (Isi dengan 0, jika belum ada)` : title;
      const question = getQuestion(title, alternative);
      const input = unique(select(question, 'input[type="text"]'), title);
      return {input, column};
    });
    const errorQuestion = getQuestion("Apakah penginputan error?");
    const no = unique(select(errorQuestion, '[role="radio"]').filter((element) =>
      normalize(element.getAttribute("aria-label") ?? element.innerText) === "Tidak"), "Tidak");
    const notes = [1, 2].map((number) => {
      const title = `Keterangan error ${number}`;
      return unique(select(getQuestion(title), "textarea"), title);
    });
    if (questions.length !== fields.length + notes.length + 1 ||
        notes.some((note) => note.required || note.getAttribute("aria-required") === "true")) {
      throw new Error("Struktur pertanyaan berubah. Periksa form sebelum melanjutkan.");
    }
    const inactive = [
      [collectEmail, "checkbox email"], [no, "pilihan Tidak"],
      ...(submit ? [[submit, "tombol Submit"]] : []),
      ...fields.map(({input, column}) => [input, `kolom ${column}`]),
      ...notes.map((note, index) => [note, `keterangan error ${index + 1}`]),
    ].filter(([control]) => !enabled(control)).map(([, name]) => name);
    const ready = document.readyState === "complete" && Boolean(email) && !inactive.length;
    return {email, ready, inactive, collectEmail, submit, fields, no, notes};
  }

  function probeReadiness() {
    const state = {
      url: location.href, dom: document.readyState, account: "unchecked", controls: "unchecked",
    };
    if (loginDialog()) {
      return {...state, account: "login-required", fatal: true, detail: manualLogin};
    }
    try {
      checkTarget();
    } catch (error) {
      return {...state, fatal: true, detail: error.message};
    }
    let form;
    let account;
    try {
      form = readForm();
      account = readAccount(form);
    } catch (error) {
      return {...state, detail: error.message};
    }
    state.account = !account.email ? "missing" : account.email === expectedEmail ? "matched" : "different";
    if (state.account !== "matched") {
      return {
        ...state,
        fatal: state.account === "different",
        detail: state.account === "different"
          ? "Akun Google di dokumen baru berbeda dari akun Dry Run."
          : "Alamat akun Google belum ditampilkan oleh form.",
      };
    }
    try {
      const controls = readControls(form, account);
      state.controls = controls.inactive.length ? "waiting" : "ready";
      if (controls.inactive.length) {
        return {...state, detail: `Kontrol belum aktif: ${controls.inactive.join(", ")}.`};
      }
      return {...state, ready: controls.ready, detail: "Dokumen form masih dimuat."};
    } catch (error) {
      return {...state, controls: "waiting", detail: error.message};
    }
  }

  function readAvailable() {
    checkTarget();
    let controls;
    try {
      controls = readControls();
    } catch {
      // A question can temporarily disappear while Google replaces its DOM.
      return null;
    }
    if (controls.email && controls.email !== expectedEmail) {
      throw new Error("Akun Google berubah atau kontrol form belum siap.");
    }
    return controls;
  }

  async function waitFor(read) {
    const deadline = performance.now() + 3000;
    do {
      const result = read();
      if (result) return result;
      await new Promise((resolve) => setTimeout(resolve, 50));
    } while (performance.now() < deadline);
    return null;
  }

  async function waitForReady() {
    const controls = await waitFor(() => {
      const current = readAvailable();
      return current?.ready && current.email === expectedEmail ? current : null;
    });
    if (!controls) throw new Error("Akun Google atau kontrol form belum siap.");
    return controls;
  }

  // Google can still replace controls right after load. Wait for observable DOM quiet,
  // not a fixed guess, so the first interaction is not lost to a re-render.
  async function waitForQuiet() {
    const form = readForm();
    const started = performance.now();
    let lastChange = started;
    const observer = new MutationObserver(() => { lastChange = performance.now(); });
    observer.observe(form, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ["aria-checked", "aria-disabled", "disabled", "role"],
    });
    try {
      while (performance.now() - lastChange < 250 && performance.now() - started < 1500) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    } finally {
      observer.disconnect();
    }
    const quietMs = Math.round(performance.now() - lastChange);
    if (testing) audit("form-settled", {quietMs});
    else log("form-settled", {quietMs});
  }

  function fieldState(field, controls) {
    const control = controls?.email === expectedEmail ? field.locate(controls) : null;
    if (!control) return {state: "unavailable"};
    if (!enabled(control)) return {control, state: "disabled"};
    if (field.value === null) {
      const checked = control.getAttribute("aria-checked");
      const state = checked === "true" ? "matched" : checked === "false" ? "unchecked" : "unknown";
      return {control, state};
    }
    if (control.value !== field.value || (field.value !== "" && !control.value.trim())) {
      return {control, state: "value-mismatch"};
    }
    const valid = control.validity.valid && control.getAttribute("aria-invalid") !== "true";
    return {control, state: valid ? "matched" : "invalid"};
  }

  function ariaOf(control) {
    const aria = control?.getAttribute("aria-checked");
    return aria === "true" ? true : aria === "false" ? false : null;
  }

  function pressSpace(control) {
    control.focus();
    for (const type of ["keydown", "keyup"]) {
      control.dispatchEvent(new KeyboardEvent(type, {
        key: " ", code: "Space", keyCode: 32, which: 32, bubbles: true, cancelable: true,
      }));
    }
  }

  // Record every click the browser delivers for one activation. A label click can
  // forward a second click to its control; that is one activation, not two toggles.
  function activate(target, control, interaction, field, attempt) {
    const events = [];
    if (interaction === "keyboard") {
      pressSpace(control);
      if (testing) audit("option-click", {field: field.name, attempt, target: "keyboard"});
      return events;
    }
    const record = (event) => {
      if (event.target !== target && event.target !== control) return;
      const entry = {
        target: event.target === control ? "control" : "label",
        detail: event.detail,
        forwarded: event.target !== target,
      };
      events.push(entry);
      if (testing) audit("option-click", {field: field.name, attempt, ...entry});
    };
    document.addEventListener("click", record, true);
    try {
      target.click();
    } finally {
      document.removeEventListener("click", record, true);
    }
    return events;
  }

  // Bounded polling with a full transition timeline: state, identity and replacement.
  async function waitForFieldState(field, control, started) {
    const transitions = [];
    let last = null;
    let reverted = false;
    let sawMatched = false;
    let current = fieldState(field, readAvailable());
    const deadline = performance.now() + 3000;
    let confirmUntil = 0;
    do {
      const sample = {
        state: current.state,
        elapsedMs: Math.round(performance.now() - started),
        ...(field.value === null && {
          ariaChecked: ariaOf(current.control),
          sameControl: current.control === control,
          originalConnected: Boolean(control?.isConnected),
          replaced: Boolean(control) && !control.isConnected,
        }),
      };
      const changed = !last || sample.state !== last.state ||
        sample.sameControl !== last.sameControl || sample.replaced !== last.replaced;
      if (changed) {
        transitions.push(sample);
        if (sample.state === "matched") sawMatched = true;
        if (sawMatched && sample.state === "unchecked") reverted = true;
        if (testing && field.value === null) audit("option-transition", {
          field: field.name, attempt: transitions.length, ...sample,
        });
      }
      last = sample;
      if (current.state === "invalid") break;
      if (current.state === "matched") {
        if (field.value !== null) break;
        // Options are confirmed over a short window so a toggle that is reverted
        // by a Google re-render is observed instead of reported as success.
        if (!confirmUntil) confirmUntil = performance.now() + 300;
        if (performance.now() >= confirmUntil) break;
      } else {
        confirmUntil = 0;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      current = fieldState(field, readAvailable());
    } while (performance.now() < deadline);
    return {
      state: current.state, transitions, reverted,
      elapsedMs: Math.round(performance.now() - started),
    };
  }

  async function applyField(field, attempt) {
    const started = performance.now();
    const read = () => fieldState(field, readAvailable());
    const actionable = ({state}) => !["unavailable", "disabled", "unknown"].includes(state);
    const initial = read();
    let {control, state: before} = actionable(initial) ? initial : await waitFor(() => {
      const current = read();
      return actionable(current) ? current : null;
    }) ?? read();
    let interaction = "none";
    let events = [];
    let interactions = 0;
    if (before === "value-mismatch") {
      setAnswer(control, field.value);
      interaction = "input";
      interactions = 1;
    } else if (before === "unchecked") {
      // Re-read immediately before interacting: never toggle a control that changed
      // or was replaced, and never toggle one that is already checked.
      const fresh = read();
      if (fresh.state !== "unchecked") {
        interaction = "none";
      } else {
        control = fresh.control ?? control;
        const label = attempt === 2 ? control.closest("label") : null;
        const associated = label && control.id && label.htmlFor === control.id && enabled(label);
        interaction = attempt === 1 ? "control" : attempt === 2 ? "label" : "keyboard";
        if (interaction === "label" && !associated) interaction = "control";
        const target = interaction === "label" ? label : control;
        interactions = 1;
        events = activate(target, control, interaction, field, attempt);
      }
    }
    const result = interaction === "none"
      ? {state: before, transitions: [], reverted: false, elapsedMs: 0}
      : await waitForFieldState(field, control, started);
    const details = {
      field: field.name, attempt, before, after: result.state, interaction,
      interactions, elapsedMs: result.elapsedMs, reverted: result.reverted,
      ...(field.value === null && {
        ariaCheckedBefore: before === "matched" ? true : before === "unchecked" ? false : null,
        ariaCheckedAfter: result.state === "matched" ? true : result.state === "unchecked" ? false : null,
        transitions: result.transitions,
        events,
      }),
    };
    if (testing) audit("field-result", details);
    else log("field-check", details);
  }

  let submitAttempted = false;
  try {
    if (globalThis.gformAutofillTestGuard && ["readiness", "inspect", "submit"].includes(mode)) {
      if (mode === "readiness") {
        return {url: location.href, fatal: true, account: "unchecked", controls: "test-locked", detail: testReload};
      }
      throw new Error(testReload);
    }
    if (mode === "receipt") return isReceipt();
    if (mode === "next-response") return openNextResponse();
    if (mode === "submission-state") {
      if (!validOrigin || ![`${base}/viewform`, responsePath].includes(path)) return {page: "other"};
      return {
        page: path === responsePath ? "response" : "form",
        receipt: isReceipt(),
        visibleAlerts: select(document, '[role="alert"]').filter((alert) => normalize(alert.innerText)).length,
        blockingOverlay: blockingOverlay(),
      };
    }
    if (mode === "readiness") return probeReadiness();
    if (mode === "inspect") {
      checkTarget();
      const {email, ready} = readControls();
      return {email, ready, url: location.href};
    }
    if (!testing && mode !== "submit") throw new Error("Operasi form tidak dikenali.");

    await waitForReady();
    await waitForQuiet();
    if (testing) blockSubmissionForTest();
    const fieldSpecs = [
      ...Object.keys(labels).map((name, index) => ({
        name, value: values[name], locate: ({fields}) => fields[index].input,
      })),
      ...[1, 2].map((number) => ({
        name: `keterangan error ${number}`, value: "", locate: ({notes}) => notes[number - 1],
      })),
      {name: "email Google", value: null, locate: ({collectEmail}) => collectEmail},
      {name: "pilihan Tidak", value: null, locate: ({no}) => no},
    ];
    for (const field of fieldSpecs) await applyField(field, 1);
    // Repair pass on live controls: label activation, then keyboard activation.
    // Each attempt is verified; a checked option is never toggled again.
    for (const field of fieldSpecs) {
      for (const attempt of [2, 3]) {
        const {state} = fieldState(field, readAvailable());
        if (state === "matched" || state === "invalid") break;
        await applyField(field, attempt);
      }
    }
    checkTarget();
    const final = readControls();
    const {email, submit} = final;
    const failures = [];
    const states = new Map();
    const fieldResults = fieldSpecs.map((field) => {
      const {control, state} = fieldState(field, final);
      states.set(field.name, state);
      if (state !== "matched") {
        failures.push(field.name);
        if (!testing) log("field-validation-failed", {field: field.name, state});
      }
      const aria = field.value === null ? control?.getAttribute("aria-checked") : null;
      return {field: field.name, state, ...(field.value === null && {
        role: control?.getAttribute("role") ?? null,
        ariaChecked: aria === "true" ? true : aria === "false" ? false : null,
      })};
    });
    if (testing) {
      audit("final", fieldResults);
      return {fieldResults};
    }
    const emailMatches = email === expectedEmail;
    const emailChecked = states.get("email Google") === "matched";
    const noChecked = states.get("pilihan Tidak") === "matched";
    const submitEnabled = enabled(submit);
    if (!submitEnabled) failures.push("tombol Submit");
    if (blockingOverlay()) failures.push("dialog atau verifikasi");
    const details = {button: submit.tagName, submitEnabled, emailMatches, emailChecked, noChecked, failures};
    if (failures.length) {
      log("blocked-before-click", details);
      throw new Error(`Validasi sebelum klik gagal: ${failures.join(", ")}.`);
    }
    log("before-click", details);
    let clickObserved = false;
    const observeClick = () => { clickObserved = true; };
    submit.addEventListener("click", observeClick, {capture: true, once: true});
    try {
      submitAttempted = true;
      submit.click();
    } finally {
      submit.removeEventListener("click", observeClick, true);
      log("after-click", {clickObserved});
    }
    return {clickObserved};
  } catch (error) {
    if (mode === "submit" && !submitAttempted) {
      return {error: error.message, blockedBeforeSubmit: true};
    }
    return {error: error.message};
  }
}
