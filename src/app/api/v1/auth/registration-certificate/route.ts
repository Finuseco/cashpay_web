import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { buildRegistrationCertificatePdf, verifyCertificateSignature } from '@/lib/registration-certificate-pdf';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Télécharge le certificat d'inscription (lien signé, valable 7 jours après l'inscription). */
export async function GET(request: NextRequest) {
    const p = request.nextUrl.searchParams;
    const wallet = (p.get('wallet') || '').trim();
    try {
        if (!verifyCertificateSignature(wallet, p.get('exp') || '', p.get('sig') || '')) {
            return NextResponse.json({ success: false, error: 'Lien de certificat invalide ou expiré.' }, { status: 403 });
        }
        const { rows } = await db.query(
            `SELECT full_name, id_wallet, account_type, country, city, address, profession, created_at FROM users WHERE id_wallet = $1 LIMIT 1`,
            [wallet]
        );
        if (!rows.length) return NextResponse.json({ success: false, error: 'Compte introuvable.' }, { status: 404 });
        const u = rows[0];
        const pdf = buildRegistrationCertificatePdf({
            fullName: u.full_name, walletId: u.id_wallet, accountType: u.account_type,
            country: u.country, city: u.city, address: u.address, profession: u.profession, createdAt: u.created_at,
        });
        return new NextResponse(new Uint8Array(pdf), {
            status: 200,
            headers: {
                'Content-Type': 'application/pdf',
                'Content-Disposition': `attachment; filename="Certificat_CashPay_${u.id_wallet}.pdf"`,
                'Cache-Control': 'private, no-store',
            },
        });
    } catch (error) {
        console.error('[REGISTRATION CERTIFICATE]', error);
        return NextResponse.json({ success: false, error: 'Certificat indisponible.' }, { status: 500 });
    }
}
