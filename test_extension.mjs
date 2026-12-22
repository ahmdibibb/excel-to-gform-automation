import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {
  FORM_ID, exportCsv, normalizeImport, planRows, runBatch, targetView,
} from "./chrome-extension/batch.mjs";

const form = `https://docs.google.com/forms/d/e/${FORM_ID}`;
const schema = {
  collect_email: true,
  require_exact_question_count: true,
  fields: [
    {
      key: "order_id", label: "Order ID", question: "Order ID",
      control: "text", value_type: "identifier", required: true,
    },
    {
      key: "item_name", label: "Item name", question: "Item name",
      control: "text", value_type: "text", required: true,
    },
    {
      key: "status_error", label: "Status", question: "Is there an input error?",
      control: "radio", value_type: "text", required: true, fixed_value: "No",
    },
    {
      key: "notes", label: "Notes", question: "Error notes",
      control: "textarea", value_type: "text", required: false, fixed_value: "",
    },
    {
      key: "confirmation", label: "Confirmation", question: "Confirmation",
      control: "checkbox", value_type: "text", required: true, fixed_value: "Yes",
    },
  ],
};
const values = {
  order_id: "00001", item_name: "Item uji", status_error: "No",
  notes: "", confirmation: "Yes",
};
const data = {
  version: 3, sheet: "Uji", range: [2, 10], schema,
  rows: [
    {row: 2, values},
    {row: 4, values},
    {row: 7, values: {...values, order_id: "00002"}},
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
  assert.equal(imported.rows[0].values.order_id, "00001");
  assert.equal(imported.schema.collect_email, true);
  assert.equal(imported.rows[0].values.notes, "");
  const ledger = {[imported.rows[2].key]: {status: "confirmed"}};
  assert.deepEqual(planRows(imported, 2, 10, ledger).ready.map(({row}) => row), [2]);
  assert.equal(planRows(imported, 2, 10, ledger).skipped, 2);
  await assert.rejects(
    normalizeImport({...data, rows: [{row: 2, values: {...values, order_id: 1}}]}),
    /order_id2/,
  );
});

test("JSON import validates schema fields and identifier rules", async () => {
  const noEmail = {
    ...data,
    schema: {...schema, collect_email: false, require_exact_question_count: false},
    rows: [{row: 2, values}],
  };
  const imported = await normalizeImport(noEmail);
  assert.equal(imported.schema.collect_email, false);
  assert.equal(imported.schema.require_exact_question_count, false);
  await assert.rejects(
    normalizeImport({...data, version: 2}), /Struktur JSON tidak cocok/,
  );
  await assert.rejects(
    normalizeImport({...data, rows: [{row: 2, values: {...values, order_id: "1.2E+20"}}]}),
    /order_id2/,
  );
  await assert.rejects(
    normalizeImport({...data, rows: [{row: 2, values: {...values, item_name: ""}}]}),
    /item_name2/,
  );
  await assert.rejects(
    normalizeImport({...data, rows: [{row: 2, values: {...values, status_error: "Yes"}}]}),
    /fixed_value/,
  );
  await assert.rejects(
    normalizeImport({...data, schema: {...schema, fields: [{...schema.fields[0], control: "unknown"}]}}),
    /Skema JSON tidak valid/,
  );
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
