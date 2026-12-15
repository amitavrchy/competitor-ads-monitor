import { createHash } from 'node:crypto';

export function sha256(input: string): string {
    return createHash('sha256').update(input, 'utf8').digest('hex');
}

/** Collapse whitespace and trim, so cosmetic changes don't flip hashes. */
export function normalizeText(input: string | undefined | null): string {
    return (input ?? '').replace(/\s+/g, ' ').trim();
}
