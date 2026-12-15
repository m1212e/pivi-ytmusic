// The shared YouTube Music session: InnerTube's music API (the WEB_REMIX
// client music.youtube.com itself uses), reached through youtubei.js, which
// handles the visitor session and the client context. This is youtubei.js
// rather than a Data API so no key or account is needed, the same
// unofficial-but-public path pivi's YouTube app takes.
//
// Responses are read by parse.ts from the raw JSON, not by youtubei.js's
// parser classes (see the comment at the top of parse.ts).
//
// The session is created on activation, not at module load: a top level
// await on YouTube being reachable would keep the app from ever saying
// `ready` while offline, and the host would kill it.
import { Innertube, UniversalCache } from 'youtubei.js';
import {
	dig,
	parseBrowse,
	parseBrowseContinuation,
	parseQueue,
	parseSearch,
	parseSearchContinuation,
	parseSuggestions,
	type BrowseTarget,
	type Item,
	type Page,
	type SearchResults
} from './parse';

let session: Innertube | undefined;

// Requests the library makes itself get a deadline, since none of them has
// one and a stalled connection would hang whatever waits for it.
const REQUEST_TIMEOUT_MS = 20_000;
const fetchWithTimeout: typeof fetch = (input, init) =>
	fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS) });

// The host's language and country, from its locale (`de-DE`): YouTube Music
// answers in the language, and its charts, new releases and moods are the
// country's. Without a region in the tag YouTube picks one itself.
let language: string | undefined;
let region: string | undefined;

/** Sets the language and country; true when they changed and a new session is needed. */
export function setLocale(tag: string): boolean {
	let next: { language?: string; region?: string } = {};
	try {
		const locale = new Intl.Locale(tag);
		next = { language: locale.language, region: locale.region };
	} catch {
		// An unparsable tag keeps YouTube's own defaults.
	}
	const changed = next.language !== language || next.region !== region;
	language = next.language;
	region = next.region;
	return changed;
}

export function hasSession(): boolean {
	return !!session;
}

/** Creates the session, tried a few times since the network may still be coming up. */
export async function loadSession(): Promise<void> {
	let lastError: unknown;
	for (let attempt = 0; attempt < 3; attempt++) {
		if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 2_000 * attempt));
		try {
			session = await Innertube.create({
				...(language ? { lang: language } : {}),
				...(region ? { location: region } : {}),
				cache: new UniversalCache(false),
				enable_session_cache: false,
				// Nothing here plays through the session (yt-dlp does, see
				// stream.ts), so the player script, which costs most of the
				// sandbox's memory to parse, never comes along.
				retrieve_player: false,
				fetch: fetchWithTimeout
			});
			return;
		} catch (err) {
			lastError = err;
		}
	}
	throw lastError;
}

async function call(endpoint: string, body: Record<string, unknown>): Promise<unknown> {
	if (!session) throw new Error('YouTube Music is not connected yet');
	const response = await session.actions.execute(endpoint, { ...body, client: 'YTMUSIC' });
	if (!response.success) throw new Error(`${endpoint} answered ${response.status_code}`);
	return response.data;
}

// Some browse ids answer with a redirect to another one (an old artist id to
// the channel it moved to).
function redirectOf(data: unknown): BrowseTarget | undefined {
	const actions = dig(data, 'onResponseReceivedActions');
	if (!Array.isArray(actions)) return undefined;
	for (const action of actions) {
		const browse = dig(action, 'navigateAction', 'endpoint', 'browseEndpoint') as
			| { browseId?: unknown; params?: unknown }
			| undefined;
		if (typeof browse?.browseId === 'string') {
			return {
				browseId: browse.browseId,
				params: typeof browse.params === 'string' ? browse.params : undefined
			};
		}
	}
	return undefined;
}

export async function browse(target: BrowseTarget): Promise<Page> {
	let data = await call('/browse', { browseId: target.browseId, params: target.params });
	const redirect = redirectOf(data);
	if (redirect && !dig(data, 'contents')) {
		data = await call('/browse', { browseId: redirect.browseId, params: redirect.params });
	}
	return parseBrowse(data);
}

export async function browseMore(continuation: string) {
	return parseBrowseContinuation(await call('/browse', { continuation }));
}

export async function search(query: string, params?: string): Promise<SearchResults> {
	return parseSearch(await call('/search', { query, params }));
}

export async function searchMore(continuation: string) {
	return parseSearchContinuation(await call('/search', { continuation }));
}

export async function suggestions(input: string): Promise<string[]> {
	return parseSuggestions(await call('/music/get_search_suggestions', { input }));
}

/**
 * The queue YouTube Music would play: the list `playlistId` names, or a
 * radio when it is a mix id (RD…), starting at `videoId` if given.
 */
export async function queue(playlistId: string, videoId?: string): Promise<Item[]> {
	const data = await call('/next', {
		playlistId,
		videoId,
		// The music watch page's own flag: one queue entry per song.
		enablePersistentPlaylistPanel: true,
		tunerSettingValue: 'AUTOMIX_SETTING_NORMAL'
	});
	return parseQueue(data).items;
}
