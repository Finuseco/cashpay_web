export function isRdc(country: string | null | undefined) {
    const code = country?.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toUpperCase().trim().replace(/[^A-Z]/g, '');
    return code != null && ['CD', 'COD', 'RDC', 'CONGOKINSHASA', 'REPUBLIQUEDEMOCRATIQUEDUCONGO', 'DEMOCRATICREPUBLICOFTHECONGO', 'CONGODEMOCRATICREPUBLICOFTHE'].includes(code);
}
