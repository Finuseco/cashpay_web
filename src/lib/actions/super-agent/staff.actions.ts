import { pinMatches } from '@/lib/pin-check';

'use server';

import { db } from '@/lib/db';
import { regionalScope, requireSuperAgent, assertManagedUser } from '@/lib/super-agent-access';
import { createTransaction } from '../transaction.actions';
import { formatUser } from '@/lib/utils';
import { logIntervention } from './utils';
import * as bcrypt from 'bcryptjs';
import { GLOBAL_AGENT_PERIOD_END } from '@/lib/roles';
import { sendSms } from '@/services/sms';
import { sendEmail } from '@/services/email';
import { sendWhatsAppTextMessage } from '@/services/whatsapp';

export async function getCountrySubAgents(countryName: string) {
    const scope = await regionalScope(countryName);
    const { rows } = await db.query(`SELECT u.id, u.full_name, u.phone, u.email, u.province, u.status FROM users u WHERE ${scope.sql} AND u.role = 'SubSuperAgent'`, scope.values);
    return rows;
}

export async function promoteToSubSuperAgent(adminId: number, targetId: number, province: string, pin: string) {
    const connection = await db.getConnection();
    try {
        await connection.query('BEGIN');
        await assertManagedUser(adminId, targetId, connection);
        if (!province?.trim()) throw new Error('Province requise.');
        const { rows: adminRows } = await connection.query('SELECT role, pin_hash FROM users WHERE id = $1', [adminId]);
        if (adminRows.length === 0) throw new Error("Admin non trouvé.");

        const admin = adminRows[0];
        if (admin.role === 'SubSuperAgent') {
            throw new Error("Action interdite : Un Sous-Agent ne peut pas nommer d'autres agents.");
        }

        if (!(await bcrypt.compare(pin, admin.pin_hash))) throw new Error("PIN admin incorrect.");

        await connection.query("UPDATE users SET role = 'SubSuperAgent', province = $1 WHERE id = $2", [province, targetId]);
        await logIntervention(adminId, targetId, 'ROLE_PROMOTION', `Promotion au rang Sous-Agent Provincial (${province})`, connection);

        await connection.query('COMMIT');
        return { success: true };
    } catch(e: any) {
        await connection.query('ROLLBACK');
        return { success: false, error: e.message };
    } finally { connection.release(); }
}

export async function getInterventionHistory(countryName: string) {
    const scope = await regionalScope(countryName);
    const { rows } = await db.query(`
        SELECT i.*, u.full_name, u.province
        FROM super_agent_interventions i
        JOIN users u ON i.admin_user_id = u.id
        WHERE ${scope.sql}
          AND i.action_type NOT IN ('ENTERPRISE_CONFIG','ENTERPRISE_EMPLOYEE','ENTERPRISE_MEMBER','ENTERPRISE_ADJUST','ENTERPRISE_PAID','ENTERPRISE_BILL')
        ORDER BY i.created_at DESC LIMIT 100
    `, scope.values);
    return rows;
}

/**
 * Envoie une communication de masse à tous les utilisateurs d'un pays.
 */
