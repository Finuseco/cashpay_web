/**
 * Vérification d'un jeton d'identité Google (applications mobiles Android / iOS).
 * Le jeton est contrôlé auprès de Google (tokeninfo) : signature, expiration et émetteur.
 * Il doit avoir été émis pour l'un de NOS identifiants clients (GOOGLE_MOBILE_CLIENT_IDS,
 * séparés par des virgules : identifiant iOS, Android et Web).
 */
export type GoogleIdentity = { sub: string; email: string | null; emailVerified: boolean; name: string | null };

export async function verifyGoogleIdToken(idToken: string): Promise<GoogleIdentity> {
  const allowed = [process.env.GOOGLE_WEB_CLIENT_ID, process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_MOBILE_CLIENT_IDS].join(",")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  if (!allowed.length) throw new Error("Connexion Google non configurée sur le serveur.");
  if (typeof idToken !== "string" || idToken.length < 100 || idToken.length > 4096)
    throw new Error("Jeton Google invalide.");
  const response = await fetch(
    "https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(idToken),
    { cache: "no-store", signal: AbortSignal.timeout(8000) },
  );
  if (!response.ok) throw new Error("Jeton Google refusé.");
  const data = await response.json();
  if (!allowed.includes(String(data.aud))) throw new Error("Jeton Google non destiné à CashPay.");
  if (!["accounts.google.com", "https://accounts.google.com"].includes(String(data.iss)))
    throw new Error("Émetteur Google invalide.");
  if (!data.sub || Number(data.exp) * 1000 < Date.now()) throw new Error("Jeton Google expiré.");
  return {
    sub: String(data.sub),
    email: data.email ? String(data.email) : null,
    emailVerified: String(data.email_verified) === "true",
    name: data.name ? String(data.name) : null,
  };
}
