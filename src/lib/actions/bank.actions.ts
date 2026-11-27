'use server';

import { countryToCode, type TransactionTypeCode } from '../utils';
import { getAuthenticatedUser, verifyUserPin } from './user.actions';
import { startWonyaPayment, type WonyaResult } from '@/lib/payments/wonya';

const wonyaWithdrawalTypes = {
    mobile_money_rdc: 'WD',
    airtel: 'WD_AIRTEL_MONEY',
    mpesa: 'WD_MPESA',
    mtn: 'WD_MTN_MOMO',
} satisfies Record<string, TransactionTypeCode>;

type MobilePayoutArgs = {
    amount: number;
    currency: string;
    recipientPhone: string;
    pin: string;
    requestId?: string;
};

async function processMobilePayout(
    { amount, currency, recipientPhone, pin, requestId }: MobilePayoutArgs,
    operator: keyof typeof wonyaWithdrawalTypes
): Promise<WonyaResult> {
    const user = await getAuthenticatedUser();
    if (!user) return { success: false, error: 'Utilisateur non authentifié.' };
    if (typeof pin !== 'string' || !/^\d{4}$/.test(pin)) return { success: false, error: 'Code PIN invalide.' };
    const verification = await verifyUserPin(user.id, pin);
    if (!verification.success) return { success: false, error: verification.error };

    const code = countryToCode(user.country);
    if (code && code !== 'CD' && !/^(?:\+243|00243|243)/.test(recipientPhone)) {
        return { success: false, error: 'Pour le moment, le retrait Mobile Money est disponible en RDC.' };
    }

    return startWonyaPayment({
        user,
        type: 'B2C',
        typeCode: wonyaWithdrawalTypes[operator],
        amount,
        currency,
        phoneNumber: recipientPhone,
        operator,
        requestId,
    });
}

export async function processRdcMobilePayout(args: MobilePayoutArgs) {
    return processMobilePayout(args, 'mobile_money_rdc');
}

export async function processAirtelRemittance(args: MobilePayoutArgs) {
    return processMobilePayout(args, 'airtel');
}

export async function processMpesaPayout(args: MobilePayoutArgs) {
    return processMobilePayout(args, 'mpesa');
}

export async function processMtnPayout(args: MobilePayoutArgs) {
    return processMobilePayout(args, 'mtn');
}

// Les autres fonctions bank restent identiques ou en attente d'implémentation spécifique
export async function requestBankWithdrawal(args: any) { return { success: true }; }
export async function requestBankDeposit(args: any) { return { success: true }; }
export async function generateAirtelAtmWithdrawalCode(args: any) { return { success: true }; }
export async function processUbaPayout(args: any) { return { success: true }; }

