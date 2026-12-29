
import 'dotenv/config';

// Toutes les valeurs ci-dessous sont lues À CHAQUE UTILISATION (getters) : une clé enregistrée dans l'espace
// administrateur (voir lib/platform-settings.ts) prend effet tout de suite, sans redémarrage.
const config = {
  get env() { return process.env.NODE_ENV || 'development'; },
  get isProduction() { return process.env.NODE_ENV === 'production'; },
  app: {
    get port() { return process.env.PORT || 3000; },
    get googleCallbackUrl() { return process.env.GOOGLE_LOGIN_CALLBACK_URL || 'https://app.cashpay-all.com/api/auth/google/callback/login'; },
    get googleDriveCallbackUrl() { return process.env.GOOGLE_DRIVE_CALLBACK_URL || 'https://app.cashpay-all.com/api/auth/google/callback/drive'; },
    get zoomCallbackUrl() { return process.env.ZOOM_OAUTH_REDIRECT_URI || 'https://app.cashpay-all.com/api/auth/zoom/callback'; },
    get nextPublicAppUrl() { return process.env.NEXT_PUBLIC_APP_URL || 'https://app.cashpay-all.com'; },
    get adServerUrl() { return process.env.NEXT_PUBLIC_AD_SERVER_URL || 'https://ads.cashpay-all.com'; },
  },
  jwt: {
    get secret() { return process.env.JWT_SECRET; },
    get devPortalSecret() { return process.env.DEV_PORTAL_JWT_SECRET; },
    get fxPortalSecret() { return process.env.FX_PORTAL_JWT_SECRET; },
  },
  fyatu: {
    // Environnement : 'SANDBOX' (essais) ou 'LIVE' (réel). Passer à 'LIVE' avec la clé réelle au lancement.
    get environment() { return (process.env.FYATU_ENVIRONMENT || 'SANDBOX').toUpperCase() === 'LIVE' ? 'LIVE' : 'SANDBOX'; },
    // Adresse de l'API Fyatu v3.20 (déduite de l'environnement ; plus de FYATU_API_URL).
    get baseUrl() {
      return (process.env.FYATU_ENVIRONMENT || 'SANDBOX').toUpperCase() === 'LIVE'
        ? 'https://api.fyatu.com/api/v3.20'
        : 'https://sandbox-api.fyatu.com/api/v3.20';
    },
    // Clé API (secret : reste dans le .env). Acceptée sous FYATU_API_KEY, ou FYATU_SECRET_KEY si déjà posée.
    get apiKey() { return (process.env.FYATU_API_KEY || process.env.FYATU_SECRET_KEY || '').trim(); },
    // ---- Réglages cartes (modifiables ici, plus besoin du fichier .env) ----
    // Devises de carte autorisées (Fyatu : USD et EUR uniquement).
    currencies: ['USD', 'EUR'] as string[],
    // Identifiant de produit (BIN) Fyatu par marque et par devise.
    // binId de chaque produit, à copier depuis la page du BIN dans le tableau de bord Fyatu (« BIN ID »).
    // L'API ne fournit pas de liste : un binId vide = carte indisponible pour cette marque/devise.
    // Sandbox : TESTMCV (Mastercard USD virtuelle). Ajoutez le binId Visa quand vous l'avez, ex. VISA: { USD: 'XXXX' }.
    bins: {
      get VISA() { return       { USD: process.env.FYATU_BIN_VISA_USD       || '', EUR: process.env.FYATU_BIN_VISA_EUR       || '' }; },
      get MASTERCARD() { return { USD: process.env.FYATU_BIN_MASTERCARD_USD || ((process.env.FYATU_ENVIRONMENT || 'SANDBOX').toUpperCase() === 'LIVE' ? '' : 'TESTMCV'), EUR: process.env.FYATU_BIN_MASTERCARD_EUR || '' }; },
    } as Record<string, Record<string, string>>,
    // Amorce technique imposée par le fournisseur : une carte ne peut pas être créée à 0.
    // Ce n'est NI un bonus NI un solde client : l'avance vient du float de l'entreprise,
    // n'est jamais affichée, et est reprise aussitôt par le miroir (la carte retombe à ce que
    // le portefeuille contient réellement, 0 si le portefeuille est vide).
    creationFloat: 5,
    // Miroir portefeuille <-> carte.
    mirror: {
      get cap() { return Number(process.env.CARD_MIRROR_CAP || 500); },        // plafond par carte (devise de la carte)
      get reserve() { return Number(process.env.CARD_MIRROR_RESERVE || 0); },  // part du portefeuille jamais envoyée sur la carte
      get minStep() { return Number(process.env.CARD_MIRROR_MIN_STEP || 1); }, // écart minimal avant de bouger la carte
    },
  },
  apiKeys: {
    get google() { return process.env.GOOGLE_CLIENT_ID; },
    get googleSecret() { return process.env.GOOGLE_CLIENT_SECRET; },
    get zoomVideoSdkKey() { return process.env.ZOOM_VIDEO_SDK_KEY; },
    get zoomVideoSdkSecret() { return process.env.ZOOM_VIDEO_SDK_SECRET; },
    get zoomClientId() { return process.env.ZOOM_CLIENT_ID; },
    get zoomClientSecret() { return process.env.ZOOM_CLIENT_SECRET; },
    get zoomAccountId() { return process.env.ZOOM_ACCOUNT_ID; },
    get maxicashMerchantId() { return process.env.MAXICASH_MERCHANT_ID; },
    get maxicashMerchantPassword() { return process.env.MAXICASH_MERCHANT_PASSWORD; },
    get airtelClientId() { return process.env.AIRTEL_API_CLIENT_ID; },
    get airtelClientSecret() { return process.env.AIRTEL_API_CLIENT_SECRET; },
    get airtelEncryptionPublicKey() { return process.env.AIRTEL_ENCRYPTION_PUBLIC_KEY; },
    get airtelSystemPin() { return process.env.AIRTEL_SYSTEM_PIN; },
    get mpesaApiKey() { return process.env.MPESA_API_KEY; },
    get mpesaEncryptionPublicKey() { return process.env.MPESA_ENCRYPTION_PUBLIC_KEY; },
    get mpesaBusinessShortcode() { return process.env.MPESA_BUSINESS_SHORTCODE; },
    get ubaPublicKey() { return process.env.UBA_PUBLIC_KEY; },
    get ubaSecretKey() { return process.env.UBA_SECRET_KEY; },
    get airlinesApiKey() { return process.env.AIRLINES_API_KEY; },
    get airlinesApiSecret() { return process.env.AIRLINES_API_SECRET; },
    get jengaMerchantCode() { return process.env.JENGA_MERCHANT_CODE; },
    get jengaConsumerSecret() { return process.env.JENGA_CONSUMER_SECRET; },
    get jengaPrivateKey() { return process.env.JENGA_PRIVATE_KEY; },
  },
  db: {
    get host() { return process.env.DB_HOST; },
    get port() { return process.env.DB_PORT; },
    get user() { return process.env.DB_USER; },
    get password() { return process.env.DB_PASSWORD; },
    get name() { return process.env.DB_NAME; },
  },
};

export default config;