export async function sendMassCommunication(args: {
    adminId: number;
    channel: 'sms' | 'email' | 'whatsapp';
    subject: string;
    message: string;
    pin: string;
}) {
    const { adminId, channel, subject, message, pin } = args;
    const connection = await db.getConnection();

    try {
        await connection.query('BEGIN');

        const scope = await regionalScope(undefined, 'u', connection);
        await requireSuperAgent(adminId, connection);
        if (!['sms', 'email', 'whatsapp'].includes(channel) || !message?.trim()) throw new Error('Communication invalide.');
        // 1. Vérifier le PIN et le pays de l'admin
        const { rows: adminRows } = await connection.query('SELECT pin_hash, country FROM users WHERE id = $1', [adminId]);
        if (adminRows.length === 0 || !(await bcrypt.compare(pin, adminRows[0].pin_hash))) {
            throw new Error("PIN Super Agent incorrect.");
        }
        const country = adminRows[0].country;

        // 2. Récupérer les utilisateurs cibles
        const { rows: targets } = await connection.query(
            `SELECT u.full_name, u.email, u.phone, u.first_name FROM users u WHERE ${scope.sql} AND u.status = 'Active'`,
            scope.values
        );

        if (targets.length === 0) throw new Error("Aucun utilisateur actif trouvé dans ce pays.");

        // 3. Journaliser l'action
        await logIntervention(adminId, null, 'MASS_COMMUNICATION', `Envoi massif via ${channel} à ${targets.length} utilisateurs (${country})`, connection);

        // 4. Dispatch (Asynchrone pour ne pas bloquer l'UI)
        let count = 0;
        for (const user of targets) {
            let response: { success: boolean } | undefined;
            try {
                if (channel === 'sms' && user.phone) {
                    response = await sendSms(user.phone, message);
                } else if (channel === 'whatsapp' && user.phone) {
                    response = await sendWhatsAppTextMessage(user.phone, message);
                } else if (channel === 'email' && user.email) {
                    response = await sendEmail(user.email, subject, 'general', {
                        title: subject,
                        greeting: `Bonjour ${user.first_name || user.full_name},`,
                        message: message,
                        buttonText: 'Ouvrir CashPay',
                        buttonUrl: process.env.NEXT_PUBLIC_APP_URL,
                        signature: "Direction Générale CashPay"
                    });
                }
                if (response?.success) count++;
            } catch (err) {
                console.error(`Failed to send mass comm to ${user.email || user.phone}:`, err);
            }
        }

        await connection.query('COMMIT');
        return count > 0 ? { success: true, count, failed: targets.length - count } : { success: false, error: 'Aucun envoi accepté par les fournisseurs.' };

    } catch (error: any) {
        await connection.query('ROLLBACK');
        return { success: false, error: error.message };
    } finally {
        connection.release();
    }
}

export async function getCountryProducts(countryName: string) {
    const scope = await regionalScope(countryName);
    try {
        const { rows } = await db.query(`
            SELECT p.*, u.full_name as "sellerName", b.name as "boutiqueName"
            FROM products p
            JOIN users u ON p.agent_id = u.id
            LEFT JOIN boutiques b ON p.boutique_id = b.id
            WHERE ${scope.sql}
            ORDER BY p.created_at DESC
        `, scope.values);

        return rows.map(r => {
            let images = [];
            try {
                images = typeof r.images === 'string' ? JSON.parse(r.images) : (r.images || []);
            } catch (e) {
                images = [r.images];
            }
            return {
                ...r,
                id: r.id.toString(),
                image: images[0] || 'https://placehold.co/100x100.png',
                sellingPrice: parseFloat(r.selling_price),
                seller: { id: r.agent_id.toString(), name: r.sellerName }
            };
        });
    } catch (e) {
        console.error("Error fetching country products:", e);
        throw new Error('Données indisponibles. Réessayez après vérification de la base.');
    }
}

/**
 * Modération Marché : Active ou désactive la visibilité d'un produit.
 */
export async function toggleProductStatus(productId: string, currentStatus: boolean, adminId: number) {
    const connection = await db.getConnection();
    try {
        await connection.query('BEGIN');

        const actor = await requireSuperAgent(adminId, connection);
        const { rows } = await connection.query('SELECT agent_id, is_public FROM products WHERE id = $1 FOR UPDATE', [productId]);
        if (!rows[0]) throw new Error('Produit introuvable.');
        await assertManagedUser(actor.id, rows[0].agent_id, connection);
        const newStatus = !rows[0].is_public;
        await connection.query('UPDATE products SET is_public = $1 WHERE id = $2', [newStatus, productId]);

        await logIntervention(adminId, null, 'PRODUCT_MODERATION', `${newStatus ? 'Activation' : 'Blocage'} du produit #${productId}`, connection);

        await connection.query('COMMIT');
        return { success: true, isPublic: newStatus };
    } catch (e: any) {
        await connection.query('ROLLBACK');
        return { success: false, error: e.message };
    } finally {
        connection.release();
    }
}

export async function getCountryTvRequests(countryName: string) {
    const scope = await regionalScope(countryName);
    try { const { rows } = await db.query(`
        SELECT s.*, u.full_name, t.currency
        FROM subscriptions s
        JOIN users u ON s.user_id = u.id
        LEFT JOIN transactions t ON t.id = s.transaction_id
        WHERE ${scope.sql} AND s.status = 'pending'
        ORDER BY s.created_at DESC
    `, scope.values);
    return rows;
    }catch(error:any){if(error.code==='42P01')throw new Error('Schéma des abonnements absent : exécutez la migration 20261104_service_subscriptions.sql dans Adminer.');throw error;}
}

/**
 * Récupère tous les événements en cours dans le pays de l'administrateur.
 */
