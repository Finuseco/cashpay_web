import { NextResponse } from 'next/server';
import { interApproveSend } from '@/lib/inter-agent';
export async function POST(request:Request,ctx:{params:Promise<{id:string}>}) {
 try { const b=await request.json(); return NextResponse.json(await interApproveSend(Number((await ctx.params).id),String(b.pin||''),String(b.trackingNumber||''))); }
 catch(e:any) { return NextResponse.json({success:false,error:e.message},{status:400}); }
}
