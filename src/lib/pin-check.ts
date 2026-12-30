import * as bcrypt from 'bcryptjs';

/** Compare un PIN saisi avec pin_hash : bcrypt ($2a/$2b/$2y) ou ancien PIN en clair. */
export async function pinMatches(hash: unknown, pin: unknown): Promise<boolean> {
  const h = String(hash ?? '');
  const p = String(pin ?? '');
  if (!h || !p) return false;
  if (/^\$2[abxy]\$/.test(h)) {
    try { return await bcrypt.compare(p, h.replace(/^\$2y\$/, '$2b$')); } catch { return false; }
  }
  return h === p;
}