export async function getCountryEvents(countryName: string) {
    const scope = await regionalScope(countryName);
    try {
        const { rows } = await db.query(`
            SELECT
                e.id, e.name, e.description, e.event_date as "date", e.event_time as "time",
                e.location, e.status, e.currency, e.event_type as "type", e.image_url,
                u.full_name as "organizerName",
                (SELECT SUM(quantity_sold) FROM event_ticket_types WHERE event_id = e.id) as "totalSold"
            FROM events e
            JOIN users u ON e.owner_user_id = u.id
            WHERE ${scope.sql}
            ORDER BY e.event_date DESC
        `, scope.values);
        return rows;
    } catch (e) {
        console.error("[getCountryEvents] Error:", e);
        throw new Error('Données indisponibles. Réessayez après vérification de la base.');
    }
}

/**
 * Modération Événements : Bloque ou réactive un événement.
 */
export async function toggleEventStatus(eventId: number, currentStatus: string, adminId: number) {
    const connection = await db.getConnection();
    try {
        await connection.query('BEGIN');

        const actor = await requireSuperAgent(adminId, connection);
        const { rows } = await connection.query('SELECT owner_user_id, status FROM events WHERE id = $1 FOR UPDATE', [eventId]);
        if (!rows[0]) throw new Error('Événement introuvable.');
        await assertManagedUser(actor.id, rows[0].owner_user_id, connection);
        const newStatus = rows[0].status === 'active' ? 'blocked' : 'active';
        await connection.query('UPDATE events SET status = $1 WHERE id = $2', [newStatus, eventId]);

        await logIntervention(adminId, null, 'EVENT_MODERATION', `${newStatus === 'blocked' ? 'Blocage' : 'Réactivation'} de l'événement #${eventId}`, connection);

        await connection.query('COMMIT');
        return { success: true, status: newStatus };
    } catch (e: any) {
        await connection.query('ROLLBACK');
        return { success: false, error: e.message };
    } finally {
        connection.release();
    }
}

export async function processTvSubscription(args: { requestId: number; adminId: number; action: 'activate' | 'reject'; pin: string; providerReference?: string }) {
    const connection = await db.getConnection();
    try {
        await connection.query('BEGIN');
        await requireSuperAgent(args.adminId, connection);
        const { rows: admins } = await connection.query('SELECT pin_hash FROM users WHERE id = $1', [args.adminId]);
        if (!admins[0]?.pin_hash || !(await pinMatches(admins[0].pin_hash, args.pin))) throw new Error('PIN incorrect.');
        const { rows } = await connection.query('SELECT * FROM subscriptions WHERE id = $1 FOR UPDATE', [args.requestId]);
        const request = rows[0];
        if (!request) throw new Error(`Abonnement #${args.requestId} introuvable.`);
        if (String(request.status).toLowerCase() !== 'pending') throw new Error(`Cet abonnement n’est plus en attente (statut actuel : ${request.status}).`);
        await assertManagedUser(args.adminId, request.user_id, connection);
        if (args.action === 'reject') {
            const { rows: payments } = await connection.query("SELECT * FROM transactions WHERE id = $1 AND sender_id = $2 AND type_code = 'TV' AND LOWER(status::text) = 'completed' FOR UPDATE", [request.transaction_id, request.user_id]);
            const payment = payments[0];
            if (!payment) throw new Error('Paiement original confirmé introuvable ou déjà remboursé.');
            const amount = Number(payment.amount) + Number(payment.fee || 0);
            if (!Number.isFinite(amount) || amount <= 0) throw new Error('Montant payé invalide.');
            const { rows: users } = await connection.query('SELECT * FROM users WHERE id = $1', [request.user_id]);
            const result = await createTransaction({ user: formatUser(users[0]), typeCode: 'RW', amount, currency: payment.currency,
                description: `Remboursement abonnement TV #${request.id}`, metadata: { original_transaction_id: payment.id, subscription_id: request.id, approved_by: args.adminId }, connection });
            if (!result.success) throw new Error(result.error || 'Remboursement impossible.');
            await connection.query("UPDATE transactions SET status = 'Reversed' WHERE id = $1", [payment.id]);
            await connection.query("UPDATE subscriptions SET status = 'cancelled' WHERE id = $1", [request.id]);
            await connection.query("INSERT INTO notifications(user_id,title,description,type,link,is_read) VALUES($1,'Abonnement TV rejeté et remboursé',$2,'general','/tv-subscription',FALSE)",[request.user_id,`Demande #${request.id} : ${amount} ${payment.currency} remboursés.`]);
            await logIntervention(args.adminId, request.user_id, 'TV_REFUND', `Abonnement #${request.id}, remboursement ${amount} ${payment.currency}, paiement #${payment.id}`, connection);
            await connection.query('COMMIT');
            await notifyTvDecision(request, 'reject', { refunded: `${amount} ${payment.currency}`, reason: args.providerReference?.trim() });
            return { success: true, refundedAmount: amount, currency: payment.currency };
        }
        if (args.action !== 'activate') throw new Error('Action inconnue.');
        const reference = (args.providerReference?.trim() || '').slice(0, 200) || 'Validé par l’administration';
        const { rows: payments } = await connection.query("SELECT id FROM transactions WHERE id = $1 AND sender_id = $2 AND LOWER(status::text) = 'completed'", [request.transaction_id, request.user_id]);
        if (!payments.length) throw new Error('Paiement confirmé introuvable.');
        await connection.query("UPDATE subscriptions SET status = 'active' WHERE id = $1", [args.requestId]);
        await connection.query("INSERT INTO notifications(user_id,title,description,type,link,is_read) VALUES($1,'Abonnement TV activé',$2,'general','/tv-subscription',FALSE)",[request.user_id,`Demande #${request.id} activée. Confirmation fournisseur : ${reference}`]);
        await logIntervention(args.adminId, request.user_id, 'TV_ACTIVATION', `Abonnement #${args.requestId}, confirmation fournisseur : ${reference}`, connection);
        await connection.query('COMMIT');
        await notifyTvDecision(request, 'activate', { reference });
        return { success: true };
    } catch (error: any) {
        await connection.query('ROLLBACK');
        return { success: false, error: error.message };
    } finally { connection.release(); }
}

