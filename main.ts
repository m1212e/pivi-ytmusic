// Entry point of the YouTube Music app: speaks the host protocol over
// stdin/stdout (see @pivi/sdk/protocol.ts). The Explore shelves and search
// come from InnerTube's music API (musicClient.ts), and a card starts
// playback through the shared player. The sessionId is the track's video id,
// which `resolveStream` (stream.ts, via yt-dlp) maps to real streams — the
// same engine pivi's YouTube app plays with.
import type { HomeCard } from '@pivi/sdk/dashboard';
import type { UiNode } from '@pivi/sdk/ui';
import { defineApp } from '@pivi/sdk/app';
import { explore, loadSession, search, setLocale, type Track } from './musicClient';
import { resolveStream } from './stream';

const SCREEN_ID = 'browse';
const SIDEBAR_WIDTH = '14rem';
const DASHBOARD_CARDS = 15;
const EMPTY_ERROR = "Couldn't load this right now.";

function log(level: 'warn' | 'error', message: string) {
	console.error(`[${level}] ${message}`);
}

// --- state ---------------------------------------------------------------

let homeTracks: Track[] | undefined;
let searchState: { query: string; results?: Track[] } | undefined;
// Keys that last failed to load.
const failed = new Set<string>();

// --- rendering -----------------------------------------------------------

function trackCard(track: Track): UiNode {
	return {
		type: 'mediaCard',
		title: track.title,
		meta: track.artist ?? 'YouTube Music',
		image: track.thumbnailUrl,
		shape: 'poster',
		action: { type: 'session', sessionId: track.videoId }
	};
}

function grid(cards: UiNode[], title?: string): UiNode {
	return { type: 'container', direction: 'row', wrap: true, title, children: cards };
}

function statusMessage(text: string, retry?: string): UiNode {
	return {
		type: 'container',
		direction: 'column',
		center: true,
		children: [
			{ type: 'text', value: text, variant: 'headline' },
			...(retry
				? [{ type: 'button', label: 'Try again', size: 'lg', onSelect: retry } as UiNode]
				: [])
		]
	};
}

function pending(key: string, retry: string): UiNode {
	return failed.has(key) ? statusMessage(EMPTY_ERROR, retry) : { type: 'spinner' };
}

function homeView(): UiNode {
	if (!homeTracks) return pending('home', 'nav:home');
	if (homeTracks.length === 0) return statusMessage('Nothing to browse right now.');
	return grid(homeTracks.map(trackCard), 'Explore');
}

function searchView(): UiNode {
	if (!searchState) return statusMessage('Type something to search.');
	const { query, results } = searchState;
	if (!results) return pending('search', 'retrySearch');
	if (results.length === 0) return statusMessage(`No results for "${query}".`);
	return grid(results.map(trackCard), `Results for "${query}"`);
}

function mainView(): UiNode {
	return searchState ? searchView() : homeView();
}

function sidebar(): UiNode {
	return {
		type: 'container',
		direction: 'column',
		width: SIDEBAR_WIDTH,
		sticky: true,
		children: [
			{
				type: 'textInput',
				label: 'Search',
				placeholder: 'Search music',
				search: true,
				onInput: 'typing',
				onSubmit: 'search'
			},
			{
				type: 'button',
				label: 'Explore',
				variant: 'nav',
				icon: 'home',
				selected: !searchState,
				onSelect: 'nav:home'
			}
		]
	};
}

function publishScreen() {
	app.publishScreen({
		screenId: SCREEN_ID,
		root: {
			type: 'container',
			direction: 'row',
			alignStart: true,
			children: [sidebar(), { type: 'container', direction: 'column', grow: true, children: [mainView()] }]
		}
	});
}

function trackToCard(track: Track): HomeCard {
	return {
		kind: 'suggestion',
		id: track.videoId,
		title: track.title,
		meta: track.artist ?? 'YouTube Music',
		image: track.thumbnailUrl,
		action: { type: 'session', sessionId: track.videoId }
	};
}

function publishDashboard() {
	app.publishDashboard({ cards: (homeTracks ?? []).slice(0, DASHBOARD_CARDS).map(trackToCard) });
}

// --- loading -------------------------------------------------------------

async function load(key: string, run: () => Promise<void>) {
	failed.delete(key);
	try {
		await run();
	} catch (err) {
		failed.add(key);
		log('error', `${key} failed: ${err instanceof Error ? err.message : String(err)}`);
	}
	publishScreen();
}

function loadHome() {
	return load('home', async () => {
		homeTracks = await explore();
		publishDashboard();
	});
}

async function loadDashboard() {
	if (!homeTracks) await loadHome();
	else publishDashboard();
}

// --- events --------------------------------------------------------------

let typingTimer: ReturnType<typeof setTimeout> | undefined;

function textOf(value: unknown): string {
	return typeof value === 'string' ? value.trim() : '';
}

async function runSearch(query: string) {
	const current: NonNullable<typeof searchState> = { query };
	searchState = current;
	failed.delete('search');
	publishScreen();
	try {
		current.results = await search(query);
	} catch (err) {
		if (searchState === current) failed.add('search');
		log('error', `search "${query}" failed: ${err instanceof Error ? err.message : String(err)}`);
	}
	if (searchState === current) publishScreen();
}

function onTyping(value: unknown) {
	const text = textOf(value);
	clearTimeout(typingTimer);
	// Results follow the typing after a short pause, so each keystroke
	// doesn't start its own search.
	if (text.length >= 2) typingTimer = setTimeout(() => void runSearch(text), 400);
}

function onSearch(value: unknown) {
	clearTimeout(typingTimer);
	const text = textOf(value);
	if (text) void runSearch(text);
}

function onNav() {
	searchState = undefined;
	publishScreen();
	void loadHome();
}

function routeUiEvent(eventId: string, value: unknown) {
	if (eventId === 'typing') return onTyping(value);
	if (eventId === 'search') return onSearch(value);
	if (eventId === 'retrySearch') return searchState && void runSearch(searchState.query);
	if (eventId === 'nav:home') return onNav();
}

// --- protocol ------------------------------------------------------------

let activated = false;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

// YouTube may be unreachable when the app starts (the TV just booted, Wi-Fi
// is still joining), so a failed activation is tried again instead of leaving
// the app empty until it is restarted — the same resilience pivi's YouTube
// app has.
function activateWithRetry() {
	clearTimeout(retryTimer);
	activate().catch((err: unknown) => {
		log('error', err instanceof Error ? err.message : String(err));
		if (!activated) retryTimer = setTimeout(activateWithRetry, 15_000);
	});
}

async function activate() {
	await loadSession();
	activated = true;
	await loadHome();
}

const app = defineApp(() => ({
	onActivate() {
		activateWithRetry();
	},

	// The music API answers in the host's language; the next publish picks it
	// up, so this just repaints.
	onLocale({ locale }) {
		setLocale(locale);
		if (activated) publishScreen();
	},

	// The Explore shelves change every day, reload them on refresh.
	onRefreshDashboard() {
		if (activated) void loadDashboard();
	},

	onUiEvent(event) {
		if (event.screenId === SCREEN_ID) routeUiEvent(event.eventId, event.value);
	},

	// The sessionId is the track's video id the card was built from; yt-dlp
	// resolves its streams the same way pivi's YouTube app plays them.
	resolveStream: ({ sessionId, maxHeight, codecs }) => resolveStream(sessionId, maxHeight, codecs)
}));
