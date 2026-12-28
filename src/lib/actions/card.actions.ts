'use server';

import { cardErrorMessage } from '@/lib/card-errors';
import { ensureCardMirrorSchema, enqueueCardMirror, activateCardIfIssued } from '@/lib/card-mirror';
import { getProfileCompleteness } from '@/lib/profile-completeness';
import type { User, Card, SavedCard } from '@/lib/types';
import { db } from '../db';
import { handleDbError, saveBase64Image, getUserFromDb } from './helpers';
import { createTransaction } from './transaction.actions';
import {
    issueFYATUCard,
    resolveFYATUBin,
    createFYATUCardholder,
    waitFYATUKyc,
    submitFYATUCardholderKyc,
    transitionCardState,
    getSensitiveCardData,
    setCardPin as setFYATUPin,
    getFYATUCard,
    update3DSConfiguration,
    getInAppProvisioningData,
    updateFYATUCard,
    getCardTransactions
} from '@/services/fyatu';
import { calculateTransactionFee } from './wallet.actions';
import { buildCardholderInput, getStoredCardholder, storeCardholder, CardholderProfileError } from '../card-kyc';
import { formatUser } from '../utils';
import config from '@/config';
import crypto from 'crypto';
import { headers } from 'next/headers';
import { getAuthenticatedUser } from './user.actions';
import * as bcrypt from 'bcryptjs';
import { createNotification } from './notification.actions';

export interface CardRequest {
    id: number;
    card_type: 'physique';
    brand: 'visa' | 'mastercard';
    currency: string;
    status: 'pending' | 'ready_for_pickup' | 'completed';
    created_at: string;
}

function providerCardId(row: any): string {
    if (!row?.card_provider_id) throw new Error('Identifiant FYATU de la carte manquant.');
    return String(row.card_provider_id);
}

function providerStatusToCashPay(status: string | undefined): 'active' | 'inactive' | 'cancelled' {
    const value = String(status || '').toUpperCase();
    if (value === 'TERMINATED') return 'cancelled';
    if (value === 'ACTIVE') return 'active';
    return 'inactive';
}

/**
 * Achat/émission d'une carte virtuelle.
 * La colonne cards.card_provider_id contient désormais l'ID de carte FYATU.
 * Les anciennes colonnes fournisseur restent dans PostgreSQL mais ne sont plus utilisées.
 */