async function notifyTvDecision(request: any, action: 'activate' | 'reject', o: { reference?: string; refunded?: string; reason?: string }) {
    try {
        const { notifyCustomer, money, dateFr, providerName } = await import('@/lib/intl-notify');
        const { rows } = await db.query('SELECT full_name FROM users WHERE id=$1', [request.user_id]);
        const pv = providerName(request.operator_name) || request.operator_name || 'Abonnement TV';
        const card = String(request.smartcard_number || '');
        const pack = String(request.service_name || '');
        const amt = money(Number(request.amount), '').trim();
        const greeting = `Bonjour ${rows[0]?.full_name || ''},`.replace(' ,', ',');
        if (action === 'activate') {
            await notifyCustomer(request.user_id, {
                subject: `Abonnement ${pv} activé — décodeur ${card}`,
                inApp: `Votre abonnement ${pv}${pack ? ` (${pack})` : ''} est activé sur le décodeur / la carte ${card}.`,
                sms: `CashPay: votre abonnement ${pv}${pack ? ' ' + pack : ''} est active sur le decodeur ${card}.`,
                link: '/tv-subscription',
                mail: { title: `Abonnement ${pv}`, statusLabel: 'Activation confirmée', tone: 'success', provider: request.operator_name, greeting,
                    intro: `Votre abonnement ${pv} vient d’être activé par notre équipe.`,
                    rows: [['Opérateur', pv], ['Forfait', pack], ['Décodeur / carte', card], ['Montant', amt], ['Confirmation', o.reference || ''], ['Date', dateFr()], ['Statut', 'Activé']],
                    note: 'Redémarrez votre décodeur si le renouvellement n’apparaît pas immédiatement.' },
            });
        } else {
            const why = o.reason ? ` Motif : ${o.reason}.` : '';
            await notifyCustomer(request.user_id, {
                subject: `Abonnement ${pv} refusé — décodeur ${card}`,
                inApp: `Votre demande d’abonnement ${pv} pour le décodeur / la carte ${card} n’a pas pu être activée (numéro invalide ou refusé).${why} ${o.refunded || ''} remboursés sur votre compte.`,
                sms: `CashPay: abonnement ${pv} refuse pour le decodeur ${card}. ${o.refunded || ''} rembourses sur votre compte.`,
                link: '/tv-subscription',
                mail: { title: `Abonnement ${pv}`, statusLabel: 'Demande rejetée', tone: 'danger', provider: request.operator_name, greeting,
                    intro: `Nous n’avons pas pu activer votre abonnement ${pv} : le numéro de décodeur / carte ${card} n’a pas été accepté.`,
                    rows: [['Opérateur', pv], ['Forfait', pack], ['Décodeur / carte', card], ['Montant remboursé', o.refunded || ''], ['Motif', o.reason || 'Numéro de décodeur invalide ou refusé'], ['Date', dateFr()], ['Statut', 'Rejeté et remboursé']],
                    note: 'Vérifiez le numéro de votre décodeur puis refaites la demande. Le montant a été recrédité sur votre compte.' },
            });
        }
    } catch (e) { console.error('[tv-decision-notify]', e); }
}


