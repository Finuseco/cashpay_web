'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';

const APK_URL = 'https://cashpay-all.com/public/downloads/WalletBest.apk';
const PACKAGE_ID = 'com.aistudio.cashpay.auth';
const LS_KEY = 'cashpay_apk_downloaded';
const LS_INSTALLED = 'cashpay_app_installed';

type Latest = { code: number; name: string } | null;

// Pages où l'invitation n'a pas de sens (outils internes, API, simulateur).
const HIDDEN_PREFIXES = ['/api', '/ussd', '/ussd-simulator', '/reader'];

function readLS(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}
function writeLS(key: string, value: string) {
  try { window.localStorage.setItem(key, value); } catch { /* ignore */ }
}

/**
 * Invitation permanente à installer l'application Android.
 * - Elle se ré-affiche à CHAQUE chargement de page (la fermeture n'est jamais mémorisée).
 * - « Installée » est détecté via getInstalledRelatedApps quand le navigateur le permet ;
 *   sinon on se fie à la mémoire locale (téléchargement / ouverture déjà faits sur cet appareil).
 * - « Mise à jour » : la version publiée (bannière de mise à jour de l'admin) est comparée à la
 *   dernière version téléchargée depuis cet appareil.
 * - « Ouvrir » utilise un intent Android par nom de paquet : si l'app est absente, Chrome
 *   bascule vers le téléchargement de l'APK.
 */