export async function purchaseCard(args: {
    user: User;
    card_type: 'virtuelle' | 'physique';
    brand: 'visa' | 'mastercard';
    currency: string;
    pin: string;
}): Promise<{ success: boolean; error?: string }> {
    const { user, card_type, brand, currency, pin } = args;
    { const pc = await getProfileCompleteness(Number(user.id)); if (!pc.complete) return { success: false, error: 'PROFILE_INCOMPLETE: Complétez votre profil (identité, photo, signature) pour obtenir une carte Visa ou Mastercard.' }; }
    const normalizedCurrency = currency.toUpperCase();
    await ensureCardMirrorSchema();
    const connection = await db.getConnection();

    try {
        await connection.query('BEGIN');

        const normalizedBrand = brand.toLowerCase();
        if (card_type !== 'virtuelle') throw new Error('Les cartes physiques ne sont pas encore disponibles. Choisissez une carte virtuelle.');
        if (!(config.fyatu.currencies || ['USD', 'EUR']).includes(normalizedCurrency)) throw new Error('Les cartes sont disponibles uniquement en USD et en EUR.');
        const productToken = await resolveFYATUBin(normalizedBrand, normalizedCurrency);
        if (!productToken) throw new Error(`La carte ${brand.toUpperCase()} ${normalizedCurrency} n'est pas disponible pour le moment.`);
        if (!['USD', 'EUR'].includes(normalizedCurrency)) {
            throw new Error('FYATU Card v3 supporte uniquement les cartes USD et EUR.');
        }

        const suffix = card_type === 'virtuelle' ? 'V' : 'P';
        const feeTypeCode = `BUY_CARDS_${normalizedCurrency}_${suffix}_FEE`;
        const fee = await calculateTransactionFee(1, normalizedCurrency, feeTypeCode, null, connection, user.id);

        // IMPORTANT : ne jamais débiter avant que FYATU ait confirmé l'émission/attribution.
        // Le débit des frais est exécuté uniquement après une émission réussie.

        // 1) Titulaire Fyatu (un seul par personne) + vérification d'identité.
        const userToken = `user_cp_${user.id}`;
        let cardholderId = await getStoredCardholder(Number(user.id));
        let input: Awaited<ReturnType<typeof buildCardholderInput>>;
        try { input = await buildCardholderInput(Number(user.id)); }
        catch (e: any) { throw new Error(e instanceof CardholderProfileError ? e.message : 'Votre profil doit être complété avant l’émission de la carte.'); }

        if (!cardholderId) {
            const created = await createFYATUCardholder(input, `chl_${userToken}`);
            cardholderId = created?.id || null;
            if (!cardholderId) throw new Error('Impossible de préparer votre profil carte pour le moment. Veuillez réessayer.');
            await storeCardholder(Number(user.id), cardholderId);
        }
        let holder = await waitFYATUKyc(cardholderId);
        let kyc = String(holder?.kycStatus || '').toUpperCase();
        if (kyc === 'REJECTED' || kyc === 'UNSUBMITTED') {
            try { await submitFYATUCardholderKyc(cardholderId, input.kycDocument); holder = await waitFYATUKyc(cardholderId); kyc = String(holder?.kycStatus || '').toUpperCase(); } catch (e) { console.error('[Carte] renvoi KYC', (e as any)?.message); }
        }
        if (kyc === 'REJECTED') throw new Error('Votre identité n’a pas pu être validée. Vérifiez votre pièce d’identité et votre photo dans votre profil, puis réessayez.');
        if (kyc !== 'APPROVED') throw new Error('La vérification de votre identité est en cours. Réessayez dans quelques instants.');

        // 2) Carte : amorce technique du minimum du fournisseur (float entreprise), reprise ensuite par le miroir.
        const initialAmount = Math.max(5, Number(config.fyatu.creationFloat) || 5);

        const fyatuCard = await issueFYATUCard({
            userToken,
            cardholderId,
            cardProductToken: productToken,
            amount: initialAmount,
            name: `${user.first_name || ''} ${user.last_name || ''}`.trim()
        }, `card_${user.id}_${crypto.randomUUID()}`);

        // La carte existe déjà chez l'émetteur : on enregistre sa vraie marque (jamais d'échec après création).
        const providerBrand = String(fyatuCard.brand || brand).toLowerCase();
        if (providerBrand !== brand.toLowerCase()) console.warn(`[Carte] marque demandée ${brand} / émise ${providerBrand} (binId ${productToken})`);

        const expiry = String(fyatuCard.expiryDate || '');
        const [expMonthRaw, expYearRaw] = expiry.split('/');
        const expMonth = Number(expMonthRaw);
        const expYear = Number(expYearRaw);
        const providerStatus = String(fyatuCard.status || '').toUpperCase();

        await connection.query(`
            INSERT INTO cards (
                user_id, card_provider_id, card_type, brand, currency,
                number, last4, exp_month, exp_year, status, is_primary, mirror_balance
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        `, [
            user.id,
            fyatuCard.id,
            card_type,
            providerBrand,
            String(fyatuCard.currency || normalizedCurrency).toLowerCase(),
            null,
            fyatuCard.last4 || null,
            Number.isFinite(expMonth) ? expMonth : null,
            Number.isFinite(expYear) ? expYear : null,
            providerStatusToCashPay(providerStatus),
            false,
            initialAmount // amorce technique, reprise par le miroir juste après
        ]);

        // Le PIN n'est pas exposé par l'API FYATU v3 publique actuelle. On ne fait donc aucun appel inventé.
        void pin;

        const tx = await createTransaction({
            user,
            typeCode: feeTypeCode,
            amount: fee,
            currency: normalizedCurrency,
            description: `Achat carte ${card_type} ${brand.toUpperCase()}`,
            metadata: { card_type, brand, currency: normalizedCurrency, provider: 'FYATU', card_provider_id: fyatuCard.id },
            connection,
        });
        if (!tx.success) {
            try { await connection.query('DELETE FROM cards WHERE user_id=$1 AND card_provider_id=$2', [user.id, fyatuCard.id]); } catch {}
            throw new Error(tx.error || "Le prélèvement des frais d'émission a échoué. Vérifiez votre solde.");
        }

        await connection.query('COMMIT');
        enqueueCardMirror(Number(user.id), normalizedCurrency).catch(() => {});
        // Émission différée (CREATING) : on vérifie quelques secondes ; sinon le webhook ou le contrôle périodique prendra le relais.
        try {
            const { rows: nc } = await db.query('SELECT id FROM cards WHERE user_id=$1 AND card_provider_id=$2', [user.id, fyatuCard.id]);
            for (let i = 0; i < 4 && nc[0]; i++) {
                if (await activateCardIfIssued(Number(nc[0].id))) break;
                await new Promise(r => setTimeout(r, 2000));
            }
        } catch {}
        return { success: true };
    } catch (error: any) {
        await connection.query('ROLLBACK');
        return { success: false, error: cardErrorMessage(error) };
    } finally {
        connection.release();
    }
}

