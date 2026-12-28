
import 'dotenv/config';

const config = {
  env: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  app: {
    port: process.env.PORT || 3000,
    googleCallbackUrl: process.env.GOOGLE_LOGIN_CALLBACK_URL || 'https://app.cashpay-all.com/api/auth/google/callback/login',
    googleDriveCallbackUrl: process.env.GOOGLE_DRIVE_CALLBACK_URL || 'https://app.cashpay-all.com/api/auth/google/callback/drive',
    zoomCallbackUrl: process.env.ZOOM_OAUTH_REDIRECT_URI || 'https://app.cashpay-all.com/api/auth/zoom/callback',
    nextPublicAppUrl: process.env.NEXT_PUBLIC_APP_URL || 'https://app.cashpay-all.com',
    adServerUrl: process.env.NEXT_PUBLIC_AD_SERVER_URL || 'https://ads.cashpay-all.com',
  },
  jwt: {
    secret: process.env.JWT_SECRET,
    devPortalSecret: process.env.DEV_PORTAL_JWT_SECRET,
    fxPortalSecret: process.env.FX_PORTAL_JWT_SECRET,
  },
  fyatu: {
    // Environnement : 'SANDBOX' (essais) ou 'LIVE' (réel). Passer à 'LIVE' avec la clé réelle au lancement.
    environment: (process.env.FYATU_ENVIRONMENT || 'SANDBOX').toUpperCase() === 'LIVE' ? 'LIVE' : 'SANDBOX',
    // Adresse de l'API Fyatu v3.20 (déduite de l'environnement ; plus de FYATU_API_URL).
    baseUrl: (process.env.FYATU_ENVIRONMENT || 'SANDBOX').toUpperCase() === 'LIVE'
      ? 'https://api.fyatu.com/api/v3.20'
      : 'https://sandbox-api.fyatu.com/api/v3.20',
    // Clé API (secret : reste dans le .env). Acceptée sous FYATU_API_KEY, ou FYATU_SECRET_KEY si déjà posée.
    apiKey: (process.env.FYATU_API_KEY || process.env.FYATU_SECRET_KEY || '').trim(),
    // ---- Réglages cartes (modifiables ici, plus besoin du fichier .env) ----
    // Devises de carte autorisées (Fyatu : USD et EUR uniquement).
    currencies: ['USD', 'EUR'] as string[],
    // Identifiant de produit (BIN) Fyatu par marque et par devise.
    // binId de chaque produit, à copier depuis la page du BIN dans le tableau de bord Fyatu (« BIN ID »).
    // L'API ne fournit pas de liste : un binId vide = carte indisponible pour cette marque/devise.
    // Sandbox : TESTMCV (Mastercard USD virtuelle). Ajoutez le binId Visa quand vous l'avez, ex. VISA: { USD: 'XXXX' }.
    bins: {
      VISA:       { USD: process.env.FYATU_BIN_VISA_USD       || '', EUR: process.env.FYATU_BIN_VISA_EUR       || '' },
      MASTERCARD: { USD: process.env.FYATU_BIN_MASTERCARD_USD || ((process.env.FYATU_ENVIRONMENT || 'SANDBOX').toUpperCase() === 'LIVE' ? '' : 'TESTMCV'), EUR: process.env.FYATU_BIN_MASTERCARD_EUR || '' },
    } as Record<string, Record<string, string>>,
    // Amorce technique imposée par le fournisseur : une carte ne peut pas être créée à 0.
    // Ce n'est NI un bonus NI un solde client : l'avance vient du float de l'entreprise,
    // n'est jamais affichée, et est reprise aussitôt par le miroir (la carte retombe à ce que
    // le portefeuille contient réellement, 0 si le portefeuille est vide).
    creationFloat: 5,
    // Miroir portefeuille <-> carte.
    mirror: {
      cap: Number(process.env.CARD_MIRROR_CAP || 500),        // plafond par carte (devise de la carte)
      reserve: Number(process.env.CARD_MIRROR_RESERVE || 0),  // part du portefeuille jamais envoyée sur la carte
      minStep: Number(process.env.CARD_MIRROR_MIN_STEP || 1), // écart minimal avant de bouger la carte
    },
  },
  apiKeys: {
    google: process.env.GOOGLE_CLIENT_ID,
    googleSecret: process.env.GOOGLE_CLIENT_SECRET,
    zoomVideoSdkKey: process.env.ZOOM_VIDEO_SDK_KEY,
    zoomVideoSdkSecret: process.env.ZOOM_VIDEO_SDK_SECRET,
    zoomClientId: process.env.ZOOM_CLIENT_ID,
    zoomClientSecret: process.env.ZOOM_CLIENT_SECRET,
    zoomAccountId: process.env.ZOOM_ACCOUNT_ID,
    maxicashMerchantId: process.env.MAXICASH_MERCHANT_ID,
    maxicashMerchantPassword: process.env.MAXICASH_MERCHANT_PASSWORD,
    airtelClientId: process.env.AIRTEL_API_CLIENT_ID,
    airtelClientSecret: process.env.AIRTEL_API_CLIENT_SECRET,
    airtelEncryptionPublicKey: process.env.AIRTEL_ENCRYPTION_PUBLIC_KEY,
    airtelSystemPin: process.env.AIRTEL_SYSTEM_PIN,
    mpesaApiKey: process.env.MPESA_API_KEY,
    mpesaEncryptionPublicKey: process.env.MPESA_ENCRYPTION_PUBLIC_KEY,
    mpesaBusinessShortcode: process.env.MPESA_BUSINESS_SHORTCODE,
    ubaPublicKey: process.env.UBA_PUBLIC_KEY,
    ubaSecretKey: process.env.UBA_SECRET_KEY,
    airlinesApiKey: process.env.AIRLINES_API_KEY,
    airlinesApiSecret: process.env.AIRLINES_API_SECRET,
    jengaMerchantCode: process.env.JENGA_MERCHANT_CODE,
    jengaConsumerSecret: process.env.JENGA_CONSUMER_SECRET,
    jengaPrivateKey: process.env.JENGA_PRIVATE_KEY,
  },
  db: {
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    name: process.env.DB_NAME,
  },
};

export default config;
