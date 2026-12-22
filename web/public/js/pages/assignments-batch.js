const LIMIT = 48 * 1024;
const ITEMS = 200;
const size = (item) => new TextEncoder().encode(JSON.stringify(item)).length + 1;

export function batches(items, limit = LIMIT, most = ITEMS) {
  const out = [];
  let cur = [];
  let bytes = 0;
  for (const item of items) {
    const n = size(item);
    if (cur.length && (bytes + n > limit || cur.length >= most)) {
      out.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(item);
    bytes += n;
  }
  if (cur.length) out.push(cur);
  return out;
}