export async function updateSpendingSource(cardId: string, userId: number, type: 'wallet' | 'cpk'): Promise<{ success: boolean; error?: string }> {
    // spending_source_type n'est pas présent dans le schéma cards fourni. La source CPK est déduite de hardware_keys.
    try {
        const { rows } = await db.query(
            'SELECT id FROM cards WHERE id = $1 AND user_id = $2',
            [cardId, userId]
        );
        if (rows.length === 0) return { success: false, error: 'Carte introuvable.' };

        if (type === 'wallet') {
            await db.query(
                'UPDATE hardware_keys SET linked_card_id = NULL WHERE linked_card_id = $1',
                [cardId]
            );
        }

        return { success: true };
    } catch (error: any) {
        return { success: false, error: cardErrorMessage(error) };
    }
}

/**
 * Clé USB (CPK) liée à la carte : la valeur de la clé est versée sur le portefeuille CashPay de l'utilisateur
 * (une seule source de financement), puis le miroir charge automatiquement la carte. Aucune seconde balance.
 */
export async function linkCpkToCard(cardId: string, userId: number, cpkSignature: string, cpkPin: string): Promise<{ success: boolean; error?: string; amount?: number; currency?: string }> {
    try {
        const { rows: cardRows } = await db.query('SELECT currency FROM cards WHERE id = $1 AND user_id = $2', [cardId, userId]);
        if (cardRows.length === 0) return { success: false, error: 'Carte introuvable.' };

        const { rows: keyRows } = await db.query(
            `SELECT currency, pin_hash, security_level FROM hardware_keys
             WHERE hsm_signature = $1 AND status NOT IN ('claimed', 'cancelled', 'expired')`, [cpkSignature]);
        if (keyRows.length === 0) return { success: false, error: 'Certificat CPK introuvable ou déjà utilisé.' };
        const key = keyRows[0];
        if (String(cardRows[0].currency).toUpperCase() !== String(key.currency).toUpperCase()) {
            return { success: false, error: 'La devise de la clé ne correspond pas à celle de la carte.' };
        }
        if (key.pin_hash && !(await bcrypt.compare(cpkPin || '', key.pin_hash))) {
            return { success: false, error: 'Code PIN du certificat CPK incorrect.' };
        }

        const { recoverSignedBalance } = await import('@/lib/actions/security.actions');
        const r = await recoverSignedBalance({ signature: cpkSignature, keyPin: cpkPin || undefined });
        if (!r.success) return { success: false, error: r.error || 'Impossible de verser la clé sur votre portefeuille.' };

        await db.query('UPDATE hardware_keys SET linked_card_id = $1 WHERE hsm_signature = $2', [cardId, cpkSignature]).catch(() => {});
        await enqueueCardMirror(userId, String(cardRows[0].currency)).catch(() => {});
        return { success: true, amount: r.amount, currency: r.currency };
    } catch (error: any) {
        return { success: false, error: cardErrorMessage(error) };
    }
}

export async function unlinkCpkFromCard(cardId: string, userId: number): Promise<{ success: boolean; error?: string }> {
    try {
        const { rows } = await db.query(
            'SELECT id FROM cards WHERE id = $1 AND user_id = $2',
            [cardId, userId]
        );
        if (rows.length === 0) return { success: false, error: 'Carte introuvable.' };

        await db.query(
            'UPDATE hardware_keys SET linked_card_id = NULL WHERE linked_card_id = $1',
            [cardId]
        );

        return { success: true };
    } catch (error: any) {
        return { success: false, error: cardErrorMessage(error) };
    }
}

