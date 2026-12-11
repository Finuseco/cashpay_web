import { NextRequest } from 'next/server';
import { lookupResponse } from '@/lib/profile-lookup';
export const dynamic = 'force-dynamic';
export async function GET(request: NextRequest) {
  const p = request.nextUrl.searchParams;
  return lookupResponse('wallet', p.get('walletId') ?? p.get('wallet'));
}
