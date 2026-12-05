// The shared YouTube Music session, browsed the way youtubei.js's Music
// client does it: InnerTube's music API (music.youtube.com) answers the
// Explore shelves and search anonymously, in the host's language. This is
// youtubei.js rather than a Data API so no key or account is needed — the
// same unofficial-but-public path pivi's YouTube app takes.
//
// Created in loadSession below, once the host has activated the app, not at
// module load: a top level await on YouTube being reachable would keep the
// app from ever saying `ready` while offline, and the host would kill it.
// Every module importing `session` sees the live binding; anything that runs
// before activation must not touch it.
import { Innertube, UniversalCache } from 'youtubei.js';

export let session!: Innertube;

// Requests the library makes itself (session setup, API calls) get a deadline,
// since none of them has one and a stalled connection would hang the app.
const REQUEST_TIMEOUT_MS = 20_000;
const fetchWithTimeout: typeof fetch = (input, init) =>
	fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS) });

// The host's language, from its `host/activate`, asked of the session when
// one already exists (a new one picks it up at creation).
let language: string | undefined;

export function setLocale(tag: string) {
	try {
		language = new Intl.Locale(tag).language;
	} catch {
		language = undefined;
	}
}

export async function loadSession(): Promise<void> {
	let lastError: unknown;
	for (let attempt = 0; attempt < 3; attempt++) {
		if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 2_000 * attempt));
		try {
			session = await Innertube.create({
				...(language ? { hl: language } : {}),
				cache: new UniversalCache(false),
				enable_session_cache: false,
				// Nothing here ever plays a stream through the session (that
				// is yt-dlp's job, see stream.ts), so the player script —
				// which costs most of the sandbox's memory to parse — never
				// comes along.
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

// A track as a browsable card: only items with a plain video id can be
// played from here.
export type Track = {
	videoId: string;
	title: string;
	// The artist line, however the shelf spelled it.
	artist?: string;
	thumbnailUrl: string;
};

// A plain YouTube video id: exactly 11 word characters. Playlist ids (VL...),
// album ids (MPRE...) and channel ids (UC...) browse in the music app, which
// this app does not open.
const VIDEO_ID = /^[\w-]{11}$/;

// youtubei.js's parsed items are rich objects with their own accessors; of
// all of it this app needs four fields, read defensively because the parser's
// classes differ per shelf.
type MusicItem = {
	id?: unknown;
	title?: { toString(): string } | string;
	thumbnail?: { contents?: { url?: unknown }[] };
	author?: { name?: unknown };
	artists?: unknown;
	subtitle?: { toString(): string };
};

function textOf(value: unknown): string | undefined {
	return typeof value === 'string' ? value : undefined;
}

function thumbnailOf(item: MusicItem): string {
	const url = textOf(item.thumbnail?.contents?.[0]?.url) ?? '';
	// The list thumbnails carry query strings; the plain mqdefault crop is
	// what a TV-sized card wants.
	return url.replace(/\/(?:hq|maxres)?default\.jpg.*$/, '/mqdefault.jpg');
}

function artistOf(item: MusicItem): string | undefined {
	const author = textOf(item.author?.name);
	if (author) return author;
	if (Array.isArray(item.artists)) {
		const names = item.artists
			.map((artist) => textOf((artist as { name?: unknown }).name))
			.filter((name): name is string => !!name);
		if (names.length > 0) return names.join(', ');
	}
	return item.subtitle?.toString();
}

export function trackOf(item: MusicItem): Track | undefined {
	const videoId = textOf(item.id) ?? '';
	const title = typeof item.title === 'string' ? item.title : item.title?.toString();
	if (!VIDEO_ID.test(videoId) || !title) return undefined;
	return { videoId, title, artist: artistOf(item), thumbnailUrl: thumbnailOf(item) };
}

function tracksOf(shelves: MusicItem[][]): Track[] {
	const tracks: Track[] = [];
	const seen = new Set<string>();
	for (const items of shelves) {
		for (const item of items) {
			const track = trackOf(item);
			if (track && !seen.has(track.videoId)) {
				seen.add(track.videoId);
				tracks.push(track);
			}
		}
	}
	return tracks;
}

// The Explore page's shelves, flattened into tracks. Albums and playlists in
// them browse in the music app itself; the playable videos are what this app
// shows.
export async function explore(): Promise<Track[]> {
	const page = await session.music.getExplore();
	const shelves = await Promise.all(
		((page.sections ?? []) as unknown[]).map(async (shelf) => {
			const contents = (shelf as { contents?: unknown }).contents;
			if (typeof contents === 'function') return (await (contents as () => Promise<unknown>)()) as MusicItem[];
			return Array.isArray(contents) ? (contents as MusicItem[]) : [];
		})
	);
	return tracksOf(shelves);
}

export async function search(query: string): Promise<Track[]> {
	const page = await session.music.search(query);
	const shelves = ((page.contents ?? []) as unknown[]).map((section) => {
		const contents = (section as { contents?: unknown }).contents;
		return Array.isArray(contents) ? (contents as MusicItem[]) : [];
	});
	return tracksOf(shelves);
}