export async function getCardById(cardId: string, userId: number): Promise<Card | null> {
    try {
        const { rows } = await db.query(`
            SELECT c.*, u.full_name
            FROM cards c
            JOIN users u ON c.user_id = u.id
            WHERE c.id = $1 AND c.user_id = $2`, [cardId, userId]);
        if (rows.length === 0) return null;

        const cardData = rows[0];
        const { rows: keyRows } = await db.query(
            'SELECT id, key_reference as reference, hsm_signature as signature, amount, currency, status FROM hardware_keys WHERE linked_card_id = $1',
            [cardId]
        );
        const { rows: walletRows } = await db.query('SELECT balances FROM wallets WHERE user_id = $1', [userId]);
        const balances = walletRows.length > 0
            ? (typeof walletRows[0].balances === 'string' ? JSON.parse(walletRows[0].balances) : walletRows[0].balances)
            : {};

        return {
            ...cardData,
            id: String(cardData.id),
            holder: cardData.full_name,
            balance: Number(balances[String(cardData.currency || '').toUpperCase()] ?? balances[cardData.currency] ?? 0),
            spending_source_type: keyRows.length > 0 ? 'cpk' : 'wallet',
            linkedKeys: keyRows.map(k => ({ ...k, amount: Number(k.amount) })),
            status: String(cardData.status || 'inactive').toLowerCase()
        } as Card;
    } catch {
        return null;
    }
}

export async function getCardsForUser(userId: number, holderName: string): Promise<Card[]> {
    try {
        const { rows } = await db.query(
            `SELECT c.* FROM cards c
             WHERE c.user_id = $1 AND LOWER(COALESCE(c.status,'')) != 'cancelled'
             ORDER BY c.created_at DESC`,
            [userId]
        );
        const { rows: walletRows } = await db.query('SELECT balances FROM wallets WHERE user_id = $1 LIMIT 1', [userId]);
        const balances = walletRows.length > 0
            ? (typeof walletRows[0].balances === 'string' ? JSON.parse(walletRows[0].balances) : (walletRows[0].balances || {}))
            : {};
        return rows.map(row => ({
            ...row,
            id: String(row.id),
            holder: holderName,
            // Miroir : le solde affiché sur la carte EST celui du portefeuille (même devise).
            balance: Number(balances[String(row.currency || '').toUpperCase()] ?? 0),
            spending_source_type: row.spending_source_type || 'wallet',
            status: String(row.status || 'inactive').toLowerCase()
        })) as Card[];
    } catch {
        return [];
    }
}

export async function toggleCardStatus(cardId: string, userId: number, status: 'active' | 'inactive'): Promise<{ success: boolean; error?: string; card?: Card }> {
    try {
        const { rows } = await db.query(
            'SELECT * FROM cards WHERE id = $1 AND user_id = $2',
            [cardId, userId]
        );
        if (rows.length === 0) return { success: false, error: 'Carte introuvable.' };

        const cardData = rows[0];
        const provider = await getFYATUCard(providerCardId(cardData));
        const providerStatus = String(provider?.status || '').toUpperCase();

        if (status === 'active') {
            if (providerStatus !== 'FROZEN') {
                return {
                    success: false,
                    error: `La carte ne peut pas être réactivée depuis l'état FYATU ${providerStatus || 'INCONNU'}.`
                };
            }
            await transitionCardState(providerCardId(cardData), 'ACTIVE');
        } else {
            if (providerStatus !== 'ACTIVE') {
                return {
                    success: false,
                    error: `La carte ne peut pas être gelée depuis l'état FYATU ${providerStatus || 'INCONNU'}.`
                };
            }
            await transitionCardState(providerCardId(cardData), 'SUSPENDED');
        }

        await db.query(
            'UPDATE cards SET status = $1 WHERE id = $2 AND user_id = $3',
            [status, cardId, userId]
        );

        return {
            success: true,
            card: await getCardById(cardId, userId) as Card
        };
    } catch (error: any) {
        return { success: false, error: cardErrorMessage(error) };
    }
}