/** Agents globaux du pays : rôle permanent, sans abonnement. */
export async function getCountryGlobalAgents(countryName: string) {
    const scope = await regionalScope(countryName);
    const { rows } = await db.query(`SELECT u.id, u.full_name, u.phone, u.id_wallet, u.country, u.status FROM users u WHERE ${scope.sql} AND u.role = 'GlobalAgent' ORDER BY u.full_name`, scope.values);
    return rows;
}

async function assertNationalAdmin(adminId: number, pin: string, connection: any) {
    const admin = await requireSuperAgent(adminId, connection);
    if (admin.role === 'SubSuperAgent') throw new Error("Action réservée à l'administration nationale.");
    const { rows } = await connection.query('SELECT pin_hash FROM users WHERE id = $1', [adminId]);
    if (!rows.length || !(await bcrypt.compare(String(pin || ''), rows[0].pin_hash))) throw new Error('PIN admin incorrect.');
}

/**
 * Nomme un Agent global : mêmes services qu'un agent, sans abonnement à renouveler.
 * Une ligne agent_subscriptions « active » jusqu'en 2999 est créée afin que les vues
 * existantes (Market JoJo, état des abonnements) le traitent comme un agent actif.
 */
export async function appointGlobalAgent(adminId: number, targetId: number, pin: string) {
    const connection = await db.getConnection();
    try {
        await connection.query('BEGIN');
        await assertManagedUser(adminId, targetId, connection);
        await assertNationalAdmin(adminId, pin, connection);
        const { rows } = await connection.query('SELECT role, status FROM users WHERE id = $1 FOR UPDATE', [targetId]);
        if (!rows.length) throw new Error('Utilisateur introuvable.');
        if (String(rows[0].status).toLowerCase() !== 'active') throw new Error('Le compte doit être actif.');
        if (!['Client', 'Agent'].includes(rows[0].role)) throw new Error('Seul un compte Client ou Agent peut devenir Agent global.');
        await connection.query("UPDATE users SET role = 'GlobalAgent' WHERE id = $1", [targetId]);
        await connection.query(`
            INSERT INTO agent_subscriptions (user_id, status, current_period_end, is_promo_period, auto_renew)
            VALUES ($1, 'active', $2::timestamp, FALSE, FALSE)
            ON CONFLICT (user_id) DO UPDATE SET status = 'active', current_period_end = EXCLUDED.current_period_end, is_promo_period = FALSE, auto_renew = FALSE, updated_at = NOW()
        `, [targetId, GLOBAL_AGENT_PERIOD_END]);
        await logIntervention(adminId, targetId, 'GLOBAL_AGENT_APPOINT', 'Nomination au rang Agent global (sans abonnement)', connection);
        await connection.query('COMMIT');
        return { success: true };
    } catch (e: any) {
        await connection.query('ROLLBACK');
        return { success: false, error: e.message };
    } finally { connection.release(); }
}

/** Retire le rang Agent global : retour au rôle Agent avec abonnement expiré (à renouveler). */
export async function revokeGlobalAgent(adminId: number, targetId: number, pin: string) {
    const connection = await db.getConnection();
    try {
        await connection.query('BEGIN');
        await assertManagedUser(adminId, targetId, connection);
        await assertNationalAdmin(adminId, pin, connection);
        const { rows } = await connection.query('SELECT role FROM users WHERE id = $1 FOR UPDATE', [targetId]);
        if (!rows.length || rows[0].role !== 'GlobalAgent') throw new Error('Ce compte n’est pas un Agent global.');
        await connection.query("UPDATE users SET role = 'Agent' WHERE id = $1", [targetId]);
        await connection.query("UPDATE agent_subscriptions SET status = 'expired', current_period_end = NOW(), updated_at = NOW() WHERE user_id = $1", [targetId]);
        await logIntervention(adminId, targetId, 'GLOBAL_AGENT_REVOKE', 'Rang Agent global retiré', connection);
        await connection.query('COMMIT');
        return { success: true };
    } catch (e: any) {
        await connection.query('ROLLBACK');
        return { success: false, error: e.message };
    } finally { connection.release(); }
}
