import 'server-only';

export const REGISTRATION_CLOSED_MESSAGE = 'La création de comptes CashPay est suspendue.';

export function accountCreationEnabled() {
    return process.env.CASHPAY_ACCOUNT_CREATION_ENABLED === 'true';
}