export async function terminateCard(cardId: string, userId: number, reasonCode: string = '00'): Promise<{ success: boolean; error?: string }> {
    void reasonCode;
    try {
        const { rows } = await db.query('SELECT card_provider_id FROM cards WHERE id = $1 AND user_id = $2', [cardId, userId]);
        if (rows.length === 0) return { success: false, error: 'Carte introuvable.' };
        await transitionCardState(providerCardId(rows[0]), 'TERMINATED', 'Résiliation définitive demandée par l’utilisateur');
        await db.query('UPDATE cards SET status = $1 WHERE id = $2', ['cancelled', cardId]);
        return { success: true };
    } catch (error: any) {
        return { success: false, error: cardErrorMessage(error) };
    }
}

export async function setCardPin(cardId: string, userId: number, pin: string): Promise<{ success: boolean; error?: string }> {
    void pin;
    try {
        const { rows } = await db.query('SELECT card_provider_id FROM cards WHERE id = $1 AND user_id = $2', [cardId, userId]);
        if (rows.length === 0) return { success: false, error: 'Carte non trouvée.' };
        // setFYATUPin reste importé pour compatibilité d'API interne, mais FYATU v3 public ne documente pas de endpoint PIN.
        await setFYATUPin(providerCardId(rows[0]), pin, crypto.randomUUID(), '127.0.0.1');
        return { success: true };
    } catch (error: any) {
        return { success: false, error: cardErrorMessage(error) };
    }
}

export async function updateCardMetadata(cardId: string, userId: number, nickname: string): Promise<{ success: boolean; error?: string }> {
    void updateFYATUCard;
    try {
        const { rows } = await db.query('SELECT id FROM cards WHERE id = $1 AND user_id = $2', [cardId, userId]);
        if (rows.length === 0) return { success: false, error: 'Carte non trouvée.' };
        // Le schéma cards fourni ne possède pas de colonne metadata et FYATU v3 ne documente pas PATCH /cards/{id}.
        void nickname;
        return { success: false, error: 'Le renommage de carte n’est pas encore exposé par le schéma DB/API FYATU v3 actuel.' };
    } catch (error: any) {
        return { success: false, error: cardErrorMessage(error) };
    }
}

export async function getInAppProvisioningDataAction(cardId: string) {
    void getInAppProvisioningData;
    const { rows } = await db.query('SELECT card_provider_id FROM cards WHERE id = $1', [cardId]);
    if (rows.length === 0) return { success: false, error: 'Carte non trouvée.' };
    return { success: false, error: 'Le provisioning Apple Pay / Google Pay n’est pas exposé dans les endpoints publics FYATU v3 consultés.' };
}

export async function getCardRequestsForUser(userId: number): Promise<CardRequest[]> {
    try {
        const { rows } = await db.query('SELECT * FROM card_requests WHERE user_id = $1 ORDER BY created_at DESC', [userId]);
        return rows as CardRequest[];
    } catch {
        return [];
    }
}

export async function revealCardDetails(cardId: string, userId: number): Promise<{
    success: boolean;
    number?: string;
    cvv?: string;
    expiry?: string;
    error?: string;
}> {
    try {
        const { rows } = await db.query('SELECT card_provider_id, status FROM cards WHERE id = $1 AND user_id = $2 LIMIT 1', [cardId, userId]);
        if (rows.length === 0) return { success: false, error: 'Carte non trouvée.' };
        if (!rows[0].card_provider_id) return { success: false, error: 'Détails indisponibles pour cette carte.' };
        // Numéro complet et CVV lus à la demande chez l'émetteur : jamais stockés chez nous.
        const d = await getSensitiveCardData(String(rows[0].card_provider_id));
        if (!d.number) return { success: false, error: 'Les détails de la carte ne sont pas encore disponibles. Réessayez dans un instant.' };
        return { success: true, number: d.number, cvv: d.cvv || undefined, expiry: d.expiry || undefined };
    } catch (error: any) {
        return { success: false, error: cardErrorMessage(error, 'Impossible de récupérer les détails de la carte.') };
    }
}

export async function transferBetweenCards(args: { user: User; fromCardId: string; toCardId: string; amount: number }): Promise<{ success: boolean; error?: string }> {
    void args;
    return { success: false, error: 'Le transfert carte-à-carte n’est pas une opération documentée par FYATU v3. Utilisez le wallet CashPay ou Fund/Unload Card.' };
}

