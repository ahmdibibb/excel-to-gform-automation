import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {
  FORM_ID, exportCsv, normalizeImport, planRows, runBatch, targetView,
} from "./chrome-extension/batch.mjs";
import {safeDiagnosticUrl, sanitizeDiagnostic} from "./chrome-extension/diagnostic.mjs";

const form = `https://docs.google.com/forms/d/e/${FORM_ID}`;
const values = {B: "00001", C: "Unit uji", D: "0003", E: "001234567890123456789", F: "00000"};
const data = {
  version: 2, sheet: "Uji", range: [2, 10],
  rows: [
    {row: 2, values},
    {row: 4, values},
    {row: 7, values: {...values, B: "00002"}},
  ],
};

test("target allows an account selector but rejects other hosts, forms and edit links", () => {
  assert.equal(targetView(`${form}/viewform?authuser=1`), `${form}/viewform?hl=id&authuser=1`);
  assert.equal(targetView(`${form}/viewform?edit2=bad`), null);
  assert.equal(targetView(`${form}/formResponse`), null);
  assert.equal(targetView(`${form.replace("docs.google.com", "docs.google.com.invalid")}/viewform`), null);
});

test("JSON import preserves strings and detects duplicates inside and across runs", async () => {
  const imported = await normalizeImport(data);
  assert.equal(imported.rows[0].values.E, "001234567890123456789");
  const ledger = {[imported.rows[2].key]: {status: "confirmed"}};
  assert.deepEqual(planRows(imported, 2, 10, ledger).ready.map(({row}) => row), [2]);
  assert.equal(planRows(imported, 2, 10, ledger).skipped, 2);
  await assert.rejects(normalizeImport({...data, rows: [{row: 2, values: {...values, B: 1}}]}), /B2/);
});

test("persist pending before submit and stop after uncertain result", async () => {
  const events = [];
  await assert.rejects(runBatch([{row: 2}, {row: 3}], {
    stopped: () => false,
    prepare: async ({row}) => events.push(`prepare:${row}`),
    record: async ({row}, status) => events.push(`${status}:${row}`),
    submit: async ({row}) => {
      events.push(`submit:${row}`);
      throw new Error("no receipt");
    },
  }), /status kirim.*2/i);
  assert.deepEqual(events, ["prepare:2", "pending:2", "submit:2"]);
});

test("Stop pauses between confirmed rows", async () => {
  let stop = false;
  const events = [];
  const sent = await runBatch([{row: 2}, {row: 3}], {
    stopped: () => stop,
    prepare: async () => {},
    record: async ({row}, status) => events.push([row, status]),
    submit: async () => { stop = true; },
  });
  assert.equal(sent, 1);
  assert.deepEqual(events, [[2, "pending"], [2, "confirmed"]]);
});

test("CSV has stable statuses and neutralizes formula-like sheet names", () => {
  const csv = exportCsv({abc: {
    status: "pending", row: 2, sheet: "=1+1", updated: "2026-12-22T01:00:00Z",
  }});
  assert.match(csv, /"2","'=1\+1","pending"/);
  assert.match(csv, /abc/);
});

test("MV3 uses only a user-granted tab, scripting, and local storage", async () => {
  const manifest = JSON.parse(await readFile(new URL("./chrome-extension/manifest.json", import.meta.url)));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions.sort(), ["activeTab", "scripting", "storage"]);
  for (const key of ["host_permissions", "optional_host_permissions", "content_scripts"]) {
    assert.equal(manifest[key], undefined);
  }
});

test("Diagnostic JSON removes emails, URL queries, cookies, and tokens", () => {
  assert.equal(
    safeDiagnosticUrl("https://docs.google.com/forms/d/e/abc/viewform?authuser=1#frag"),
    "https://docs.google.com/forms/d/e/abc/viewform",
  );
  assert.equal(safeDiagnosticUrl("not a url"), null);
  const clean = sanitizeDiagnostic({
    checkbox: {id: "email", ariaChecked: "true"},
    note: "failed for user@example.com at https://example.test/path?token=secret#frag",
    list: ["other@example.org"],
    cookie: "session=secret",
    token: "secret",
    authorization: "Bearer secret",
    nested: {sessionId: "secret", count: 1},
  });
  assert.deepEqual(clean, {
    checkbox: {id: "email", ariaChecked: "true"},
    note: "failed for <email> at https://example.test/path",
    list: ["<email>"],
    nested: {count: 1},
  });
});
