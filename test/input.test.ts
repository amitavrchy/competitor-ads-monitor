import { describe, expect, it } from 'vitest';
import { InputError, parseInput } from '../src/input.js';
import { googleTransparencyAdapter } from '../src/sources/google-transparency.js';
import { linkedinAdLibraryAdapter } from '../src/sources/linkedin-ad-library.js';
import { stateRecordKey } from '../src/state.js';

describe('parseInput', () => {
    it('applies defaults', () => {
        const i = parseInput({ targets: ['acme.com', 'acme.com'] }, {});
        expect(i.targets).toEqual(['acme.com']);
        expect(i.sources).toEqual(['google', 'linkedin']);
        expect(i.onlyNew).toBe(true);
        expect(i.mockMode).toBe(false);
    });
    it('rejects bad input', () => {
        expect(() => parseInput({}, {})).toThrow(InputError);
        expect(() => parseInput({ targets: ['a'], sources: ['meta'] }, {})).toThrow(/Unknown source/);
        expect(() => parseInput({ targets: ['a'], slackWebhookUrl: 'nope' }, {})).toThrow(/slackWebhookUrl/);
    });
    it('honours CAM_MOCK_MODE env', () => {
        expect(parseInput({ targets: ['a'] }, { CAM_MOCK_MODE: '1' }).mockMode).toBe(true);
    });
});

describe('source URL builders', () => {
    it('google: domain search with region', () => {
        expect(googleTransparencyAdapter.buildSearchUrl('https://www.Acme.com/x', 'us')).toBe('https://adstransparency.google.com/?region=US&domain=acme.com');
    });
    it('linkedin: account owner search', () => {
        expect(linkedinAdLibraryAdapter.buildSearchUrl('Acme Inc', 'de')).toBe('https://www.linkedin.com/ad-library/search?accountOwner=Acme+Inc&countries=DE');
    });
});

describe('stateRecordKey', () => {
    it('sanitizes keys for the KV store', () => {
        expect(stateRecordKey('client a/b')).toBe('STATE-client_a_b');
    });
});
