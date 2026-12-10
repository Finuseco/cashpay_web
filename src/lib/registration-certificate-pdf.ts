import { createHmac, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { jsPDF } from 'jspdf';

export interface CertificateData {
    fullName: string;
    walletId: string;
    accountType?: string | null;
    country?: string | null;
    city?: string | null;
    address?: string | null;
    profession?: string | null;
    createdAt?: string | Date | null;
}

function secret() {
    const s = process.env.JWT_SECRET;
    if (!s) throw new Error('JWT_SECRET non configuré.');
    return s;
}

function mac(payload: string) {
    return createHmac('sha256', secret()).update(payload).digest('hex');
}

/** Numéro de certificat stable, dérivé du portefeuille et de la date d'inscription. */
export function certificateNumber(walletId: string, createdAt?: string | Date | null) {
    const day = createdAt ? new Date(createdAt).toISOString().slice(0, 10) : 'NA';
    return `CPC-${mac(`cert|${walletId}|${day}`).slice(0, 10).toUpperCase()}`;
}

/** Lien signé (valable 7 jours) pour télécharger le certificat juste après l'inscription. */
export function signedCertificatePath(walletId: string, ttlMs = 7 * 24 * 3600 * 1000) {
    const exp = Date.now() + ttlMs;
    const sig = mac(`dl|${walletId}|${exp}`);
    return `/api/v1/auth/registration-certificate?wallet=${encodeURIComponent(walletId)}&exp=${exp}&sig=${sig}`;
}

export function verifyCertificateSignature(walletId: string, exp: string, sig: string) {
    const expNum = Number(exp);
    if (!walletId || !Number.isFinite(expNum) || expNum < Date.now() || !/^[a-f0-9]{64}$/.test(sig)) return false;
    const expected = Buffer.from(mac(`dl|${walletId}|${expNum}`), 'hex');
    const given = Buffer.from(sig, 'hex');
    return expected.length === given.length && timingSafeEqual(expected, given);
}

const ACCOUNT_LABELS: Record<string, string> = { national: 'National', diaspora: 'Diaspora', business: 'Entreprise' };

/** Génère le certificat d'inscription en PDF (A4). Aucune donnée secrète (PIN, mot de passe) n'y figure. */
export function buildRegistrationCertificatePdf(data: CertificateData): Buffer {
    const doc = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4' });
    const W = 210;
    const dark: [number, number, number] = [42, 14, 66];
    const orange: [number, number, number] = [255, 102, 0];
    const grey: [number, number, number] = [110, 110, 120];

    // Bandeau d'en-tête
    doc.setFillColor(...dark);
    doc.rect(0, 0, W, 42, 'F');
    doc.setFillColor(...orange);
    doc.rect(0, 42, W, 2, 'F');
    try {
        const logo = fs.readFileSync(path.join(process.cwd(), 'public', 'logos', 'logo-white.png'));
        doc.addImage(`data:image/png;base64,${logo.toString('base64')}`, 'PNG', 14, 10, 40, 14);
    } catch {
        doc.setTextColor(255, 255, 255);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(18);
        doc.text('CASHPAY ALL', 14, 20);
    }
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(17);
    doc.text("CERTIFICAT D'INSCRIPTION", W - 14, 20, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text('Document officiel - Digital Financial Services', W - 14, 27, { align: 'right' });

    const created = data.createdAt ? new Date(data.createdAt) : new Date();
    const dateFr = created.toLocaleDateString('fr-FR', { year: 'numeric', month: 'long', day: 'numeric' });
    const certNo = certificateNumber(data.walletId, created);

    // Titulaire
    let y = 62;
    doc.setTextColor(...grey);
    doc.setFontSize(9);
    doc.text('TITULAIRE DU COMPTE', 14, y);
    doc.setTextColor(...dark);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(22);
    doc.text(String(data.fullName || '').toUpperCase().slice(0, 40), 14, y + 10);

    // Identifiant du compte
    y += 26;
    doc.setFillColor(245, 241, 250);
    doc.roundedRect(14, y, W - 28, 28, 3, 3, 'F');
    doc.setTextColor(...grey);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text('IDENTIFIANT DU PORTEFEUILLE', 20, y + 9);
    doc.setTextColor(...dark);
    doc.setFont('courier', 'bold');
    doc.setFontSize(24);
    doc.text(String(data.walletId), 20, y + 21);

    // Détails
    y += 42;
    const rows: Array<[string, string]> = [
        ['Type de compte', ACCOUNT_LABELS[String(data.accountType || 'national').toLowerCase()] || 'National'],
        ['Pays', data.country || '-'],
        ['Ville', data.city || '-'],
        ['Adresse', data.address || '-'],
        ['Profession / activité', data.profession || '-'],
        ["Date d'inscription", dateFr],
        ['Numéro de certificat', certNo],
        ['Statut', 'Compte enregistré'],
    ];
    doc.setFontSize(11);
    for (const [label, value] of rows) {
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(...grey);
        doc.text(label, 14, y);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(...dark);
        doc.text(doc.splitTextToSize(String(value), 110)[0], 75, y);
        doc.setDrawColor(230, 230, 235);
        doc.line(14, y + 3, W - 14, y + 3);
        y += 11;
    }

    // Informations importantes
    y += 6;
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...orange);
    doc.setFontSize(10);
    doc.text('INFORMATIONS IMPORTANTES', 14, y);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(60, 60, 70);
    doc.setFontSize(9);
    const notes = [
        "Ne communiquez jamais votre code PIN ni vos codes OTP, y compris à une personne se présentant comme un employé de CashPay.",
        "Changez votre PIN provisoire dès votre première connexion.",
        "CashPay All est un fournisseur de services financiers numériques, et non une banque.",
        "Conservez ce certificat : il atteste de l'enregistrement de votre compte et de son identifiant.",
    ];
    y += 7;
    for (const n of notes) {
        const lines = doc.splitTextToSize(`- ${n}`, W - 28);
        doc.text(lines, 14, y);
        y += lines.length * 4.6 + 1.5;
    }

    // Pied de page
    doc.setDrawColor(...dark);
    doc.line(14, 268, W - 14, 268);
    doc.setFontSize(8);
    doc.setTextColor(...grey);
    doc.text(`Certificat ${certNo}  |  Vérification : ${process.env.NEXT_PUBLIC_APP_URL || 'https://app.cashpay-all.com'}/verify/${data.walletId}`, 14, 274);
    doc.text('FINUSECO SARL - Document émis électroniquement par CashPay All', 14, 279);

    return Buffer.from(doc.output('arraybuffer'));
}
