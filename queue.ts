// What plays next. A card's `context` names the queue it was started from,
// and the host hands it back with every `resolveNext`, so one context carries
// a whole listening session:
//
//   l:<browseId>         the tracks of a page, in order (an album, a playlist, a chart)
//   s:<browseId>:<seed>  the same, shuffled (the seed keeps the order stable)
//   m:<playlistId>       a mix YouTube Music generates (RD…), endless
//   r:<videoId>          a radio started from one track, endless
//
// When a list runs out, playback carries on with a radio of the last track,
// as YouTube Music's autoplay does. Fetching is injected so this is tested
// without the network.
import type { Item } from './parse';

export type QueueSource = {
	/** The playable tracks of a page, every page of them. */
	pageTracks(browseId: string): Promise<Item[]>;
	/** A mix or radio queue, starting at a video when given. */
	mix(playlistId: string, videoId?: string): Promise<Item[]>;
};

export type Context =
	| { kind: 'list'; browseId: string }
	| { kind: 'shuffle'; browseId: string; seed: number }
	| { kind: 'mix'; playlistId: string }
	| { kind: 'radio'; videoId: string };

const VIDEO_ID = /^[\w-]{11}$/;

export function encodeContext(context: Context): string {
	switch (context.kind) {
		case 'list':
			return `l:${context.browseId}`;
		case 'shuffle':
			return `s:${context.browseId}:${context.seed}`;
		case 'mix':
			return `m:${context.playlistId}`;
		case 'radio':
			return `r:${context.videoId}`;
	}
}

export function decodeContext(value: string | undefined): Context | undefined {
	if (!value) return undefined;
	const sep = value.indexOf(':');
	const tag = value.slice(0, sep);
	const rest = value.slice(sep + 1);
	if (sep < 0 || !rest) return undefined;
	if (tag === 'l') return { kind: 'list', browseId: rest };
	if (tag === 'm') return { kind: 'mix', playlistId: rest };
	if (tag === 'r') return VIDEO_ID.test(rest) ? { kind: 'radio', videoId: rest } : undefined;
	if (tag === 's') {
		const at = rest.lastIndexOf(':');
		const seed = Number(rest.slice(at + 1));
		return at > 0 && Number.isInteger(seed)
			? { kind: 'shuffle', browseId: rest.slice(0, at), seed }
			: undefined;
	}
	return undefined;
}

/** The browse id of a playlist id, the form the list context stores. */
export function playlistBrowseId(playlistId: string): string {
	return playlistId.startsWith('VL') ? playlistId : `VL${playlistId}`;
}

/** The queue a card in a list plays through: the list, or a radio for a lone track. */
export function contextFor(item: Pick<Item, 'id' | 'playlistId'>, listBrowseId?: string): string {
	if (listBrowseId) return encodeContext({ kind: 'list', browseId: listBrowseId });
	if (item.playlistId?.startsWith('RD'))
		return encodeContext({ kind: 'mix', playlistId: item.playlistId });
	if (item.playlistId)
		return encodeContext({ kind: 'list', browseId: playlistBrowseId(item.playlistId) });
	return encodeContext({ kind: 'radio', videoId: item.id });
}

// A small deterministic generator (mulberry32), so a shuffle context always
// means the same order however often its queue is fetched again.
function random(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

export function shuffled<T>(items: T[], seed: number): T[] {
	const next = random(seed);
	const out = [...items];
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(next() * (i + 1));
		[out[i], out[j]] = [out[j], out[i]];
	}
	return out;
}

const CACHE_MS = 30 * 60_000;
// How many tracks a session remembers to keep a radio from repeating itself.
const RECENT_LIMIT = 200;

export class Queues {
	private lists = new Map<string, { at: number; items: Promise<Item[]> }>();
	// Tracks already played per context, newest last.
	private played = new Map<string, string[]>();

	constructor(private source: QueueSource) {}

	private cached(key: string, load: () => Promise<Item[]>): Promise<Item[]> {
		const hit = this.lists.get(key);
		if (hit && Date.now() - hit.at < CACHE_MS) return hit.items;
		const items = load();
		this.lists.set(key, { at: Date.now(), items });
		// A failed fetch is not kept, the next call tries again.
		items.catch(() => this.lists.delete(key));
		return items;
	}

	private listTracks(browseId: string): Promise<Item[]> {
		return this.cached(`l:${browseId}`, () => this.source.pageTracks(browseId));
	}

	private mixTracks(playlistId: string, videoId?: string): Promise<Item[]> {
		return this.cached(`m:${playlistId}:${videoId ?? ''}`, () =>
			this.source.mix(playlistId, videoId)
		);
	}

	/** The ordered tracks a context plays, as far as they are known. */
	async tracks(context: Context): Promise<Item[]> {
		switch (context.kind) {
			case 'list':
				return this.listTracks(context.browseId);
			case 'shuffle':
				return shuffled(await this.listTracks(context.browseId), context.seed);
			case 'mix':
				return this.mixTracks(context.playlistId);
			case 'radio':
				return this.mixTracks(`RDAMVM${context.videoId}`, context.videoId);
		}
	}

	private remember(contextKey: string, videoId: string): string[] {
		const played = this.played.get(contextKey) ?? [];
		if (played.at(-1) !== videoId) played.push(videoId);
		if (played.length > RECENT_LIMIT) played.splice(0, played.length - RECENT_LIMIT);
		this.played.set(contextKey, played);
		return played;
	}

	// The first track of a radio seeded with `videoId` that wasn't played yet.
	private async radioAfter(videoId: string, played: string[]): Promise<string | undefined> {
		const radio = await this.mixTracks(`RDAMVM${videoId}`, videoId);
		return radio.find((item) => item.id !== videoId && !played.includes(item.id))?.id;
	}

	/** The video to play after `videoId` in `contextValue`, if any. */
	async next(videoId: string, contextValue: string | undefined): Promise<string | undefined> {
		const context = decodeContext(contextValue);
		if (!context || !contextValue) return undefined;
		const played = this.remember(contextValue, videoId);
		const items = await this.tracks(context);
		const index = items.findIndex((item) => item.id === videoId);
		if (context.kind === 'list' || context.kind === 'shuffle') {
			// A list plays in its order, again from the top when started again.
			// A track not in it is past its end, already on the radio below.
			if (index >= 0 && index + 1 < items.length) return items[index + 1].id;
			return this.radioAfter(videoId, played);
		}
		const after = (index >= 0 ? items.slice(index + 1) : items).find(
			(item) => !played.includes(item.id)
		);
		if (after) return after.id;
		if (context.kind === 'mix') {
			// A mix pages on from the last track it reached.
			const more = await this.mixTracks(context.playlistId, videoId);
			const fresh = more.find((item) => item.id !== videoId && !played.includes(item.id));
			if (fresh) return fresh.id;
		}
		// The list is over, or the radio ran dry: carry on with a radio of this track.
		return this.radioAfter(videoId, played);
	}
}
