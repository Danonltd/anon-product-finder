// The catalogue, its pictures and the search index are stored encrypted (AES-256-GCM, key from the
// staff password by PBKDF2-SHA-256). Without the password this site holds nothing readable.
const enc = new TextEncoder();
export async function makeKey(password) {
  const lock = await (await fetch(new URL('lock.json', import.meta.url), { cache: 'no-cache' })).json();
  const raw = await crypto.subtle.importKey('raw', enc.encode(password.trim().toLowerCase().replace(/[^a-z0-9]/g, '')), 'PBKDF2', false, ['deriveKey']);
  const salt = Uint8Array.from(atob(lock.salt), c => c.charCodeAt(0));
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: lock.iterations }, raw, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
}
export async function read(name, onBytes) {
  const r = await fetch(new URL(name, import.meta.url), { cache: 'no-cache' });
  if (!r.ok) throw new Error(name + ' ' + r.status);
  const reader = r.body.getReader(), parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); n += value.length; onBytes?.(value.length);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
export async function open(name, key, onBytes) {
  const b = await read(name, onBytes);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12), additionalData: enc.encode(name) }, key, b.subarray(12)));
}
export const json = bytes => JSON.parse(new TextDecoder().decode(bytes));
