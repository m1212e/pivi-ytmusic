import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { appManifestSchema } from '@pivi/sdk/manifest';

// The manifest ships as an image label and the host refuses an image whose
// label doesn't validate, so a typo here is an uninstallable app.
describe('the YouTube Music app manifest', () => {
	const manifest = appManifestSchema.parse(JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8')));

	it('validates against the schema the host uses', () => {
		expect(manifest.id).toBe('ytmusic');
	});

	it('declares what the app actually does', () => {
		expect(manifest.features).toEqual(['dashboard', 'screen', 'playback']);
		expect(manifest.entryScreenId).toBe('browse');
	});

	it('lists every host the app contacts', () => {
		expect(manifest.network?.domains).toEqual(
			expect.arrayContaining(['music.youtube.com', 'www.youtube.com', '*.googlevideo.com'])
		);
	});
});
