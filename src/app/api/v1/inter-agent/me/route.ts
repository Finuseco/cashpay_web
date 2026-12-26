import { NextResponse } from 'next/server';
import { interMe } from '@/lib/inter-agent';
export const dynamic='force-dynamic';
export async function GET() { return NextResponse.json(await interMe()); }
