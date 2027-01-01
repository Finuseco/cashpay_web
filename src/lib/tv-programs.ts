import { db } from '@/lib/db';

let ready: Promise<void> | null = null;
/** Annonces de programmes CashPay TV (gérées depuis l'admin). */
export function ensureTvPrograms(): Promise<void> {
  if (!ready) ready = (async () => {
    await db.query(`CREATE TABLE IF NOT EXISTS tv_programs (
      id SERIAL PRIMARY KEY,
      provider_code VARCHAR(20) NOT NULL DEFAULT 'CPLUS',
      title VARCHAR(200) NOT NULL,
      subtitle VARCHAR(200),
      channel VARCHAR(120),
      category VARCHAR(60),
      description TEXT,
      image_url TEXT,
      banner_url TEXT,
      trailer_url TEXT,
      starts_at TIMESTAMPTZ,
      ends_at TIMESTAMPTZ,
      subscribe_url TEXT,
      is_featured BOOLEAN NOT NULL DEFAULT FALSE,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_by INT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await db.query('CREATE INDEX IF NOT EXISTS tv_programs_active_idx ON tv_programs(is_active, starts_at)');
  })().catch(e => { ready = null; throw e; });
  return ready;
}

const BASE = 'https://app.cashpay-all.com';
const abs = (v?: string | null) => (!v ? null : /^(https?:|data:)/i.test(v) ? v : BASE + (v.startsWith('/') ? v : '/' + v));

export const SUBSCRIBE_LINKS: Record<string, { name: string; url: string }> = {
  CPLUS: { name: 'Canal+', url: 'https://www.canalplus.com/' },
  BLUS: { name: 'Bleu Sat', url: 'https://bleusat.com/' },
};

export function mapProgram(r: any) {
  const provider = String(r.provider_code || 'CPLUS').toUpperCase();
  return {
    id: String(r.id), provider, providerName: SUBSCRIBE_LINKS[provider]?.name || provider, title: r.title, subtitle: r.subtitle, channel: r.channel,
    category: r.category, description: r.description, imageUrl: abs(r.image_url), bannerUrl: abs(r.banner_url) || abs(r.image_url), trailerUrl: r.trailer_url,
    startsAt: r.starts_at, endsAt: r.ends_at, subscribeUrl: r.subscribe_url || SUBSCRIBE_LINKS[provider]?.url || null, featured: !!r.is_featured, active: !!r.is_active,
  };
}

/** Programmes actifs : en cours ou à venir (ou sans horaire), les mis en avant d'abord. */
export async function listPublicPrograms(provider?: string | null) {
  await ensureTvPrograms();
  const { rows } = await db.query(
    `SELECT * FROM tv_programs WHERE is_active = TRUE AND ($1::text IS NULL OR provider_code = $1)
       AND (ends_at IS NULL OR ends_at >= NOW() - INTERVAL '1 day')
     ORDER BY is_featured DESC, starts_at ASC NULLS LAST, id DESC LIMIT 200`, [provider ? provider.toUpperCase() : null]);
  return rows.map(mapProgram);
}

export async function listAllPrograms() {
  await ensureTvPrograms();
  const { rows } = await db.query('SELECT * FROM tv_programs ORDER BY is_active DESC, created_at DESC LIMIT 300');
  return rows.map(mapProgram);
}

export async function saveProgram(adminId: number, b: any) {
  await ensureTvPrograms();
  const title = String(b.title || '').trim();
  if (title.length < 2) throw new Error('Le titre est requis.');
  const provider = String(b.provider || 'CPLUS').toUpperCase().slice(0, 20);
  const vals = [provider, title.slice(0, 200), String(b.subtitle || '').slice(0, 200) || null, String(b.channel || '').slice(0, 120) || null,
    String(b.category || '').slice(0, 60) || null, String(b.description || '').slice(0, 4000) || null, b.imageUrl || null, b.bannerUrl || null,
    b.trailerUrl || null, b.startsAt || null, b.endsAt || null, b.subscribeUrl || null, !!b.featured, b.active !== false];
  if (b.id) {
    await db.query(`UPDATE tv_programs SET provider_code=$1,title=$2,subtitle=$3,channel=$4,category=$5,description=$6,image_url=COALESCE($7,image_url),
      banner_url=COALESCE($8,banner_url),trailer_url=$9,starts_at=$10,ends_at=$11,subscribe_url=$12,is_featured=$13,is_active=$14 WHERE id=$15`, [...vals, Number(b.id)]);
    return { id: String(b.id) };
  }
  const { rows } = await db.query(`INSERT INTO tv_programs(provider_code,title,subtitle,channel,category,description,image_url,banner_url,trailer_url,starts_at,ends_at,subscribe_url,is_featured,is_active,created_by)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`, [...vals, adminId]);
  return { id: String(rows[0].id) };
}
