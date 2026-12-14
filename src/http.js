export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function positiveId(value) {
  const number = Number(value);
  if (
    typeof value !== "string" ||
    !/^\d+$/.test(value) ||
    !Number.isInteger(number) ||
    number < 1 ||
    number > 2147483647
  ) {
    throw new HttpError(400, "ID 无效");
  }
  return number;
}

export function cleanText(value, label, max, min = 1) {
  if (typeof value !== "string") throw new HttpError(400, `${label}无效`);
  const text = value.trim();
  const length = Array.from(text).length;
  if (length < min || length > max) {
    throw new HttpError(400, `${label}长度必须为 ${min}–${max} 字符`);
  }
  return text;
}

export function escapeLike(text) {
  return text.replace(/[\\%_]/g, "\\$&");
}

export async function requireRow(query, message = "记录不存在") {
  const {
    rows: [row],
  } = await query;
  if (!row) throw new HttpError(404, message);
  return row;
}
