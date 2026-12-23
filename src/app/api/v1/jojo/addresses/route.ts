import { NextRequest, NextResponse } from 'next/server';
import { getUserAddresses, addOrUpdateUserAddress, deleteUserAddress } from '@/lib/actions/address.actions';
import { PROVINCES_BY_COUNTRY } from '@/lib/provinces';
import { countryToCode } from '@/lib/utils';
import { requireJojoUser, jojoFail } from '@/lib/jojo-mobile';

export const dynamic = 'force-dynamic';

// GET : adresses + provinces du pays du profil (nécessaires au calcul de livraison)
export async function GET() {
  try {
    const { user, error } = await requireJojoUser();
    if (error) return error;
    const countryCode = countryToCode(user.country) || '';
    const addresses = await getUserAddresses(Number(user.id));
    return NextResponse.json({
      success: true,
      countryCode,
      provinces: PROVINCES_BY_COUNTRY[countryCode] || [],
      addresses: addresses.map((a: any) => ({ ...a, id: String(a.id) })),
    });
  } catch (e: any) {
    return jojoFail(e?.message || 'Erreur.', 500);
  }
}

// POST { id?, label, fullName, phone, address, province, city, countryCode? }
export async function POST(req: NextRequest) {
  try {
    const { user, error } = await requireJojoUser();
    if (error) return error;
    const b = await req.json().catch(() => ({}));
    const countryCode = String(b.countryCode || countryToCode(user.country) || '');
    for (const k of ['label', 'fullName', 'phone', 'address', 'province', 'city']) {
      if (!String(b[k] || '').trim()) return jojoFail('Veuillez remplir tous les champs.');
    }
    const res = await addOrUpdateUserAddress(Number(user.id), {
      id: b.id ? String(b.id) : undefined,
      label: String(b.label).trim(),
      fullName: String(b.fullName).trim(),
      phone: String(b.phone).trim(),
      address: String(b.address).trim(),
      province: String(b.province).trim(),
      city: String(b.city).trim(),
      countryCode,
    });
    if (!res.success) return jojoFail('Impossible d\'enregistrer l\'adresse.', 500);
    return NextResponse.json({ success: true, addresses: (res.addresses || []).map((a: any) => ({ ...a, id: String(a.id) })) });
  } catch (e: any) {
    return jojoFail(e?.message || 'Erreur.', 500);
  }
}

// DELETE ?id=
export async function DELETE(req: NextRequest) {
  try {
    const { user, error } = await requireJojoUser();
    if (error) return error;
    const id = req.nextUrl.searchParams.get('id') || '';
    if (!/^\d+$/.test(id)) return jojoFail('Requête invalide.');
    const res = await deleteUserAddress(Number(user.id), id);
    if (!res.success) return jojoFail('Impossible de supprimer l\'adresse.', 500);
    return NextResponse.json({ success: true, addresses: (res.addresses || []).map((a: any) => ({ ...a, id: String(a.id) })) });
  } catch (e: any) {
    return jojoFail(e?.message || 'Erreur.', 500);
  }
}