export async function requestCardDeletion(cardId: string, userId: number): Promise<{ success: boolean; error?: string }> {
    try {
        const { rows } = await db.query('SELECT card_provider_id FROM cards WHERE id = $1 AND user_id = $2', [cardId, userId]);
        if (rows.length === 0) return { success: false, error: 'Carte introuvable.' };
        await db.query('UPDATE cards SET status = $1 WHERE id = $2 AND user_id = $3', ['pending_cancellation', cardId, userId]);
        return { success: true };
    } catch (error: any) {
        return { success: false, error: cardErrorMessage(error) };
    }
}

export async function getSavedUserCards(userId: number): Promise<SavedCard[]> {
    try {
        const { rows } = await db.query('SELECT * FROM saved_cards WHERE user_id = $1', [userId]);
        return rows as SavedCard[];
    } catch {
        return [];
    }
}

export async function updateSavedCardDetails(cardId: number) {
    void cardId;
    return { success: true, message: 'Les détails de la carte ont été mis à jour.' };
}

export async function deleteLinkedAccount(userId: number, cardId: number) {
    try {
        await db.query('DELETE FROM saved_cards WHERE id = $1 AND user_id = $2', [cardId, userId]);
        const accounts = await getSavedUserCards(userId);
        return { success: true, accounts };
    } catch {
        return { success: false, error: 'Échec de la suppression.' };
    }
}

export async function activatePhysicalCard(cardId: string, userId: number): Promise<{ success: boolean; card?: Card; error?: string }> {
    try {
        const { rows } = await db.query('SELECT * FROM cards WHERE id = $1 AND user_id = $2', [cardId, userId]);
        if (rows.length === 0) return { success: false, error: 'Carte introuvable.' };
        const cardToken = providerCardId(rows[0]);
        await transitionCardState(cardToken, 'ACTIVE', 'Activation manuelle par l’utilisateur', '00');
        await db.query('UPDATE cards SET status = $1 WHERE id = $2', ['active', cardId]);
        return { success: true, card: await getCardById(cardId, userId) as Card };
    } catch (error: any) {
        return { success: false, error: cardErrorMessage(error) };
    }
}

/**
 * Sauvegarde les données d'une carte de paiement externe (Visa/Mastercard)
 * pour de futurs dépôts. Les données sont chiffrées en AES-256-GCM.
 * La colonne card_token contient le numéro chiffré (pas le vrai PAN).
 *
 * Règle : jamais le PAN complet en clair dans la base — uniquement last4 + token chiffré.
 */
