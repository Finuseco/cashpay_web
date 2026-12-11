import { NextRequest } from 'next/server';
import { lookupResponse } from '@/lib/profile-lookup';
export const dynamic = 'force-dynamic';
/** q = identifiant de portefeuille (ex. CI0100000002) ou numéro de téléphone. */
export async function GET(request: NextRequest) {
  return lookupResponse('auto', request.nextUrl.searchParams.get('q'));
}
