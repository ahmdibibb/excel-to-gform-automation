import {FORM_ID} from "./config.local.mjs";
export {FORM_ID};
export const COLUMNS = ["B", "C", "D", "E", "F"];
export const LABELS = {
  B: "NOREK / NOMEN Induk Apartemen",
  C: "Nama Unit Apartemen yang Di-input",
  D: "ORDER 1 / CASE ID",
  E: "PERSON ID",
  F: "NOMEN / NOREK Unit Apartemen",
};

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

export async function normalizeImport(data) {
  const excelRow = (row) => Number.isInteger(row) && row >= 1 && row <= 1048576;
  if (data?.version !== 2 || typeof data.sheet !== "string" ||
      !data.sheet.trim() || data.sheet.length > 31 || !Array.isArray(data.range) ||
      data.range.length !== 2 || !data.range.every(excelRow) ||
      data.range[0] > data.range[1] || !Array.isArray(data.rows) || !data.rows.length) {
    throw new Error("Struktur JSON tidak cocok. Gunakan hasil --export-json dari main.py.");
  }
  let previous = data.range[0] - 1;
  const rows = [];
  for (const item of data.rows) {
    if (!excelRow(item?.row) || item.row <= previous || item.row > data.range[1]) {
      throw new Error("Nomor baris JSON harus unik, berurutan, dan berada dalam rentang.");
    }
    const values = {};
    for (const column of COLUMNS) {
      const value = item.values?.[column];
      if (typeof value !== "string" || !value || value !== value.trim() ||
          /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value) ||
          (column !== "C" && /^[+-]?\d+(?:[.,]\d+)?e[+-]?\d+$/i.test(value))) {
        throw new Error(`Nilai ${column}${item.row} harus berupa teks satu baris yang valid.`);
      }
      values[column] = value;
    }
    rows.push({row: item.row, values, key: await digest([FORM_ID, ...Object.values(values)])});
    previous = item.row;
  }
  return {sheet: data.sheet, range: data.range, rows};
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