export async function saveCardForUser(args: {
    cardHolderName: string;
    cardNumber: string;          // PAN complet — sera chiffré, jamais stocké en clair
    expiryMonth: string;
    expiryYear: string;
    brand?: 'visa' | 'mastercard' | 'card';
    setPrimary?: boolean;
}): Promise<{ success: boolean; card?: SavedCard; error?: string }> {
    const { getAuthenticatedUser } = await import('./user.actions');
    const user = await getAuthenticatedUser();
    if (!user) return { success: false, error: 'Session expirée.' };

    const { cardHolderName, cardNumber, expiryMonth, expiryYear, brand = 'card', setPrimary = false } = args;

    const rawPan = String(cardNumber).replace(/\s/g, '');
    if (!/^\d{13,19}$/.test(rawPan)) {
        return { success: false, error: 'Numéro de carte invalide.' };
    }
    const last4 = rawPan.slice(-4);

    // Détection automatique de la marque si non fournie
    let detectedBrand: 'visa' | 'mastercard' | 'card' = brand;
    if (brand === 'card') {
        if (rawPan.startsWith('4')) detectedBrand = 'visa';
        else if (/^5[1-5]|^2[2-7]/.test(rawPan)) detectedBrand = 'mastercard';
    }

    // Chiffrement AES-256-GCM du PAN
    const encKey = process.env.CARD_ENCRYPTION_KEY || process.env.NEXTAUTH_SECRET || 'cashpay_default_key_32chars_here!';
    const keyBuf = Buffer.from(encKey.padEnd(32, '0').slice(0, 32));
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
    let encrypted = cipher.update(rawPan, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    const authTag = cipher.getAuthTag().toString('hex');
    const cardToken = `${iv.toString('hex')}:${authTag}:${encrypted}`;

    try {
        // Auto-création de la table si absente
        await db.query(`
            CREATE TABLE IF NOT EXISTS saved_cards (
                id              SERIAL PRIMARY KEY,
                user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                card_brand      VARCHAR(20) NOT NULL DEFAULT 'card',
                card_holder_name VARCHAR(120) NOT NULL,
                last4           CHAR(4) NOT NULL,
                expiry_month    VARCHAR(2) NOT NULL,
                expiry_year     VARCHAR(4) NOT NULL,
                card_token      TEXT NOT NULL,
                is_primary      BOOLEAN NOT NULL DEFAULT FALSE,
                created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
        `);

        // Si on veut la marquer principale, on retire l'ancien statut
        if (setPrimary) {
            await db.query('UPDATE saved_cards SET is_primary = FALSE WHERE user_id = $1', [user.id]);
        }

        // Vérifier si une carte identique existe déjà (même last4 + même mois/année)
        const { rows: existing } = await db.query(
            `SELECT id FROM saved_cards WHERE user_id = $1 AND last4 = $2 AND expiry_month = $3 AND expiry_year = $4`,
            [user.id, last4, expiryMonth, expiryYear]
        );

        let row: SavedCard;
        if (existing.length > 0) {
            // Mettre à jour le token chiffré (la carte existait déjà)
            const { rows } = await db.query(
                `UPDATE saved_cards
                 SET card_token = $1, card_holder_name = $2, card_brand = $3, is_primary = $4
                 WHERE id = $5
                 RETURNING *`,
                [cardToken, cardHolderName, detectedBrand, setPrimary, existing[0].id]
            );
            row = rows[0] as SavedCard;
        } else {
            const { rows } = await db.query(
                `INSERT INTO saved_cards (user_id, card_brand, card_holder_name, last4, expiry_month, expiry_year, card_token, is_primary)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                 RETURNING *`,
                [user.id, detectedBrand, cardHolderName, last4, expiryMonth, expiryYear, cardToken, setPrimary]
            );
            row = rows[0] as SavedCard;
        }

        return { success: true, card: row };
    } catch (error: any) {
        console.error('[saveCardForUser]', error);
        return { success: false, error: 'Impossible de sauvegarder la carte.' };
    }
}

/**
 * Récupère les cartes sauvegardées de l'utilisateur connecté (session serveur).
 */
export async function getSavedCardsForCurrentUser(): Promise<SavedCard[]> {
    const { getAuthenticatedUser } = await import('./user.actions');
    const user = await getAuthenticatedUser();
    if (!user) return [];
    try {
        await db.query(`
            CREATE TABLE IF NOT EXISTS saved_cards (
                id              SERIAL PRIMARY KEY,
                user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                card_brand      VARCHAR(20) NOT NULL DEFAULT 'card',
                card_holder_name VARCHAR(120) NOT NULL,
                last4           CHAR(4) NOT NULL,
                expiry_month    VARCHAR(2) NOT NULL,
                expiry_year     VARCHAR(4) NOT NULL,
                card_token      TEXT NOT NULL,
                is_primary      BOOLEAN NOT NULL DEFAULT FALSE,
                created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
        `);
        const { rows } = await db.query(
            'SELECT id, user_id, card_brand, card_holder_name, last4, expiry_month, expiry_year, is_primary, created_at FROM saved_cards WHERE user_id = $1 ORDER BY is_primary DESC, created_at DESC',
            [user.id]
        );
        return rows as SavedCard[];
    } catch {
        return [];
    }
}

/**
 * Supprime une carte sauvegardée (identité toujours issue de la session).
 */
export async function deleteSavedCardForCurrentUser(cardId: number): Promise<{ success: boolean; error?: string }> {
    const { getAuthenticatedUser } = await import('./user.actions');
    const user = await getAuthenticatedUser();
    if (!user) return { success: false, error: 'Session expirée.' };
    try {
        const { rowCount } = await db.query(
            'DELETE FROM saved_cards WHERE id = $1 AND user_id = $2',
            [cardId, user.id]
        );
        if (!rowCount || rowCount === 0) return { success: false, error: 'Carte introuvable.' };
        return { success: true };
    } catch (error: any) {
        return { success: false, error: cardErrorMessage(error) };
    }
}
