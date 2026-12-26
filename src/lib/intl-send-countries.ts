// Les pays de destination viennent de la base du serveur (table countries_list) : voir getSendCountries() dans intl-send.ts.

export const INTL_SEND_PROVIDERS = [
  { code: 'western_union', name: 'Western Union' },
  { code: 'moneygram', name: 'MoneyGram' },
  { code: 'ria', name: 'RIA' },
];

export const INTL_SEND_CURRENCIES = ['USD', 'EUR'];
