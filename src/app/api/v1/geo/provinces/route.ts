import { NextResponse } from 'next/server';
import { PROVINCES_BY_COUNTRY } from '@/lib/provinces';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const code = String(new URL(req.url).searchParams.get('country') || '').toUpperCase();
  const provinces = PROVINCES_BY_COUNTRY[code] || [];
  return NextResponse.json({ success: true, country: code, provinces });
}
