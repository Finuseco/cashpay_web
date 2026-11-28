'use server';

import { isMobileMoneyReference, publicPaymentReference } from '@/lib/payments/public-mobile-money';
import { db } from '@/lib/db';

import { getAuthenticatedUser } from './user.actions';
import { getWonyaTransactionStatus, startWonyaPayment, type WonyaResult } from '@/lib/payments/wonya';
import { v4 as uuidv4 } from 'uuid';

/**
 * @fileoverview Actions serveur pour l’approvisionnement du portefeuille.
 */

/**
 * Initie un dépôt Mobile Money. Wonya Code traite les numéros RDC.
 */
export async function initiateDeposit(data: {
    amount: number;
    user: any;
    countryCode: string;
    operator: string;
    phoneNumber: string;
    paymentMethod: string;
    currency?: string;
    requestId?: string;
}): Promise<WonyaResult> {
    if (data.countryCode === 'CD') {
        const user = await getAuthenticatedUser();
        if (!user) return { success: false, error: 'Utilisateur non authentifié.' };
        return startWonyaPayment({
            user,
            type: 'C2B',
            typeCode: 'DP',
            amount: data.amount,
            currency: data.currency || 'USD',
            phoneNumber: data.phoneNumber,
            operator: data.operator,
            requestId: data.requestId,
        });
    }

    console.log(`[MaxiCash] Initiation dépôt Mobile Money:`, data);
    
    // Identifiant unique souverain
    const transactionId = `DEP-${uuidv4().substring(0,8).toUpperCase()}`;
    
    // En production, appel API MaxiCash avec MerchantID/Password
    // POST https://api.maxicashapp.com/v1/merchant/payment
    
    return { 
        success: true, 
        transactionId,
        message: `Une demande de paiement de ${data.amount} USD a été envoyée à votre mobile ${data.phoneNumber}.` 
    };
}

/**
 * Initie un dépôt par Carte Bancaire Prépayée via MaxiCash.
 */
export async function initiateCardDeposit(data: {
    amount: number;
    user: any;
    cardNumber?: string;
    cardHolderName?: string;
    expiryMonth?: string;
    expiryYear?: string;
    cvv?: string;
    currency?: string;
    saveCard?: boolean;
}) {
    const transactionId = `CRD-${uuidv4().substring(0,8).toUpperCase()}`;

    // Sauvegarder la carte si l'utilisateur le demande
    if (data.saveCard && data.cardNumber && data.cardHolderName && data.expiryMonth && data.expiryYear) {
        try {
            const { saveCardForUser } = await import('./card.actions');
            await saveCardForUser({
                cardHolderName: data.cardHolderName,
                cardNumber: data.cardNumber,
                expiryMonth: data.expiryMonth,
                expiryYear: data.expiryYear,
            });
        } catch (e) {
            // Non bloquant : la sauvegarde de carte ne doit pas bloquer le dépôt
            console.error('[initiateCardDeposit] saveCard error:', e);
        }
    }

    return {
        success: true,
        transactionId,
        message: "Ouverture du paiement par carte…"
    };
}

/**
 * Initie un dépôt PayPal via l'intégration MaxiCash.
 */
export async function initiatePaypalDeposit(data: { amount: number, user: any }) {
    console.log(`[MaxiCash] Initiation dépôt PayPal via Gateway:`, data);
    
    const transactionId = `PP-${uuidv4().substring(0,8).toUpperCase()}`;
    
    return { 
        success: true, 
        transactionId, 
        message: "Ouverture du paiement PayPal…"
    };
}

/**
 * Vérifie le statut d’un dépôt.
 */
export async function checkDepositStatus(reference: string): Promise<{ success: boolean; status: string; message?: string }> {
    if (isMobileMoneyReference(reference) && reference.includes('-C2B-')) {
        const user = await getAuthenticatedUser();
        const result = user && await getWonyaTransactionStatus(user.id, reference);
        return result || { success: false, status: 'Failed', message: 'Dépôt introuvable.' };
    }

    // Appel à l'API de vérification MaxiCash
    // GET /merchant/status?ref=${reference}
    console.log(`[MaxiCash] Vérification statut pour : ${reference}`);
    
    // Pour la démo, on simule un succès après l'initiation
    return { 
        success: true, 
        status: 'Completed', 
        message: "Dépôt validé avec succès." 
    };
}

export async function getDepositAttempts() {
    const user = await getAuthenticatedUser();
    if (!user) return [];
    const { rows } = await db.query(
        `SELECT reference_code, amount, currency, status, created_at
         FROM mobile_money_deposit_attempts
         WHERE sender_id = $1 AND NOT COALESCE((metadata->>'partnerPayment')::boolean, false)
         UNION ALL
         SELECT reference_code, amount, currency, status, created_at
         FROM transactions
         WHERE sender_id = $1 AND metadata->>'channel' = 'WONYA'
           AND metadata->>'wonyaType' = 'C2B' AND status IN ('Pending', 'Failed')
           AND NOT COALESCE((metadata->>'partnerPayment')::boolean, false)
         ORDER BY created_at DESC LIMIT 20`,
        [user.id]
    );
    return rows.map(row => ({
        reference: publicPaymentReference(row.reference_code),
        amount: Number(row.amount),
        currency: String(row.currency),
        status: String(row.status),
    }));
}
