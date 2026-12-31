import crypto from 'crypto';
import { db } from '@/lib/db';

/**
 * Clés et réglages des partenaires, gérés depuis l'espace administrateur.
 * Une valeur enregistrée ici remplace la variable d'environnement du même nom, sans toucher au serveur ;
 * si rien n'est enregistré, la variable du fichier .env continue de servir. Les valeurs sont chiffrées (AES-256-GCM).
 * Hors périmètre volontairement : accès base de données, clés de chiffrement, secrets de session et variables NEXT_PUBLIC_*.
 */
export type SettingDef = { key: string; group: string; label: string; secret: boolean; hint?: string };

const S = (group: string, key: string, label: string, secret = true, hint?: string): SettingDef => ({ group, key, label, secret, hint });

export const SETTINGS_CATALOG: SettingDef[] = [
  // Cartes
  S('Cartes (Fyatu)', 'FYATU_ENVIRONMENT', 'Environnement (SANDBOX ou LIVE)', false, 'SANDBOX pour les essais, LIVE pour le réel'),
  S('Cartes (Fyatu)', 'FYATU_API_KEY', 'Clé API'),
  S('Cartes (Fyatu)', 'FYATU_WEBHOOK_SECRET', 'Secret du webhook (whsec_…)'),
  S('Cartes (Fyatu)', 'FYATU_BIN_VISA_USD', 'BIN ID Visa USD', false),
  S('Cartes (Fyatu)', 'FYATU_BIN_VISA_EUR', 'BIN ID Visa EUR', false),
  S('Cartes (Fyatu)', 'FYATU_BIN_MASTERCARD_USD', 'BIN ID Mastercard USD', false, 'Sandbox : TESTMCV'),
  S('Cartes (Fyatu)', 'FYATU_BIN_MASTERCARD_EUR', 'BIN ID Mastercard EUR', false),
  S('Cartes (Fyatu)', 'CARD_MIRROR_CAP', 'Plafond par carte (miroir)', false),
  S('Cartes (Fyatu)', 'CARD_MIRROR_RESERVE', 'Réserve portefeuille (miroir)', false),
  S('Cartes (Fyatu)', 'CARD_MIRROR_MIN_STEP', 'Écart minimal (miroir)', false),
  S('Cartes (Fyatu)', 'CARD_TERMINAL_PROVIDER', 'Fournisseur terminal carte', false),
  S('Cartes (Fyatu)', 'CARD_TERMINAL_FEE_PERCENT', 'Frais terminal carte (%)', false),
  // Wave (paiements sortants)
  S('Wave', 'WAVE_API_KEY', 'Clé API Wave (wave_sn_prod_…)'),
  S('Wave', 'WAVE_SIGNING_SECRET', 'Secret de signature (wave_sn_AKS_…, si activé sur la clé)'),
  S('Wave', 'WAVE_COUNTRIES', 'Pays et devises Wave (ex. SN:XOF,CI:XOF)', false, 'Un pays par couple CODE:DEVISE, séparés par des virgules'),
  // Visa / Mastercard
  S('Visa', 'VISA_API_URL', 'Adresse API Visa', false), S('Visa', 'VISA_API_KEY', 'Clé API Visa'),
  S('Visa', 'VISA_VPA_API_USERID', 'VPA identifiant', false), S('Visa', 'VISA_VPA_API_PASSWORD', 'VPA mot de passe'),
  S('Visa', 'VISA_FX_API_USERID', 'FX identifiant', false), S('Visa', 'VISA_FX_API_PASSWORD', 'FX mot de passe'),
  S('Visa', 'VISA_DIRECT_API_KEY', 'Visa Direct clé'),
  S('Visa', 'VISA_BIN_API_USERID', 'BIN identifiant', false), S('Visa', 'VISA_BIN_API_PASSWORD', 'BIN mot de passe'),
  S('Visa', 'VISA_ATM_API_USERID', 'ATM identifiant', false), S('Visa', 'VISA_ATM_API_PASSWORD', 'ATM mot de passe'),
  S('Visa', 'VISA_AR_API_KEY', 'Account Range clé'), S('Visa', 'VISA_AR_SHARED_SECRET', 'Account Range secret partagé'),
  S('Mastercard', 'MASTERCARD_API_KEY', 'Clé API'), S('Mastercard', 'MASTERCARD_PARTNER_ID', 'Identifiant partenaire', false),
  S('Mastercard', 'MASTERCARD_SEND_API_KEY', 'Clé Mastercard Send'), S('Mastercard', 'MARQETA_WEBHOOK_SECRET', 'Secret webhook Marqeta'),
  // Paiements en ligne
  S('PayPal et Stripe', 'PAYPAL_CLIENT_ID', 'PayPal identifiant client', false), S('PayPal et Stripe', 'PAYPAL_SECRET', 'PayPal secret'),
  S('PayPal et Stripe', 'STRIPE_SECRET_KEY', 'Stripe clé secrète'),
  S('MaxiCash', 'MAXICASH_MERCHANT_ID', 'Identifiant marchand', false), S('MaxiCash', 'MAXICASH_MERCHANT_PASSWORD', 'Mot de passe marchand'),
  S('MaxiCash', 'MAXICASH_API_URL', 'Adresse API', false), S('MaxiCash', 'MAXICASH_GATEWAY_URL', 'Adresse passerelle', false),
  S('MaxiCash', 'MAXICASH_SUCCESS_URL', 'Adresse succès', false), S('MaxiCash', 'MAXICASH_FAILURE_URL', 'Adresse échec', false),
  S('MaxiCash', 'MAXICASH_CANCEL_URL', 'Adresse annulation', false), S('MaxiCash', 'MAXICASH_NOTIFY_URL', 'Adresse notification', false),
  // Mobile money
  S('Airtel Money', 'AIRTEL_API_CLIENT_ID', 'Client ID', false), S('Airtel Money', 'AIRTEL_API_CLIENT_SECRET', 'Client secret'),
  S('Airtel Money', 'AIRTEL_ENCRYPTION_PUBLIC_KEY', 'Clé publique de chiffrement'), S('Airtel Money', 'AIRTEL_SYSTEM_PIN', 'PIN système'),
  S('M-Pesa', 'MPESA_API_KEY', 'Clé API'), S('M-Pesa', 'MPESA_ENCRYPTION_PUBLIC_KEY', 'Clé publique de chiffrement'),
  S('M-Pesa', 'MPESA_BUSINESS_SHORTCODE', 'Shortcode', false), S('M-Pesa', 'MPESA_CONSUMER_KEY', 'Consumer key'),
  S('M-Pesa', 'MPESA_CONSUMER_SECRET', 'Consumer secret'), S('M-Pesa', 'MPESA_PASSKEY', 'Passkey'),
  S('M-Pesa', 'MPESA_INITIATOR_NAME', 'Initiateur', false), S('M-Pesa', 'MPESA_INITIATOR_PASSWORD', 'Mot de passe initiateur'),
  S('M-Pesa', 'MPESA_API_URL_SANDBOX', 'Adresse sandbox', false), S('M-Pesa', 'MPESA_API_URL_PRODUCTION', 'Adresse production', false),
  S('MTN MoMo', 'MTN_API_URL', 'Adresse API', false), S('MTN MoMo', 'MTN_SUBSCRIPTION_KEY', 'Subscription key'),
  S('MTN MoMo', 'MTN_COLLECTION_API_USER_ID', 'Collection utilisateur', false), S('MTN MoMo', 'MTN_COLLECTION_API_KEY', 'Collection clé'),
  S('MTN MoMo', 'MTN_DISBURSEMENT_API_USER_ID', 'Disbursement utilisateur', false), S('MTN MoMo', 'MTN_DISBURSEMENT_API_KEY', 'Disbursement clé'),
  S('Orange Money', 'ORANGE_MONEY_API_URL', 'Adresse API', false), S('Orange Money', 'ORANGE_MONEY_CLIENT_ID', 'Client ID', false),
  S('Orange Money', 'ORANGE_MONEY_CLIENT_SECRET', 'Client secret'), S('Orange Money', 'ORANGE_MONEY_MERCHANT_KEY', 'Clé marchand'),
  S('CashPay Mobile Money', 'CASHPAY_MOBILE_MONEY_URL', 'Adresse', false), S('CashPay Mobile Money', 'CASHPAY_MOBILE_MONEY_AGENT_URL', 'Adresse agent', false),
  S('CashPay Mobile Money', 'CASHPAY_MOBILE_MONEY_TOKEN', 'Jeton'), S('CashPay Mobile Money', 'CASHPAY_MOBILE_MONEY_INTERNAL_TOKEN', 'Jeton interne'),
  // Banques
  S('Equity', 'EQUITY_API_URL', 'Adresse API', false), S('Equity', 'EQUITY_CLIENT_ID', 'Client ID', false), S('Equity', 'EQUITY_CLIENT_SECRET', 'Client secret'),
  S('Equity', 'EQUITY_PRIVATE_KEY', 'Clé privée'), S('Equity', 'EQUITY_FLOAT_ACCOUNT', 'Compte float', false),
  S('Ecobank', 'ECOBANK_API_URL', 'Adresse API', false), S('Ecobank', 'ECOBANK_CLIENT_ID', 'Client ID', false), S('Ecobank', 'ECOBANK_CLIENT_SECRET', 'Client secret'),
  S('Ecobank', 'ECOBANK_FLOAT_ACCOUNT', 'Compte float', false),
  S('UBA', 'UBA_API_URL', 'Adresse API', false), S('UBA', 'UBA_PUBLIC_KEY', 'Clé publique'), S('UBA', 'UBA_SECRET_KEY', 'Clé secrète'),
  S('Jenga', 'JENGA_API_URL', 'Adresse API', false), S('Jenga', 'JENGA_MERCHANT_CODE', 'Code marchand', false),
  S('Jenga', 'JENGA_CONSUMER_SECRET', 'Consumer secret'), S('Jenga', 'JENGA_PRIVATE_KEY', 'Clé privée'),
  S('Banque partenaire', 'PARTNER_BANK_API_KEY', 'Clé API'),
  // Crypto
  S('USDT / Tron', 'TRON_FULL_HOST', 'Nœud Tron', false), S('USDT / Tron', 'TRON_API_KEY', 'Clé API Tron'),
  S('USDT / Tron', 'TRON_PRIVATE_KEY', 'Clé privée'), S('USDT / Tron', 'TRON_HD_MNEMONIC', 'Phrase mnémonique'),
  S('USDT / Tron', 'USDT_TRC20_CONTRACT', 'Contrat USDT', false), S('USDT / Tron', 'USDT_SWEEP_ENABLED', 'Balayage activé (true/false)', false),
  S('USDT / Tron', 'USDT_MIN_EXTERNAL_WITHDRAWAL', 'Retrait externe minimal', false),
  S('Bitcoin', 'BITCOIN_RPC_HOST', 'Hôte RPC', false), S('Bitcoin', 'BITCOIN_RPC_PORT', 'Port RPC', false), S('Bitcoin', 'BITCOIN_RPC_USER', 'Utilisateur RPC', false),
  S('Bitcoin', 'BITCOIN_RPC_PASSWORD', 'Mot de passe RPC'), S('Bitcoin', 'BITCOIN_RPC_WALLET', 'Portefeuille', false),
  S('Bitcoin', 'BITCOIN_RPC_WALLET_PASSPHRASE', 'Phrase secrète du portefeuille'),
  // Messagerie
  S('E-mail (SMTP)', 'SMTP_HOST', 'Serveur', false), S('E-mail (SMTP)', 'SMTP_PORT', 'Port', false), S('E-mail (SMTP)', 'SMTP_USER', 'Utilisateur', false),
  S('E-mail (SMTP)', 'SMTP_PASSWORD', 'Mot de passe'), S('E-mail (SMTP)', 'MAIL_FROM', 'Adresse d’envoi', false), S('E-mail (SMTP)', 'MAIL_REPLY_TO', 'Adresse de réponse', false),
  S('WhatsApp', 'WHATSAPP_PHONE_NUMBER_ID', 'Identifiant du numéro', false), S('WhatsApp', 'WHATSAPP_ACCESS_TOKEN', 'Jeton d’accès'),
  S('WhatsApp', 'WHATSAPP_API_TOKEN', 'Jeton API'), S('WhatsApp', 'WHATSAPP_VERIFY_TOKEN', 'Jeton de vérification'),
  S('WhatsApp', 'WHATSAPP_AUTH_TEMPLATE_NAME', 'Modèle OTP (nom)', false), S('WhatsApp', 'WHATSAPP_AUTH_TEMPLATE_LANGUAGE', 'Modèle OTP (langue)', false),
  S('SMS (Dream Digital)', 'DREAM_DIGITAL_API_URL', 'Adresse API', false), S('SMS (Dream Digital)', 'DREAM_DIGITAL_API_ID', 'Identifiant', false),
  S('SMS (Dream Digital)', 'DREAM_DIGITAL_API_PASSWORD', 'Mot de passe'), S('SMS (Dream Digital)', 'DREAM_DIGITAL_SENDER_ID', 'Nom d’expéditeur', false),
  S('Sendbird', 'SENDBIRD_APP_ID', 'Application ID', false), S('Sendbird', 'SENDBIRD_API_TOKEN', 'Jeton API'),
  S('Notifications push', 'VAPID_PUBLIC_KEY', 'Clé publique VAPID', false), S('Notifications push', 'VAPID_PRIVATE_KEY', 'Clé privée VAPID'),
  S('Notifications push', 'VAPID_SUBJECT', 'Sujet VAPID', false),
  // Appels et réunions
  S('Appels (LiveKit, Zoom, TURN)', 'LIVEKIT_URL', 'LiveKit adresse', false), S('Appels (LiveKit, Zoom, TURN)', 'LIVEKIT_API_URL', 'LiveKit adresse API', false),
  S('Appels (LiveKit, Zoom, TURN)', 'LIVEKIT_API_KEY', 'LiveKit clé'), S('Appels (LiveKit, Zoom, TURN)', 'LIVEKIT_API_SECRET', 'LiveKit secret'),
  S('Appels (LiveKit, Zoom, TURN)', 'ZOOM_CLIENT_ID', 'Zoom client ID', false), S('Appels (LiveKit, Zoom, TURN)', 'ZOOM_CLIENT_SECRET', 'Zoom client secret'),
  S('Appels (LiveKit, Zoom, TURN)', 'ZOOM_ACCOUNT_ID', 'Zoom account ID', false), S('Appels (LiveKit, Zoom, TURN)', 'ZOOM_VIDEO_SDK_KEY', 'Zoom Video SDK clé'),
  S('Appels (LiveKit, Zoom, TURN)', 'ZOOM_VIDEO_SDK_SECRET', 'Zoom Video SDK secret'),
  S('Appels (LiveKit, Zoom, TURN)', 'TURN_URL', 'TURN adresse', false), S('Appels (LiveKit, Zoom, TURN)', 'TURN_USERNAME', 'TURN utilisateur', false),
  S('Appels (LiveKit, Zoom, TURN)', 'TURN_CREDENTIAL', 'TURN mot de passe'),
  // IA et connexions
  S('Intelligence artificielle', 'GEMINI_API_KEY', 'Gemini clé API'), S('Intelligence artificielle', 'FLUX_API_KEY', 'Flux clé API'),
  S('Intelligence artificielle', 'ONCHAT_EDITOR_MODEL', 'Modèle de l’éditeur OnChat', false),
  S('Connexion Google', 'GOOGLE_CLIENT_ID', 'Client ID', false), S('Connexion Google', 'GOOGLE_CLIENT_SECRET', 'Client secret'),
  S('Connexion Google', 'GOOGLE_WEB_CLIENT_ID', 'Client ID Web (connexion Google de l’application mobile)', false),
  S('Connexion Google', 'GOOGLE_MOBILE_CLIENT_IDS', 'Client IDs mobiles (facultatif, séparés par des virgules)', false),
  // Services partenaires
  S('Services partenaires', 'REGIDESO_API_URL', 'Regideso adresse', false), S('Services partenaires', 'REGIDESO_API_TOKEN', 'Regideso jeton'),
  S('Services partenaires', 'REGIDESO_MPESA_SHORTCODE', 'Regideso shortcode M-Pesa', false),
  S('Services partenaires', 'WONYA_API_TOKEN', 'Wonya jeton'), S('Services partenaires', 'WONYA_WEBHOOK_SECRET', 'Wonya secret webhook'),
  S('Services partenaires', 'SAHL_API_KEY', 'Sahl clé API'),
  S('Services partenaires', 'AIRLINES_API_KEY', 'Compagnies aériennes clé'), S('Services partenaires', 'AIRLINES_API_SECRET', 'Compagnies aériennes secret'),
  S('Services partenaires', 'ENOM_USERNAME', 'Enom utilisateur', false), S('Services partenaires', 'ENOM_TOKEN', 'Enom jeton'),
  S('Services partenaires', 'CASHPAY_CLIENT_API_KEY', 'Clé client CashPay API'),
  // Prêts et frais
  S('Prêts et commissions', 'LOAN_DEFAULT_INTEREST_RATE', 'Taux d’intérêt par défaut', false), S('Prêts et commissions', 'LOAN_DURATION_OPTIONS', 'Durées proposées', false),
  S('Prêts et commissions', 'LOAN_PENALTY_INTERVAL_DAYS', 'Intervalle des pénalités (jours)', false),
  S('Prêts et commissions', 'LOAN_AUTO_REPAYMENT_GRACE_DAYS', 'Délai de grâce (jours)', false),
  S('Prêts et commissions', 'AGENT_WITHDRAW_COMMISSION_RATE', 'Commission de retrait agent', false),
];

