import { NextResponse } from 'next/server';
import { interRejectSend } from '@/lib/inter-agent';
export async function POST(request:Request,ctx:{params:Promise<{id:string}>}) {
 try { const b=await request.json(); return NextResponse.json(await interRejectSend(Number((await ctx.params).id),String(b.pin||''),String(b.reasonCode||b.reason||''))); }
 catch(e:any) { return NextResponse.json({success:false,error:e.message},{status:400}); }
}
