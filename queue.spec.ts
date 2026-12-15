import { describe, expect, it } from 'vitest';
import type { Item } from './parse';
import {
	contextFor,
	decodeContext,
	encodeContext,
	Queues,
	shuffled,
	type QueueSource
} from './queue';

const song = (id: string): Item => ({ kind: 'song', id, title: id, subtitle: '' });
// Video ids are 11 characters; these spell out where they come from.
const ALBUM = ['album000001', 'album000002', 'album000003'].map(song);
const radioOf = (seed: string) => [seed, 'radio000001', 'radio000002', 'radio000003'].map(song);

function source(overrides: Partial<QueueSource> = {}) {
	const calls: string[] = [];
	const queues = new Queues({
		pageTracks: async (browseId) => {
			calls.push(`page ${browseId}`);
			return ALBUM;
		},
		mix: async (playlistId, videoId) => {
			calls.push(`mix ${playlistId} ${videoId ?? ''}`.trim());
			return radioOf(videoId ?? 'mixseed0001');
		},
		...overrides
	});
	return { queues, calls };
}

describe('contexts', () => {
	it('round-trips every kind', () => {
		for (const context of [
			{ kind: 'list', browseId: 'VLPL123' },
			{ kind: 'shuffle', browseId: 'MPREb_x', seed: 42 },
			{ kind: 'mix', playlistId: 'RDEM1' },
			{ kind: 'radio', videoId: 'abcdefghijk' }
		] as const) {
			expect(decodeContext(encodeContext(context))).toEqual(context);
		}
	});

	it('refuses what it did not write', () => {
		expect(decodeContext(undefined)).toBeUndefined();
		expect(decodeContext('x:y')).toBeUndefined();
		expect(decodeContext('r:not-a-video-id')).toBeUndefined();
		expect(decodeContext('s:VLPL:notanumber')).toBeUndefined();
	});

	it('plays a card through its list, or starts a radio for a lone track', () => {
		expect(contextFor({ id: 'abcdefghijk' }, 'MPREb_x')).toBe('l:MPREb_x');
		expect(contextFor({ id: 'abcdefghijk', playlistId: 'OLAK5uy_1' })).toBe('l:VLOLAK5uy_1');
		expect(contextFor({ id: 'abcdefghijk', playlistId: 'RDCLAK5uy_1' })).toBe('m:RDCLAK5uy_1');
		expect(contextFor({ id: 'abcdefghijk' })).toBe('r:abcdefghijk');
	});
});

describe('shuffled', () => {
	it('is a stable permutation for a seed', () => {
		const items = Array.from({ length: 20 }, (_, i) => i);
		const a = shuffled(items, 7);
		expect(a).toEqual(shuffled(items, 7));
		expect([...a].sort((x, y) => x - y)).toEqual(items);
		expect(a).not.toEqual(items);
	});
});

describe('Queues.next', () => {
	it('walks a list in order, then carries on with a radio of its last track', async () => {
		const { queues } = source();
		expect(await queues.next('album000001', 'l:MPREb_x')).toBe('album000002');
		expect(await queues.next('album000002', 'l:MPREb_x')).toBe('album000003');
		expect(await queues.next('album000003', 'l:MPREb_x')).toBe('radio000001');
		// Past the end the list's context stays, and the radio goes on.
		expect(await queues.next('radio000001', 'l:MPREb_x')).toBe('radio000002');
	});

	it('fetches a list once for the whole session', async () => {
		const { queues, calls } = source();
		await queues.next('album000001', 'l:MPREb_x');
		await queues.next('album000002', 'l:MPREb_x');
		expect(calls).toEqual(['page MPREb_x']);
	});

	it('plays a list again from the top when it is started again', async () => {
		const { queues } = source();
		for (const id of ['album000001', 'album000002']) await queues.next(id, 'l:MPREb_x');
		expect(await queues.next('album000001', 'l:MPREb_x')).toBe('album000002');
	});

	it('follows the shuffled order of a shuffle context', async () => {
		const { queues } = source();
		const order = shuffled(ALBUM, 3).map((item) => item.id);
		expect(await queues.next(order[0], 's:MPREb_x:3')).toBe(order[1]);
	});

	it('never repeats a track within a radio', async () => {
		const { queues } = source({
			// Every radio YouTube Music answers with starts at its seed and comes back around.
			mix: async (_playlistId, videoId) => [videoId ?? 'x', 'radio000001', 'radio000002'].map(song)
		});
		const played = ['seed0000001'];
		for (let i = 0; i < 2; i++) {
			const next = await queues.next(played.at(-1)!, 'r:seed0000001');
			expect(next).toBeDefined();
			expect(played).not.toContain(next);
			played.push(next!);
		}
	});

	it('pages a mix on from the track it reached', async () => {
		const { queues, calls } = source({
			mix: async (playlistId, videoId) =>
				(videoId ? ['mix00000002', 'mix00000003'] : ['mix00000001', 'mix00000002']).map(song)
		});
		expect(await queues.next('mix00000001', 'm:RDEM1')).toBe('mix00000002');
		expect(await queues.next('mix00000002', 'm:RDEM1')).toBe('mix00000003');
	});

	it('answers nothing without a context and fetches again after a failure', async () => {
		let fail = true;
		const { queues } = source({
			pageTracks: async () => {
				if (fail) throw new Error('offline');
				return ALBUM;
			}
		});
		expect(await queues.next('album000001', undefined)).toBeUndefined();
		await expect(queues.next('album000001', 'l:MPREb_x')).rejects.toThrow('offline');
		fail = false;
		expect(await queues.next('album000001', 'l:MPREb_x')).toBe('album000002');
	});
});
