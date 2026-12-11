import { NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/actions/user.actions";
import { saveBannerVideo } from "@/lib/banners";
export const dynamic = "force-dynamic";

/** Téléversement d'une vidéo de bannière (corps binaire, Content-Type video/mp4 ou video/webm). */
export async function POST(request: Request) {
  try {
    const user = await getAuthenticatedUser();
    if (!user || user.role !== "Admin") throw Error("Session Admin requise.");
    const mime = (request.headers.get("content-type") || "").split(";")[0].trim();
    const url = await saveBannerVideo(Buffer.from(await request.arrayBuffer()), mime);
    return NextResponse.json({ success: true, url });
  } catch (e: any) {
    return NextResponse.json({ success: false, error: e.message }, { status: 400 });
  }
}
