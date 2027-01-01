import { NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/actions/user.actions";
import { db } from "@/lib/db";
import { processLoanDecision } from "@/lib/actions/super-agent/finance.actions";
export const dynamic = "force-dynamic";

async function admin() {
  const user = await getAuthenticatedUser();
  if (!user || user.role !== "Admin") throw Error("Session Admin requise.");
  return user;
}

/** Liste des demandes de crédit (LoanMe) pour le back-office : en attente d'abord, puis l'historique. */
export async function GET(request: Request) {
  try {
    await admin();
    const url = new URL(request.url);
    const page = Math.floor(Math.min(10000, Math.max(0, Number(url.searchParams.get("page")) || 0)));
    const status = String(url.searchParams.get("status") || "pending");
    const { rows } = await db.query(
      `SELECT l.id,l.user_id,l.amount,l.currency,l.duration,l.interest_rate,l.status,l.created_at,l.approval_date,
              l.remaining_balance,l.repayment_frequency,l.installment_count,l.requested_by_agent_id,
              u.full_name,u.id_wallet,u.country,u.province,u.phone,
              a.full_name AS agent_name,a.id_wallet AS agent_wallet
       FROM loans l JOIN users u ON u.id=l.user_id LEFT JOIN users a ON a.id=l.requested_by_agent_id
       WHERE ($1='all' OR LOWER(l.status::text)=LOWER($1))
       ORDER BY (l.status='pending') DESC,l.id DESC LIMIT 51 OFFSET $2`,
      [status, page * 50],
    );
    return NextResponse.json(
      { success: true, loans: rows.slice(0, 50), hasMore: rows.length > 50 },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (e: any) {
    return NextResponse.json({ success: false, error: e.message }, { status: 403 });
  }
}

/** Approbation (décaissement + échéancier) ou rejet, avec le PIN de l'administrateur. */
export async function POST(request: Request) {
  try {
    const user = await admin();
    const body = await request.json();
    const id = Number(body.id);
    if (!Number.isSafeInteger(id) || id <= 0 || !["approve", "reject"].includes(body.action) || typeof body.pin !== "string")
      throw Error("Action invalide.");
    const result = await processLoanDecision(id, body.action, Number(user.id), body.pin);
    return NextResponse.json(result, { status: result.success ? 200 : 400 });
  } catch (e: any) {
    return NextResponse.json({ success: false, error: e.message }, { status: 403 });
  }
}
