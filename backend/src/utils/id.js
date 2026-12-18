import crypto from 'node:crypto';
/**
 * Generate a collision-resistant human-readable reference number:
 * e.g. PO-20261218-A3F91C (16.7M combinations per prefix per day).
 */
export function makeRefNumber(prefix, includeDate = true) {
    const token = crypto.randomBytes(3).toString('hex').toUpperCase();
    if (!includeDate) {
        return `${prefix}-${token}`;
    }
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    return `${prefix}-${stamp}-${token}`;
}
