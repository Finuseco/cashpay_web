import { NextResponse } from 'next/server';
import { interListSends } from '@/lib/inter-agent';
export const dynamic='force-dynamic';
export async function GET(request:Request) {
 try { const status=(new URL(request.url).searchParams.get('status')||'pending').toLowerCase(); return NextResponse.json({success:true,sends:await interListSends(status)}); }
 catch(e:any) { return NextResponse.json({success:false,error:e.message},{status:403}); }
}
