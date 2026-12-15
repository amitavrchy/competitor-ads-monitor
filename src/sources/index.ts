import type { SourceName } from '../types.js';
import { googleTransparencyAdapter } from './google-transparency.js';
import { linkedinAdLibraryAdapter } from './linkedin-ad-library.js';
import type { SourceAdapter } from './types.js';

export const adapters: Record<SourceName, SourceAdapter> = {
    google: googleTransparencyAdapter,
    linkedin: linkedinAdLibraryAdapter,
};

export function getAdapter(name: SourceName): SourceAdapter {
    return adapters[name];
}

export type { SourceAdapter, FetchAdsOptions } from './types.js';
