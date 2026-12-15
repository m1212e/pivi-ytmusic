// What this TV listened to and searched for lately, kept in the app's cache
// volume (the `cache` permission): a convenience, so losing it costs nothing,
// and without the volume it simply lasts until the app restarts.
import { cachePath, hasCache, readJson, writeJson } from '@pivi/sdk/storage';
import type { Item } from './parse';

const PLAYED_FILE = 'recently-played.json';
const SEARCHES_FILE = 'recent-searches.json';
const PLAYED_LIMIT = 30;
const SEARCHES_LIMIT = 10;

let played: Item[] = [];
let searches: string[] = [];

function isItem(value: unknown): value is Item {
	const item = value as Partial<Item> | undefined;
	return (
		typeof item?.id === 'string' &&
		typeof item.title === 'string' &&
		typeof item.subtitle === 'string' &&
		typeof item.kind === 'string'
	);
}

async function read(file: string): Promise<unknown[]> {
	if (!hasCache()) return [];
	try {
		const value = await readJson(cachePath(file));
		return Array.isArray(value) ? value : [];
	} catch {
		return [];
	}
}

async function write(file: string, value: unknown) {
	if (!hasCache()) return;
	try {
		await writeJson(cachePath(file), value);
	} catch {
		// A full or read-only volume just loses the history.
	}
}

export async function loadHistory() {
	const [storedPlayed, storedSearches] = await Promise.all([
		read(PLAYED_FILE),
		read(SEARCHES_FILE)
	]);
	played = storedPlayed.filter(isItem).slice(0, PLAYED_LIMIT);
	searches = storedSearches
		.filter((q): q is string => typeof q === 'string' && !!q)
		.slice(0, SEARCHES_LIMIT);
}

export function recentlyPlayed(): Item[] {
	return played;
}

export function recentSearches(): string[] {
	return searches;
}

/** Puts a track first in the recently played list. */
export function rememberPlayed(item: Item) {
	const { kind, id, title, subtitle, thumbnailUrl, duration } = item;
	const entry: Item = { kind, id, title, subtitle, thumbnailUrl, duration };
	played = [entry, ...played.filter((p) => p.id !== id)].slice(0, PLAYED_LIMIT);
	void write(PLAYED_FILE, played);
}

export function rememberSearch(query: string) {
	searches = [query, ...searches.filter((q) => q.toLowerCase() !== query.toLowerCase())].slice(
		0,
		SEARCHES_LIMIT
	);
	void write(SEARCHES_FILE, searches);
}

export function forgetSearches() {
	searches = [];
	void write(SEARCHES_FILE, searches);
}
