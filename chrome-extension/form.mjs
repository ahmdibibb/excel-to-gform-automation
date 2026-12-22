// Chrome serializes this function for injection, so all DOM helpers stay inside it.
export async function operateForm(formId, schema, mode, expectedEmail, values) {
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
  const collectEmailRequired = schema.collect_email !== false;
  const exactQuestionCount = schema.require_exact_question_count !== false;
  const schemaFields = schema.fields;
  const accountMatches = (controls) => expectedEmail === null || controls?.email === expectedEmail;
  const fieldTarget = (field, rowValues) =>
    field.fixed_value !== undefined ? field.fixed_value : (rowValues ? rowValues[field.key] : undefined);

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
    const boxes = select(form, "[data-user-email-address]");
    if (collectEmailRequired) {
      const emailBox = unique(boxes, "akun Google");
      const address = normalize(emailBox.getAttribute("data-user-email-address") ?? "");
      const email = /^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(address) ? address : null;
      return {email, emailBox};
    }
    const emailBox = boxes.length ? unique(boxes, "akun Google") : null;
    const address = normalize(emailBox?.getAttribute("data-user-email-address") ?? "");
    const email = /^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(address) ? address : null;
    return {email, emailBox};
  }

  function readControls(form = readForm(), account = readAccount(form), rowValues = values) {
    const {email, emailBox} = account;
    const collectEmail = collectEmailRequired
      ? unique(select(emailBox, '[role="checkbox"]').filter((element) =>
          /^(Rekam|Record)\b/iu.test(element.getAttribute("aria-label") ?? "")), "rekam email")
      : null;
    const submit = testing ? null : unique(select(form, '[role="button"], button').filter((element) =>
      /^(Kirim|Submit)$/iu.test(normalize(element.getAttribute("aria-label") || element.innerText))), "Kirim");
    const questions = select(form, '[role="listitem"]').map((item) => {
      const heading = select(item, '[role="heading"][aria-level="3"]')[0];
      const text = heading?.querySelector(".M7eMe")?.textContent ?? heading?.textContent;
      return {item, title: normalize(text).replace(/\s*\*$/u, "")};
    }).filter(({title}) => title);
    const getQuestion = (field) => {
      const titles = [field.question, ...(field.question_aliases ?? [])].map(normalize);
      return unique(questions.filter((question) => titles.includes(question.title)), field.label).item;
    };
    const fieldControls = new Map();
    const fieldPairs = [];
    for (const field of schemaFields) {
      const question = getQuestion(field);
      let control = null;
      if (field.control === "text") {
        control = unique(select(question, 'input[type="text"]'), field.label);
      } else if (field.control === "textarea") {
        control = unique(select(question, "textarea"), field.label);
        const target = fieldTarget(field, rowValues);
        const empty = target === undefined || target === "";
        if (!field.required && empty &&
            (control.required || control.getAttribute("aria-required") === "true")) {
          throw new Error(`Textarea ${field.label} untuk field opsional tidak boleh required.`);
        }
      } else {
        const options = select(question, `[role="${field.control}"]`);
        const target = fieldTarget(field, rowValues);
        if (target !== undefined && target !== "") {
          control = unique(options.filter((element) =>
            normalize(element.getAttribute("aria-label") ?? element.innerText) === normalize(target)), field.label);
        } else if (rowValues === null) {
          if (!options.length) throw new Error(`Tidak menemukan pilihan untuk ${field.label}.`);
          control = options.find(enabled) ?? options[0];
        } else {
          if (field.required) throw new Error(`Nilai ${field.label} wajib diisi.`);
          if (!options.length) throw new Error(`Tidak menemukan pilihan untuk ${field.label}.`);
          control = options.find(enabled) ?? null;
        }
      }
      fieldControls.set(field.key, {control});
      if (control) fieldPairs.push([control, field.label]);
    }
    if (exactQuestionCount && questions.length !== schemaFields.length) {
      throw new Error("Struktur pertanyaan berubah. Periksa form sebelum melanjutkan.");
    }
    const inactive = [
      ...(collectEmail ? [[collectEmail, "checkbox email"]] : []),
      ...fieldPairs,
      ...(submit ? [[submit, "tombol Submit"]] : []),
    ].filter(([control]) => !enabled(control)).map(([, name]) => name);
    const ready = document.readyState === "complete" &&
      (!collectEmailRequired || Boolean(email)) && !inactive.length;
    return {email, ready, inactive, collectEmail, submit, fieldControls};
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
    state.account = !account.email
      ? (collectEmailRequired ? "missing" : "not-required")
      : (expectedEmail === null || account.email === expectedEmail ? "matched" : "different");
    if (state.account === "missing") {
      return {...state, detail: "Alamat akun Google belum ditampilkan oleh form."};
    }
    if (state.account === "different") {
      return {
        ...state,
        fatal: true,
        detail: "Akun Google di dokumen baru berbeda dari akun Dry Run.",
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
    if (expectedEmail !== null && controls.email && controls.email !== expectedEmail) {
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
      return current?.ready && (expectedEmail === null || current.email === expectedEmail) ? current : null;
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
    if (field.optionalBlank) {
      const control = controls ? field.locate(controls) : null;
      return control ? {control, state: "matched"} : {state: "matched"};
    }
    const control = accountMatches(controls) ? field.locate(controls) : null;
    if (!control) return {state: "unavailable"};
    if (!enabled(control)) return {control, state: "disabled"};
    if (field.option) {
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
        ...(field.option && {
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
        if (testing && field.option) audit("option-transition", {
          field: field.name, attempt: transitions.length, ...sample,
        });
      }
      last = sample;
      if (current.state === "invalid") break;
      if (current.state === "matched") {
        if (!field.option) break;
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
      ...(field.option && {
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
    const fieldSpecs = schemaFields.map((field) => {
      const option = field.control === "radio" || field.control === "checkbox";
      const target = fieldTarget(field, values);
      return {
        name: field.label,
        option,
        optionalBlank: option && !field.required && !target,
        value: option ? null : (target ?? ""),
        locate: ({fieldControls}) => fieldControls.get(field.key)?.control ?? null,
      };
    });
    if (collectEmailRequired) {
      fieldSpecs.push({
        name: "email Google", option: true, optionalBlank: false, value: null,
        locate: ({collectEmail}) => collectEmail,
      });
    }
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
      const aria = field.option ? control?.getAttribute("aria-checked") : null;
      return {field: field.name, state, ...(field.option && {
        role: control?.getAttribute("role") ?? null,
        ariaChecked: aria === "true" ? true : aria === "false" ? false : null,
      })};
    });
    if (testing) {
      audit("final", fieldResults);
      return {fieldResults};
    }
    const emailMatches = expectedEmail === null || email === expectedEmail;
    const emailChecked = !collectEmailRequired || states.get("email Google") === "matched";
    const optionFields = fieldSpecs.filter((field) => field.option && field.name !== "email Google");
    const optionsChecked = optionFields.every((field) => states.get(field.name) === "matched");
    const submitEnabled = enabled(submit);
    if (!submitEnabled) failures.push("tombol Submit");
    if (blockingOverlay()) failures.push("dialog atau verifikasi");
    const details = {
      button: submit.tagName, submitEnabled, emailMatches, emailChecked, optionsChecked, failures,
    };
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
