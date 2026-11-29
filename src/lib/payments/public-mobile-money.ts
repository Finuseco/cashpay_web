export function isMobileMoneyReference(reference: string) {
    return /^(?:CP-MM|WONYA)-(C2B|B2C)-/.test(reference);
}

export function publicPaymentReference(reference: string) {
    return reference.replace(/^WONYA-(?=C2B-|B2C-)/, 'CP-MM-');
}

export function legacyPaymentReference(reference: string) {
    return reference.replace(/^CP-MM-(?=C2B-|B2C-)/, 'WONYA-');
}

export function publicPaymentMetadata(metadata: Record<string, unknown> | null) {
    const privateGateway = [metadata?.channel, metadata?.provider].some(value =>
        typeof value === 'string' && ['wonya', 'maxicash'].includes(value.toLowerCase())
    );
    if (!privateGateway) return metadata;
    return {
        ...(typeof metadata.method === 'string' && { method: metadata.method }),
        ...(typeof metadata.operator === 'string' && metadata.operator !== 'wonya' && { operator: metadata.operator }),
    };
}

export function displayPaymentReference(reference: string) {
    return reference.replace(/^(?:CP-MM|WONYA)-(?:C2B|B2C)-/, 'CP-MM-');
}