export function InstallAppPopup() {
  const pathname = usePathname() || '/';
  const [open, setOpen] = useState(true);
  const [isAndroid, setIsAndroid] = useState(false);
  const [isIos, setIsIos] = useState(false);
  const [standalone, setStandalone] = useState(false);
  const [installed, setInstalled] = useState(false);
  const [latest, setLatest] = useState<Latest>(null);
  const [downloadedCode, setDownloadedCode] = useState(0);

  useEffect(() => {
    const ua = navigator.userAgent || '';
    setIsAndroid(/Android/i.test(ua));
    setIsIos(/iPhone|iPad|iPod/i.test(ua));
    // Déjà dans l'app (WebView) ou en mode application installée : inutile d'insister.
    const inWebView = /\bwv\b/.test(ua) || /CashPay/i.test(ua);
    setStandalone(inWebView || window.matchMedia?.('(display-mode: standalone)').matches === true);
    setInstalled(readLS(LS_INSTALLED) === '1');
    setDownloadedCode(Number(readLS(LS_KEY)) || 0);

    const nav: any = navigator;
    if (typeof nav.getInstalledRelatedApps === 'function') {
      nav.getInstalledRelatedApps()
        .then((apps: any[]) => {
          if (apps?.some((a) => a.id === PACKAGE_ID)) {
            writeLS(LS_INSTALLED, '1');
            setInstalled(true);
          }
        })
        .catch(() => {});
    }
    fetch('/api/v1/banners?platform=android&version_code=0', { cache: 'no-store' })
      .then((r) => r.json())
      .then((d) => {
        const ups = (d?.banners || []).filter((b: any) => b.placement === 'update' && b.version_code);
        if (ups.length) {
          const top = ups.reduce((a: any, b: any) => (b.version_code > a.version_code ? b : a));
          setLatest({ code: Number(top.version_code), name: String(top.version_name || '') });
        }
      })
      .catch(() => {});
  }, []);

  // Nouvelle page = nouvelle invitation.
  useEffect(() => { setOpen(true); }, [pathname]);

  if (!open || standalone || HIDDEN_PREFIXES.some((p) => pathname.startsWith(p))) return null;

  const needsUpdate = installed && !!latest && downloadedCode < latest.code;
  const mode: 'install' | 'open' | 'update' = needsUpdate ? 'update' : installed ? 'open' : 'install';

  const download = () => {
    writeLS(LS_INSTALLED, '1');
    if (latest) writeLS(LS_KEY, String(latest.code));
    setInstalled(true);
    if (latest) setDownloadedCode(latest.code);
    window.location.href = APK_URL;
  };
  const openApp = () => {
    const fallback = encodeURIComponent(APK_URL);
    window.location.href =
      `intent://#Intent;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;package=${PACKAGE_ID};S.browser_fallback_url=${fallback};end`;
  };

  const title = mode === 'open' ? "Ouvrez l'application CashPay" : mode === 'update' ? 'Nouvelle version disponible' : "Installez l'application CashPay";
  const text =
    mode === 'open'
      ? "L'application est déjà installée sur cet appareil : ouvrez-la pour une expérience plus rapide et plus sûre."
      : mode === 'update'
        ? `Une nouvelle version${latest?.name ? ' ' + latest.name : ''} est disponible. Mettez à jour pour profiter des dernières nouveautés.`
        : "Transférez, payez et épargnez plus vite et en toute sécurité avec l'application Android CashPay.";

  return (
    <div
      role="dialog"
      aria-label={title}
      style={{
        position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 2147483000,
        display: 'flex', justifyContent: 'center', padding: 12, pointerEvents: 'none',
      }}
    >
      <div
        style={{
          pointerEvents: 'auto', width: '100%', maxWidth: 460, background: '#000e38', color: '#fff',
          borderRadius: 16, padding: '16px 16px 14px', boxShadow: '0 10px 40px rgba(0,0,0,.45)',
          border: '1px solid rgba(255,102,0,.6)', position: 'relative',
        }}
      >
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Fermer"
          style={{
            position: 'absolute', top: 6, right: 10, background: 'transparent', color: '#fff',
            border: 0, fontSize: 24, lineHeight: 1, cursor: 'pointer', opacity: 0.8,
          }}
        >
          ×
        </button>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          <img src="/logos/favicon.png" alt="" width={48} height={48} style={{ borderRadius: 12, background: '#fff' }} />
          <div style={{ paddingRight: 18 }}>
            <div style={{ fontWeight: 700, fontSize: 16 }}>{title}</div>
            <div style={{ fontSize: 13, opacity: 0.85, marginTop: 2 }}>{text}</div>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
          {mode === 'open' ? (
            <>
              <button type="button" onClick={isAndroid ? openApp : download} style={btn(true)}>Ouvrir l&apos;application</button>
              <a href={APK_URL} onClick={download} style={{ ...btn(false), textDecoration: 'none', textAlign: 'center' }}>Réinstaller</a>
            </>
          ) : (
            <a href={APK_URL} onClick={(e) => { e.preventDefault(); download(); }} style={{ ...btn(true), textDecoration: 'none', textAlign: 'center' }}>
              {mode === 'update' ? "Mettre à jour l'application" : "Télécharger l'application"}
            </a>
          )}
        </div>
        {!isAndroid && (
          <div style={{ fontSize: 11, opacity: 0.7, marginTop: 8 }}>
            {isIos ? "Version iPhone bientôt disponible. " : ''}Le fichier d&apos;installation est prévu pour Android : <a href={APK_URL} style={{ color: '#ff9a4d' }}>lien direct</a>.
          </div>
        )}
        {isAndroid && mode === 'install' && (
          <div style={{ fontSize: 11, opacity: 0.7, marginTop: 8 }}>
            Si Android le demande, autorisez l&apos;installation depuis ce navigateur. Déjà installée ?{' '}
            <a href="#" onClick={(e) => { e.preventDefault(); writeLS(LS_INSTALLED, '1'); setInstalled(true); }} style={{ color: '#ff9a4d' }}>Je l&apos;ai déjà</a>
          </div>
        )}
      </div>
    </div>
  );
}

function btn(primary: boolean): React.CSSProperties {
  return {
    flex: 1, minWidth: 140, padding: '10px 14px', borderRadius: 10, fontWeight: 700, fontSize: 14, cursor: 'pointer',
    border: primary ? 0 : '1px solid rgba(255,255,255,.4)', background: primary ? '#FF6600' : 'transparent', color: '#fff',
  };
}
