import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { getLoanOffer, getLoanQuote } from '@/lib/actions/loan.actions';

import { allowedCurrenciesForCountry } from '@/lib/currency-policy';

export async function GET(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser();
    const ALLOWED_LOAN_CURRENCIES = allowedCurrenciesForCountry(user?.country);

    if (!user) {
      return NextResponse.json(
        { success: false, error: 'Authentification requise.' },
        { status: 401 }
      );
    }

    const requestedCurrency = String(
      request.nextUrl.searchParams.get('currency') || 'USD'
    ).trim().toUpperCase();

    if (!ALLOWED_LOAN_CURRENCIES.includes(requestedCurrency)) {
      return NextResponse.json(
        {
          success: false,
          error: 'Devise non autorisée pour LoanMe.',
          allowedCurrencies: ALLOWED_LOAN_CURRENCIES,
        },
        { status: 400 }
      );
    }

    if(request.nextUrl.searchParams.has('amount')){
      const quote=await getLoanQuote(user.id,requestedCurrency,Number(request.nextUrl.searchParams.get('amount')),Number(request.nextUrl.searchParams.get('durationMonths')));
      return NextResponse.json({success:true,quote},{headers:{'Cache-Control':'private, no-store'}});
    }
    const offer = await getLoanOffer(user.id, requestedCurrency);

    return NextResponse.json({
      success: true,
      allowedCurrencies: ALLOWED_LOAN_CURRENCIES,
      offer,
    });
  } catch (error: any) {
    console.error('Loans offer API error:', error);

    return NextResponse.json(
      {
        success: false,
        error: error?.message || 'Impossible de récupérer l’offre de prêt.',
      },
      { status: 500 }
    );
  }
}