const BY_KEY = new Map(SETTINGS_CATALOG.map(d => [d.key, d]));
export const isKnownSetting = (k: string) => BY_KEY.has(k);

function cipherKey(): Buffer {
  const base = process.env.SETTINGS_ENCRYPTION_KEY || process.env.DB_ENCRYPTION_KEY || process.env.JWT_SECRET || '';
  if (!base) throw new Error('Aucune clé de chiffrement disponible.');
  return crypto.createHash('sha256').update(base).digest();
}
function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', cipherKey(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join('.');
}
function decrypt(blob: string): string {
  const [iv, tag, enc] = blob.split('.').map(p => Buffer.from(p, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', cipherKey(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

let ready = false;
async function ensureTable() {
  if (ready) return;
  await db.query(`CREATE TABLE IF NOT EXISTS platform_settings (
    key TEXT PRIMARY KEY, value_enc TEXT NOT NULL, updated_by INTEGER, updated_at TIMESTAMPTZ DEFAULT NOW())`);
  ready = true;
}

// Valeurs d'origine (fichier .env) mémorisées pour pouvoir y revenir quand une clé est retirée de l'espace admin.
const originalEnv = new Map<string, string | undefined>();
const applied = new Set<string>();

/** Lit la base et applique les valeurs dans process.env. Appelé au démarrage, toutes les 30 s et après chaque enregistrement. */
export async function applyPlatformSettings(): Promise<void> {
  try {
    await ensureTable();
    const { rows } = await db.query('SELECT key, value_enc FROM platform_settings');
    const seen = new Set<string>();
    for (const r of rows) {
      if (!BY_KEY.has(r.key)) continue;
      let v: string;
      try { v = decrypt(r.value_enc); } catch { continue; }
      if (!originalEnv.has(r.key)) originalEnv.set(r.key, process.env[r.key]);
      process.env[r.key] = v; applied.add(r.key); seen.add(r.key);
    }
    for (const k of Array.from(applied)) {
      if (!seen.has(k)) {
        const o = originalEnv.get(k);
        if (o === undefined) delete process.env[k]; else process.env[k] = o;
        applied.delete(k);
      }
    }
  } catch (e) { console.error('[platform-settings]', (e as any)?.message); }
}

let timer: NodeJS.Timeout | null = null;
export function startPlatformSettingsRefresh() {
  if (timer) return;
  void applyPlatformSettings();
  timer = setInterval(() => { void applyPlatformSettings(); }, 30000);
  (timer as any).unref?.();
}

export type SettingView = { key: string; group: string; label: string; secret: boolean; hint?: string; source: 'admin' | 'env' | 'none'; preview: string; updatedAt?: string | null };

/** Liste pour l'écran admin : jamais de valeur secrète en clair, seulement les 4 derniers caractères. */
export async function listSettings(): Promise<SettingView[]> {
  await ensureTable();
  const { rows } = await db.query('SELECT key, value_enc, updated_at FROM platform_settings');
  const stored = new Map<string, { v: string; at: string }>();
  for (const r of rows) { try { stored.set(r.key, { v: decrypt(r.value_enc), at: r.updated_at }); } catch { /* illisible : ignoré */ } }
  return SETTINGS_CATALOG.map(d => {
    const s = stored.get(d.key);
    const orig = originalEnv.has(d.key) ? originalEnv.get(d.key) : process.env[d.key];
    const val = s ? s.v : (orig || '');
    const preview = !val ? '' : d.secret ? (val.length > 4 ? '••••••' + val.slice(-4) : '••••') : val;
    return { ...d, source: s ? 'admin' : (orig ? 'env' : 'none'), preview, updatedAt: s?.at ? new Date(s.at).toISOString() : null };
  });
}

export async function setSetting(key: string, value: string, actorId: number) {
  if (!BY_KEY.has(key)) throw new Error('Réglage inconnu.');
  const v = String(value).trim();
  if (!v || v.length > 8000) throw new Error('Valeur invalide.');
  await ensureTable();
  await db.query(`INSERT INTO platform_settings(key, value_enc, updated_by, updated_at) VALUES ($1,$2,$3,NOW())
    ON CONFLICT (key) DO UPDATE SET value_enc=EXCLUDED.value_enc, updated_by=EXCLUDED.updated_by, updated_at=NOW()`, [key, encrypt(v), actorId]);
  await applyPlatformSettings();
}

export async function clearSetting(key: string) {
  if (!BY_KEY.has(key)) throw new Error('Réglage inconnu.');
  await ensureTable();
  await db.query('DELETE FROM platform_settings WHERE key=$1', [key]);
  await applyPlatformSettings();
}

/** Valeurs en clair réservées au processus de l'application administrateur (messagerie uniquement). */
export async function exportMessagingSettings(): Promise<Record<string, string>> {
  await applyPlatformSettings();
  const groups = ['E-mail (SMTP)', 'WhatsApp', 'SMS (Dream Digital)'];
  const out: Record<string, string> = {};
  for (const d of SETTINGS_CATALOG) if (groups.includes(d.group) && process.env[d.key]) out[d.key] = String(process.env[d.key]);
  return out;
}
