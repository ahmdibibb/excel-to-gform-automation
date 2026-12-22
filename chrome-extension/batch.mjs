import {FORM_ID} from "./config.local.mjs";
export {FORM_ID};

const CONTROLS = new Set(["text", "textarea", "radio", "checkbox"]);
const VALUE_TYPES = new Set(["text", "identifier"]);
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;
const SCIENTIFIC = /^[+-]?\d+(?:[.,]\d+)?e[+-]?\d+$/i;

export function targetView(raw) {
  try {
    const url = new URL(raw);
    const path = url.pathname.replace(/^\/forms\/u\/[0-9]+\//, "/forms/");
    if (url.origin !== "https://docs.google.com" || url.username || url.password ||
        path !== `/forms/d/e/${FORM_ID}/viewform` || url.searchParams.has("edit2")) {
      return null;
    }
    const user = url.searchParams.get("authuser");
    url.search = "hl=id";
    if (/^\d+$/.test(user ?? "")) url.searchParams.set("authuser", user);
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

export async function digest(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function cleanText(value, where) {
  if (typeof value !== "string" || !value || value !== value.trim() || CONTROL_CHARS.test(value)) {
    throw new Error(`${where} harus berupa teks satu baris yang valid.`);
  }
  return value;
}

function textList(value, where) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${where} harus berupa array string.`);
  return value.map((item, index) => cleanText(item, `${where}[${index}]`));
}

function normalizeSchema(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Skema JSON harus berupa objek.");
  }
  const collectEmail = raw.collect_email === undefined ? true : raw.collect_email;
  const exactCount = raw.require_exact_question_count === undefined ? true : raw.require_exact_question_count;
  if (typeof collectEmail !== "boolean" || typeof exactCount !== "boolean") {
    throw new Error("collect_email dan require_exact_question_count harus boolean.");
  }
  if (!Array.isArray(raw.fields) || !raw.fields.length) {
    throw new Error("fields harus berupa array yang tidak kosong.");
  }
  const keys = new Set();
  const fields = raw.fields.map((item, index) => {
    const where = `fields[${index}]`;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`${where} harus berupa objek.`);
    }
    const key = cleanText(item.key, `${where}.key`);
    if (keys.has(key)) throw new Error(`${where}.key duplikat: ${key}.`);
    keys.add(key);
    const label = cleanText(item.label, `${where}.label`);
    const question = cleanText(item.question, `${where}.question`);
    const aliases = textList(item.question_aliases, `${where}.question_aliases`);
    if (!CONTROLS.has(item.control)) {
      throw new Error(`${where}.control harus salah satu dari: text, textarea, radio, checkbox.`);
    }
    const valueType = item.value_type === undefined ? "text" : item.value_type;
    if (!VALUE_TYPES.has(valueType)) {
      throw new Error(`${where}.value_type harus text atau identifier.`);
    }
    const required = item.required === undefined ? true : item.required;
    if (typeof required !== "boolean") throw new Error(`${where}.required harus boolean.`);
    const field = {
      key, label, question, control: item.control, value_type: valueType, required,
    };
    if (aliases.length) field.question_aliases = aliases;
    if (Object.hasOwn(item, "fixed_value")) {
      if (typeof item.fixed_value !== "string" || CONTROL_CHARS.test(item.fixed_value)) {
        throw new Error(`${where}.fixed_value harus berupa teks satu baris yang valid.`);
      }
      if (required && !item.fixed_value.trim()) {
        throw new Error(`${where}.fixed_value wajib diisi karena required true.`);
      }
      if (valueType === "identifier" && item.fixed_value.trim() && SCIENTIFIC.test(item.fixed_value.trim())) {
        throw new Error(`${where}.fixed_value tidak boleh memakai notasi ilmiah.`);
      }
      field.fixed_value = item.fixed_value;
    }
    return field;
  });
  const schema = {collect_email: collectEmail, require_exact_question_count: exactCount, fields};
  if (raw.name !== undefined) {
    if (typeof raw.name !== "string" || CONTROL_CHARS.test(raw.name)) {
      throw new Error("name harus berupa teks satu baris yang valid.");
    }
    if (raw.name.trim()) schema.name = raw.name.trim();
  }
  return schema;
}

export async function normalizeImport(data) {
  const excelRow = (row) => Number.isInteger(row) && row >= 1 && row <= 1048576;
  if (data?.version !== 3 || typeof data.sheet !== "string" ||
      !data.sheet.trim() || data.sheet.length > 31 || !Array.isArray(data.range) ||
      data.range.length !== 2 || !data.range.every(excelRow) ||
      data.range[0] > data.range[1] || !Array.isArray(data.rows) || !data.rows.length) {
    throw new Error("Struktur JSON tidak cocok. Gunakan hasil --export-json dari main.py.");
  }
  let schema;
  try {
    schema = normalizeSchema(data.schema);
  } catch (error) {
    throw new Error(`Skema JSON tidak valid: ${error.message}`);
  }
  let previous = data.range[0] - 1;
  const rows = [];
  for (const item of data.rows) {
    if (!excelRow(item?.row) || item.row <= previous || item.row > data.range[1]) {
      throw new Error("Nomor baris JSON harus unik, berurutan, dan berada dalam rentang.");
    }
    if (!item.values || typeof item.values !== "object" || Array.isArray(item.values)) {
      throw new Error(`Nilai baris ${item.row} tidak valid.`);
    }
    const values = {};
    for (const field of schema.fields) {
      const value = item.values[field.key];
      if (Object.hasOwn(field, "fixed_value")) {
        if (value !== field.fixed_value) {
          throw new Error(`Nilai ${field.key}${item.row} harus sama dengan fixed_value.`);
        }
      } else if (typeof value !== "string" || value !== value.trim() ||
          CONTROL_CHARS.test(value) ||
          (field.value_type === "identifier" && SCIENTIFIC.test(value)) ||
          (field.required && !value)) {
        throw new Error(`Nilai ${field.key}${item.row} harus berupa teks satu baris yang valid.`);
      }
      values[field.key] = value;
    }
    rows.push({
      row: item.row,
      values,
      key: await digest([FORM_ID, ...schema.fields.map((field) => values[field.key])]),
    });
    previous = item.row;
  }
  return {sheet: data.sheet, range: data.range, schema, rows};
}

export function planRows(data, start, end, ledger) {
  if (!Number.isInteger(start) || !Number.isInteger(end) ||
      start < data.range[0] || end > data.range[1] || start > end) {
    throw new Error(`Rentang harus berada dalam baris ${data.range.join("–")}.`);
  }
  const seen = new Set();
  const ready = [];
  let skipped = 0;
  let pending = 0;
  for (const row of data.rows) {
    if (row.row < start || row.row > end) continue;
    const status = ledger[row.key]?.status;
    if (status === "pending") pending++;
    if (seen.has(row.key) || status === "confirmed" || status === "confirmed_manual" ||
        status === "pending") {
      skipped++;
    } else {
      seen.add(row.key);
      ready.push(row);
    }
  }
  return {ready, skipped, pending};
}

export class BeforeSubmitError extends Error {}

export async function runBatch(rows, {stopped, prepare, record, submit}) {
  let sent = 0;
  for (const row of rows) {
    if (stopped()) break;
    try {
      await prepare(row);
    } catch (error) {
      await record(row, "failed_before_submit");
      throw new Error(`Baris ${row.row} gagal sebelum Submit. ${error.message}`, {cause: error});
    }
    if (stopped()) break;
    await record(row, "pending");
    if (stopped()) {
      await record(row, "not_sent");
      break;
    }
    try {
      await submit(row);
      await record(row, "confirmed");
      sent++;
    } catch (error) {
      if (error instanceof BeforeSubmitError) {
        await record(row, "failed_before_submit");
        throw new Error(`Baris ${row.row} gagal sebelum Submit. ${error.message}`, {cause: error});
      }
      throw new Error(
        `Status kirim baris ${row.row} tidak dapat dipastikan. Periksa respons sebelum melanjutkan.`,
        {cause: error},
      );
    }
  }
  return sent;
}

export function exportCsv(ledger) {
  const encode = (value) => {
    let cell = String(value);
    if (/^\s*[=+\-@\t\r\n]/u.test(cell) || /^[\t\r\n]/u.test(cell)) cell = `'${cell}`;
    return `"${cell.replaceAll('"', '""')}"`;
  };
  const rows = Object.entries(ledger).map(([key, item]) => [
    item.updated, item.row, item.sheet, item.status, key,
  ]);
  return ["updated,row,sheet,status,key", ...rows.map((row) => row.map(encode).join(","))]
    .join("\r\n") + "\r\n";
}
