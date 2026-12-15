// Entry point of the YouTube Music app: speaks the host protocol over
// stdin/stdout (see @pivi/sdk/protocol.ts). The pages come from InnerTube's
// music API (musicClient.ts, read by parse.ts), a card starts playback through
// the shared player, and the card's `context` keeps the music going after it
// (queue.ts): the rest of the album or playlist, then a radio, as YouTube
// Music's own autoplay does. Streams are resolved by yt-dlp (stream.ts), the
// same engine pivi's YouTube app plays with.
import type { HomeCard } from '@pivi/sdk/dashboard';
import type { HostIcon } from '@pivi/sdk/icons';
import type { UiNode } from '@pivi/sdk/ui';
import { defineApp } from '@pivi/sdk/app';
import * as music from './musicClient';
import {
	isPlayable,
	playableItems,
	thumbnailFallback,
	type BrowseTarget,
	type Item,
	type Page,
	type SearchResults,
	type Shelf
} from './parse';
import { contextFor, encodeContext, Queues, shuffled } from './queue';
import { resolveStream } from './stream';
import {
	forgetSearches,
	loadHistory,
	recentlyPlayed,
	recentSearches,
	rememberPlayed,
	rememberSearch
} from './history';
import { textsFor, type Texts } from './texts';

const SCREEN_ID = 'browse';
const SIDEBAR_WIDTH = '15rem';
const DASHBOARD_CARDS = 15;
const DASHBOARD_RECENT = 5;
const SKELETONS = 5;
// The host kills an app that takes longer than 15 s to answer a request.
const NEXT_TIMEOUT_MS = 10_000;
// A home or explore page older than this is fetched again when shown.
const STALE_MS = 15 * 60_000;
// Pages of a list followed to build its queue (a playlist of up to ~1000).
const QUEUE_PAGES = 10;

function log(level: 'info' | 'warn' | 'error', message: string) {
	console.error(`[${level}] ${message}`);
}

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

let t: Texts = textsFor('en');

// --- navigation ------------------------------------------------------------

// Podcasts are reached from Explore's own buttons: their browse id answers
// 404 in some countries, which a fixed sidebar entry would keep showing.
type SectionId = 'home' | 'explore' | 'new' | 'charts' | 'recent';

type Section = { id: SectionId; label: () => string; icon: HostIcon; browse?: BrowseTarget };

const SECTIONS: Section[] = [
	{ id: 'home', label: () => t.home, icon: 'home', browse: { browseId: 'FEmusic_home' } },
	{
		id: 'explore',
		label: () => t.explore,
		icon: 'compass',
		browse: { browseId: 'FEmusic_explore' }
	},
	{
		id: 'new',
		label: () => t.newReleases,
		icon: 'sparkles',
		browse: { browseId: 'FEmusic_new_releases' }
	},
	{
		id: 'charts',
		label: () => t.charts,
		icon: 'trending-up',
		browse: { browseId: 'FEmusic_charts' }
	},
	{ id: 'recent', label: () => t.recentlyPlayed, icon: 'history' }
];

type View =
	| { kind: 'section'; id: SectionId }
	| { kind: 'page'; target: BrowseTarget; item?: Item }
	| { kind: 'mix'; playlistId: string; title?: string }
	| { kind: 'search'; query: string }
	| { kind: 'filtered'; query: string; params: string; title: string };

// The first entry is always a section; pages opened from it stack on top and
// the Back button pops them.
let stack: View[] = [{ kind: 'section', id: 'home' }];

function currentView(): View {
	return stack[stack.length - 1];
}

function currentSection(): SectionId {
	const root = stack[0];
	return root.kind === 'section' ? root.id : 'home';
}

// While the search field has focus and text: what was typed, and the live
// results for it once they arrived.
let typing: { text: string; results?: SearchResults; failed?: boolean } | undefined;
let searchSuggestions: string[] = [];

// --- caches ----------------------------------------------------------------

type Loaded<T> = { value: T; at: number };

const pages = new Map<string, Loaded<Page>>();
const searches = new Map<string, Loaded<SearchResults>>();
const filtered = new Map<string, Loaded<{ items: Item[]; continuation?: string }>>();
const mixes = new Map<string, Loaded<Item[]>>();
// Keys being fetched, and keys whose last fetch failed.
const loading = new Set<string>();
const failed = new Set<string>();
// Fixed per page so its Shuffle button keeps the same first track.
const shuffleSeeds = new Map<string, number>();

function targetKey(target: BrowseTarget): string {
	return `${target.browseId}|${target.params ?? ''}`;
}

function viewKey(view: View): string {
	switch (view.kind) {
		case 'section': {
			const browse = SECTIONS.find((s) => s.id === view.id)?.browse;
			return browse ? `page:${targetKey(browse)}` : `section:${view.id}`;
		}
		case 'page':
			return `page:${targetKey(view.target)}`;
		case 'mix':
			return `mix:${view.playlistId}`;
		case 'search':
			return `search:${view.query}`;
		case 'filtered':
			return `filtered:${view.query}|${view.params}`;
	}
}

// Every track this app has shown, so a played one can be remembered (and
// titled) by its id alone.
const known = new Map<string, Item>();
const KNOWN_LIMIT = 5_000;

function learn(items: Item[]) {
	for (const item of items) {
		if (!isPlayable(item)) continue;
		known.delete(item.id);
		known.set(item.id, item);
	}
	while (known.size > KNOWN_LIMIT) known.delete(known.keys().next().value!);
}

function learnPage(page: Page) {
	learn(page.tracks);
	for (const shelf of page.shelves) learn(shelf.items);
}

// --- events that open things -----------------------------------------------

// Cards and buttons fire `go:<key>`; the view behind each key is kept here.
const destinations = new Map<string, View>();

function hash(text: string): string {
	let h = 5381;
	for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
	return (h >>> 0).toString(36);
}

function goEvent(view: View): string {
	const key = hash(viewKey(view));
	destinations.delete(key);
	destinations.set(key, view);
	// Old screens' cards can go; anything on screen was just added again.
	if (destinations.size > 5_000) destinations.delete(destinations.keys().next().value!);
	return `go:${key}`;
}

function itemView(item: Item): View | undefined {
	if (item.kind === 'mix') return { kind: 'mix', playlistId: item.id, title: item.title };
	if (isPlayable(item)) return undefined;
	return { kind: 'page', target: { browseId: item.id, params: item.params }, item };
}

// --- rendering: cards ------------------------------------------------------

function playAction(item: Item, context: string) {
	return { type: 'session' as const, sessionId: item.id, context };
}

// `listBrowseId`: the page whose tracks this card is one of, so playback
// carries on through them.
function itemCard(item: Item, listBrowseId?: string): UiNode {
	const image = item.thumbnailUrl ?? '';
	const fallbackImage = thumbnailFallback(item.thumbnailUrl);
	const base = {
		type: 'mediaCard' as const,
		title: item.title,
		meta: item.subtitle || kindLabel(item),
		image,
		...(fallbackImage && fallbackImage !== image ? { fallbackImage } : {}),
		...(item.duration ? { badge: item.duration } : {})
	};
	if (isPlayable(item))
		return { ...base, action: playAction(item, contextFor(item, listBrowseId)) };
	const view = itemView(item);
	return {
		...base,
		shape: item.kind === 'artist' ? 'avatar' : 'video',
		stacked: item.kind === 'playlist' || item.kind === 'mix' || item.kind === 'podcast',
		...(view ? { onSelect: goEvent(view) } : {})
	};
}

function kindLabel(item: Item): string {
	switch (item.kind) {
		case 'album':
			return t.album;
		case 'playlist':
			return t.playlist;
		case 'artist':
			return t.artist;
		case 'podcast':
			return t.podcast;
		case 'mix':
			return t.mix;
		default:
			return t.appName;
	}
}

function grid(cards: UiNode[], title?: string, moreEvent?: string): UiNode {
	return {
		type: 'container',
		direction: 'row',
		wrap: true,
		...(title ? { title } : {}),
		...(moreEvent ? { onReachEnd: moreEvent } : {}),
		children: [
			...cards,
			...(moreEvent ? Array.from({ length: SKELETONS }, (): UiNode => ({ type: 'skeleton' })) : [])
		]
	};
}

function shelfNode(shelf: Shelf, more?: View): UiNode[] {
	const cards = shelf.items.map((item) => itemCard(item));
	// A shelf without a title is a page's main grid (new releases, a chart).
	if (!shelf.title) return [grid(cards)];
	const nodes: UiNode[] = [{ type: 'shelf', title: shelf.title, children: cards }];
	if (more) {
		nodes.push({
			type: 'container',
			direction: 'row',
			children: [
				{
					type: 'button',
					label: `${t.more}: ${shelf.title}`,
					icon: 'chevron-right',
					variant: 'soft',
					size: 'sm',
					onSelect: goEvent(more)
				}
			]
		});
	}
	return nodes;
}

function shelfMore(shelf: Shelf, query?: string): View | undefined {
	const more = shelf.more;
	if (!more) return undefined;
	if ('query' in more) {
		return {
			kind: 'filtered',
			query: query ?? more.query,
			params: more.params,
			title: shelf.title
		};
	}
	return {
		kind: 'page',
		target: more,
		item: { kind: 'page', id: more.browseId, title: shelf.title, subtitle: '' }
	};
}

function shelvesNodes(shelves: Shelf[], query?: string): UiNode[] {
	return shelves.flatMap((shelf) => shelfNode(shelf, shelfMore(shelf, query)));
}

// --- rendering: states -----------------------------------------------------

function statusMessage(text: string, retry = false, icon: HostIcon = 'music'): UiNode {
	return {
		type: 'container',
		direction: 'column',
		center: true,
		children: [
			{ type: 'icon', path: icon, size: 'large' },
			{ type: 'text', value: text, variant: 'headline' },
			...(retry
				? [
						{
							type: 'button',
							label: t.tryAgain,
							icon: 'refresh',
							size: 'lg',
							onSelect: 'retry'
						} as UiNode
					]
				: [])
		]
	};
}

function pendingView(key: string): UiNode {
	return failed.has(key) ? statusMessage(t.loadError, true, 'alert') : { type: 'spinner' };
}

// --- rendering: pages ------------------------------------------------------

function seedFor(key: string): number {
	let seed = shuffleSeeds.get(key);
	if (seed === undefined) {
		seed = Math.floor(Math.random() * 2 ** 31);
		shuffleSeeds.set(key, seed);
	}
	return seed;
}

function headerButtons(view: Extract<View, { kind: 'page' }>, page: Page): UiNode[] {
	const buttons: UiNode[] = [];
	const tracks = page.tracks.filter(isPlayable);
	const listId = view.target.browseId;
	if (tracks.length > 0) {
		buttons.push({
			type: 'button',
			label: t.play,
			icon: 'play',
			variant: 'solid',
			size: 'lg',
			action: playAction(tracks[0], encodeContext({ kind: 'list', browseId: listId }))
		});
		// Episodes play newest first; shuffling a podcast makes no sense.
		if (tracks.length > 2 && !tracks.every((item) => item.kind === 'episode')) {
			const seed = seedFor(listId);
			buttons.push({
				type: 'button',
				label: t.shuffle,
				icon: 'refresh',
				size: 'lg',
				action: playAction(
					shuffled(tracks, seed)[0],
					encodeContext({ kind: 'shuffle', browseId: listId, seed })
				)
			});
		}
	}
	if (page.radioPlaylistId) {
		const mix = mixes.get(page.radioPlaylistId)?.value;
		const first = mix?.[0];
		buttons.push({
			type: 'button',
			label: t.radio,
			icon: 'radio',
			size: 'lg',
			...(first
				? {
						action: playAction(
							first,
							encodeContext({ kind: 'mix', playlistId: page.radioPlaylistId })
						)
					}
				: {
						onSelect: goEvent({ kind: 'mix', playlistId: page.radioPlaylistId, title: page.title })
					})
		});
	}
	return buttons;
}

function headerNode(view: Extract<View, { kind: 'page' }>, page: Page): UiNode | undefined {
	const title = page.title ?? view.item?.title;
	if (!title) return undefined;
	const art = page.thumbnailUrl ?? view.item?.thumbnailUrl;
	const wide = view.item?.kind === 'artist';
	const buttons = headerButtons(view, page);
	// A plain page (charts, new releases) only gets its title.
	if (!art && buttons.length === 0) return { type: 'text', value: title, variant: 'headline' };
	const info: UiNode = {
		type: 'container',
		direction: 'column',
		grow: true,
		children: [
			{ type: 'text', value: title, variant: 'display', lines: 2 },
			...(page.subtitle
				? [{ type: 'text', value: page.subtitle, variant: 'subtitle' } as UiNode]
				: []),
			...(page.description
				? [{ type: 'text', value: page.description, variant: 'body', lines: 3 } as UiNode]
				: []),
			...(buttons.length
				? [{ type: 'container', direction: 'row', children: buttons } as UiNode]
				: [])
		]
	};
	return {
		type: 'container',
		direction: 'row',
		alignStart: true,
		children: [
			...(art
				? [
						{
							type: 'image',
							src: art,
							aspect: wide ? 'video' : 'square',
							width: wide ? '24rem' : '16rem'
						} as UiNode
					]
				: []),
			info
		]
	};
}

function linksNode(page: Page): UiNode[] {
	if (page.links.length === 0) return [];
	return [
		{
			type: 'container',
			direction: 'row',
			wrap: true,
			children: page.links.map(
				(link): UiNode => ({
					type: 'button',
					label: link.title,
					variant: 'soft',
					size: 'md',
					onSelect: goEvent({
						kind: 'page',
						target: { browseId: link.browseId, params: link.params },
						item: { kind: 'page', id: link.browseId, title: link.title, subtitle: '' }
					})
				})
			)
		}
	];
}

function tracksNode(view: Extract<View, { kind: 'page' }>, page: Page, key: string): UiNode[] {
	if (page.tracks.length === 0) return [];
	const listId = view.target.browseId;
	const episodes = page.tracks.every((item) => item.kind === 'episode');
	return [
		grid(
			page.tracks.map((item) => itemCard(item, listId)),
			episodes ? t.episodes : t.tracks,
			page.continuation ? `more:${key}` : undefined
		)
	];
}

function pageBody(view: Extract<View, { kind: 'page' }>, page: Page, key: string): UiNode[] {
	const header = headerNode(view, page);
	const nodes = [
		...(header ? [header] : []),
		...linksNode(page),
		...tracksNode(view, page, key),
		...shelvesNodes(page.shelves)
	];
	// A feed that pages through whole shelves (home) shows skeletons below.
	if (page.tracks.length === 0 && page.continuation) nodes.push(grid([], undefined, `more:${key}`));
	const empty = page.tracks.length === 0 && page.shelves.length === 0 && !page.continuation;
	return empty ? [...nodes, statusMessage(t.nothingHere)] : nodes;
}

function pageView(view: Extract<View, { kind: 'page' }>): UiNode[] {
	const key = viewKey(view);
	const page = pages.get(key)?.value;
	return page ? pageBody(view, page, key) : [pendingView(key)];
}

function recentShelf(): UiNode[] {
	const recent = recentlyPlayed();
	if (recent.length === 0) return [];
	return [
		{ type: 'shelf', title: t.recentlyPlayed, children: recent.map((item) => itemCard(item)) }
	];
}

function homeView(): UiNode[] {
	const home = SECTIONS[0].browse!;
	const key = `page:${targetKey(home)}`;
	const page = pages.get(key)?.value;
	if (!page) return [...recentShelf(), pendingView(key)];
	// Without an account YouTube Music's home can be thin (a few podcasts), so
	// the Explore shelves follow it there.
	const explore = pages.get(`page:${targetKey(SECTIONS[1].browse!)}`)?.value;
	const isMusic = (shelf: Shelf) =>
		shelf.items.some(
			(item) => item.kind === 'song' || item.kind === 'video' || item.kind === 'album'
		);
	const thin = page.shelves.filter(isMusic).length < 2;
	const shelves = [...page.shelves, ...(thin && explore ? explore.shelves : [])];
	// Music first: a thin home is mostly podcasts, which belong further down.
	const ordered = [...shelves.filter(isMusic), ...shelves.filter((shelf) => !isMusic(shelf))];
	return [
		...linksNode(page),
		...recentShelf(),
		...shelvesNodes(ordered),
		...(page.continuation ? [grid([], undefined, `more:${key}`)] : [])
	];
}

function recentView(): UiNode[] {
	const recent = recentlyPlayed();
	if (recent.length === 0) return [statusMessage(t.nothingPlayed, false, 'history')];
	return [
		grid(
			recent.map((item) => itemCard(item)),
			t.recentlyPlayed
		)
	];
}

function mixView(view: Extract<View, { kind: 'mix' }>): UiNode[] {
	const key = viewKey(view);
	const items = mixes.get(view.playlistId)?.value;
	if (!items) return [pendingView(key)];
	if (items.length === 0) return [statusMessage(t.nothingHere)];
	const context = encodeContext({ kind: 'mix', playlistId: view.playlistId });
	return [
		{
			type: 'container',
			direction: 'column',
			children: [
				{ type: 'text', value: view.title ?? t.mix, variant: 'display', lines: 2 },
				{
					type: 'container',
					direction: 'row',
					children: [
						{
							type: 'button',
							label: t.play,
							icon: 'play',
							variant: 'solid',
							size: 'lg',
							action: playAction(items[0], context)
						}
					]
				}
			]
		},
		grid(
			items.map((item) => ({ ...itemCard(item), action: playAction(item, context) }) as UiNode),
			t.tracks
		)
	];
}

function kindTitle(kind: Item['kind']): string {
	const titles: Record<Item['kind'], string> = {
		song: t.songs,
		video: t.videos,
		album: t.albums,
		artist: t.artists,
		playlist: t.playlists,
		mix: t.playlists,
		podcast: t.podcasts,
		episode: t.episodes,
		page: t.more
	};
	return titles[kind];
}

// The current search layout is one ranked list of every kind; on a TV a
// shelf per kind reads better, in the order YouTube Music ranked them.
function byKind(items: Item[]): Shelf[] {
	const groups = new Map<string, Item[]>();
	for (const item of items) {
		const title = kindTitle(item.kind);
		groups.set(title, [...(groups.get(title) ?? []), item]);
	}
	return [...groups].map(([title, group]) => ({ title, items: group }));
}

function filtersNode(results: SearchResults): UiNode[] {
	if (results.filters.length === 0) return [];
	return [
		{
			type: 'container',
			direction: 'row',
			wrap: true,
			children: results.filters.map(
				(filter): UiNode => ({
					type: 'button',
					label: filter.title,
					variant: 'soft',
					size: 'md',
					onSelect: goEvent({
						kind: 'filtered',
						query: filter.query,
						params: filter.params,
						title: filter.title
					})
				})
			)
		}
	];
}

function searchResultsNodes(query: string, results: SearchResults): UiNode[] {
	const nodes: UiNode[] = [...filtersNode(results)];
	if (results.correctedQuery) {
		nodes.push({
			type: 'text',
			value: t.showingResultsFor(results.correctedQuery),
			variant: 'subtitle'
		});
	}
	const top = [...(results.top ? [results.top] : []), ...results.related];
	if (top.length > 0)
		nodes.push({ type: 'shelf', title: t.topResult, children: top.map((item) => itemCard(item)) });
	nodes.push(...shelvesNodes([...results.shelves, ...byKind(results.items)], query));
	return top.length > 0 || results.shelves.length > 0 || results.items.length > 0
		? nodes
		: [statusMessage(t.noResults(query), false, 'search')];
}

function searchView(view: Extract<View, { kind: 'search' }>): UiNode[] {
	const key = viewKey(view);
	const results = searches.get(view.query)?.value;
	if (!results) return [pendingView(key)];
	return [
		{ type: 'text', value: t.resultsFor(view.query), variant: 'headline' },
		...searchResultsNodes(view.query, results)
	];
}

function filteredView(view: Extract<View, { kind: 'filtered' }>): UiNode[] {
	const key = viewKey(view);
	const list = filtered.get(key)?.value;
	if (!list) return [pendingView(key)];
	if (list.items.length === 0) return [statusMessage(t.noResults(view.query), false, 'search')];
	return [
		grid(
			list.items.map((item) => itemCard(item)),
			`${view.title} · ${view.query}`,
			list.continuation ? `more:${key}` : undefined
		)
	];
}

function typingView(state: NonNullable<typeof typing>): UiNode[] {
	if (state.text.length < 2) return recentSearchesView();
	if (state.failed) return [statusMessage(t.loadError, false, 'alert')];
	if (!state.results) {
		return [
			{
				type: 'container',
				direction: 'row',
				wrap: true,
				title: t.resultsFor(state.text),
				children: Array.from({ length: SKELETONS * 2 }, (): UiNode => ({ type: 'skeleton' }))
			}
		];
	}
	return searchResultsNodes(state.text, state.results);
}

function recentSearchesView(): UiNode[] {
	const recent = recentSearches();
	if (recent.length === 0) return [statusMessage(t.typeToSearch, false, 'search')];
	return [
		{
			type: 'container',
			direction: 'column',
			title: t.recentSearches,
			children: [
				...recent.map(
					(query, i): UiNode => ({
						type: 'button',
						label: query,
						icon: 'history',
						variant: 'nav',
						onSelect: `recent:${i}`
					})
				),
				{
					type: 'button',
					label: t.clearSearches,
					icon: 'x',
					variant: 'soft',
					size: 'sm',
					onSelect: 'clearRecent'
				}
			]
		}
	];
}

function viewBody(view: View): UiNode[] {
	switch (view.kind) {
		case 'section': {
			if (view.id === 'home') return homeView();
			if (view.id === 'recent') return recentView();
			const browse = SECTIONS.find((s) => s.id === view.id)?.browse;
			return browse ? pageView({ kind: 'page', target: browse }) : [];
		}
		case 'page':
			return pageView(view);
		case 'mix':
			return mixView(view);
		case 'search':
			return searchView(view);
		case 'filtered':
			return filteredView(view);
	}
}

let connection: 'connecting' | 'offline' | 'ready' = 'connecting';

function mainContent(): UiNode[] {
	if (connection !== 'ready') {
		return [
			connection === 'offline'
				? statusMessage(t.offline, false, 'alert')
				: { type: 'spinner', label: t.connecting }
		];
	}
	const back: UiNode[] =
		typing || stack.length > 1
			? [
					{
						type: 'container',
						direction: 'row',
						children: [
							{
								type: 'button',
								label: t.back,
								icon: 'arrow-left',
								variant: 'soft',
								size: 'md',
								onSelect: 'back'
							}
						]
					}
				]
			: [];
	return [...back, ...(typing ? typingView(typing) : viewBody(currentView()))];
}

function sidebar(): UiNode {
	const section = currentSection();
	return {
		type: 'container',
		direction: 'column',
		width: SIDEBAR_WIDTH,
		sticky: true,
		children: [
			{
				type: 'textInput',
				label: t.search,
				placeholder: t.searchPlaceholder,
				search: true,
				suggestions: searchSuggestions,
				onInput: 'typing',
				onSubmit: 'search'
			},
			...SECTIONS.map(
				(s): UiNode => ({
					type: 'button',
					label: s.label(),
					variant: 'nav',
					icon: s.icon,
					selected:
						!typing &&
						stack[0].kind === 'section' &&
						s.id === section &&
						currentView().kind !== 'search',
					onSelect: `nav:${s.id}`
				})
			)
		]
	};
}

function publishScreen() {
	if (!activated) return;
	app.publishScreen({
		screenId: SCREEN_ID,
		root: {
			type: 'container',
			direction: 'row',
			alignStart: true,
			children: [
				sidebar(),
				{ type: 'container', direction: 'column', grow: true, children: mainContent() }
			]
		}
	});
}

// --- dashboard -------------------------------------------------------------

function dashboardCard(item: Item, context: string): HomeCard {
	const fallbackImage = thumbnailFallback(item.thumbnailUrl);
	return {
		kind: 'suggestion',
		id: item.id,
		title: item.title,
		meta: item.subtitle || t.appName,
		image: item.thumbnailUrl ?? fallbackImage ?? '',
		...(fallbackImage ? { fallbackImage } : {}),
		action: playAction(item, context)
	};
}

function publishDashboard() {
	if (!activated) return;
	const cards: HomeCard[] = [];
	const seen = new Set<string>();
	const add = (item: Item, context: string) => {
		if (cards.length >= DASHBOARD_CARDS || seen.has(item.id) || !item.thumbnailUrl) return;
		seen.add(item.id);
		cards.push(dashboardCard(item, context));
	};
	for (const item of recentlyPlayed().slice(0, DASHBOARD_RECENT)) add(item, contextFor(item));
	// Then what YouTube Music suggests: home first, explore after it.
	for (const section of SECTIONS.slice(0, 2)) {
		const page = pages.get(`page:${targetKey(section.browse!)}`)?.value;
		if (!page) continue;
		for (const shelf of page.shelves) {
			for (const item of shelf.items) {
				// Episodes and talk belong to the podcast shelves, not the music row.
				if (item.kind === 'song' || item.kind === 'video') add(item, contextFor(item));
			}
		}
	}
	app.publishDashboard({ cards });
}

// --- loading ---------------------------------------------------------------

async function load<T>(
	key: string,
	cache: Map<string, Loaded<T>>,
	cacheKey: string,
	run: () => Promise<T>
) {
	if (loading.has(key)) return;
	loading.add(key);
	failed.delete(key);
	publishScreen();
	try {
		cache.set(cacheKey, { value: await run(), at: Date.now() });
	} catch (err) {
		failed.add(key);
		log('error', `${key} failed: ${errorText(err)}`);
	} finally {
		loading.delete(key);
	}
	publishScreen();
}

async function fetchPage(target: BrowseTarget): Promise<Page> {
	const page = await music.browse(target);
	learnPage(page);
	return page;
}

function loadPage(target: BrowseTarget, force = false): Promise<void> {
	const key = `page:${targetKey(target)}`;
	const have = pages.get(key);
	if (have && !force && Date.now() - have.at < STALE_MS) return Promise.resolve();
	return load(key, pages, key, async () => {
		const page = await fetchPage(target);
		if (page.radioPlaylistId) void loadMix(page.radioPlaylistId);
		return page;
	});
}

function loadMix(playlistId: string, force = false): Promise<void> {
	if (mixes.has(playlistId) && !force) return Promise.resolve();
	return load(`mix:${playlistId}`, mixes, playlistId, async () => {
		const items = await music.queue(playlistId);
		learn(items);
		return items;
	});
}

function loadSearch(query: string, force = false): Promise<void> {
	if (searches.has(query) && !force) return Promise.resolve();
	return load(`search:${query}`, searches, query, () => fetchSearch(query));
}

async function fetchSearch(query: string, params?: string): Promise<SearchResults> {
	const results = await music.search(query, params);
	if (results.top) learn([results.top]);
	learn(results.related);
	learn(results.items);
	for (const shelf of results.shelves) learn(shelf.items);
	return results;
}

function loadFiltered(view: Extract<View, { kind: 'filtered' }>, force = false): Promise<void> {
	const key = viewKey(view);
	if (filtered.has(key) && !force) return Promise.resolve();
	return load(key, filtered, key, async () => {
		const results = await fetchSearch(view.query, view.params);
		const items = [...results.shelves.flatMap((shelf) => shelf.items), ...results.items];
		return { items, continuation: results.continuation };
	});
}

/** Starts whatever the view needs that isn't loaded yet. */
function ensureLoaded(view: View, force = false): Promise<void> {
	switch (view.kind) {
		case 'section': {
			if (view.id === 'recent') return Promise.resolve();
			const browse = SECTIONS.find((s) => s.id === view.id)?.browse;
			if (view.id === 'home') {
				return Promise.all([loadPage(browse!, force), loadPage(SECTIONS[1].browse!, force)]).then(
					() => {
						publishDashboard();
					}
				);
			}
			return browse ? loadPage(browse, force) : Promise.resolve();
		}
		case 'page':
			return loadPage(view.target, force);
		case 'mix':
			return loadMix(view.playlistId, force);
		case 'search':
			return loadSearch(view.query, force);
		case 'filtered':
			return loadFiltered(view, force);
	}
}

function mergeItems(have: Item[], more: Item[]): Item[] {
	const seen = new Set(have.map((item) => item.id));
	return [...have, ...more.filter((item) => !seen.has(item.id))];
}

const loadingMore = new Set<string>();

async function fetchMore(key: string) {
	const page = pages.get(key);
	if (page?.value.continuation) {
		const more = await music.browseMore(page.value.continuation);
		learn(more.tracks);
		for (const shelf of more.shelves) learn(shelf.items);
		page.value = {
			...page.value,
			tracks: mergeItems(page.value.tracks, more.tracks),
			shelves: [...page.value.shelves, ...more.shelves],
			continuation: more.continuation
		};
		return;
	}
	const list = filtered.get(key);
	if (list?.value.continuation) {
		const more = await music.searchMore(list.value.continuation);
		learn(more.items);
		list.value = {
			items: mergeItems(list.value.items, more.items),
			continuation: more.continuation
		};
	}
}

async function loadMore(key: string) {
	if (loadingMore.has(key)) return;
	loadingMore.add(key);
	try {
		await fetchMore(key);
	} catch (err) {
		// The token stays, and the host asks again while the skeleton is in view.
		log('error', `more of ${key} failed: ${errorText(err)}`);
	} finally {
		loadingMore.delete(key);
	}
	publishScreen();
}

// --- queue -----------------------------------------------------------------

// Every track of a list, for playing through it: the page's own list,
// followed through its continuations.
async function pageTracks(browseId: string): Promise<Item[]> {
	const key = `page:${targetKey({ browseId })}`;
	let page = pages.get(key)?.value;
	if (!page) {
		page = await fetchPage({ browseId });
		pages.set(key, { value: page, at: Date.now() });
	}
	let tracks = page.tracks.length > 0 ? page.tracks : playableItems(page);
	let continuation = page.tracks.length > 0 ? page.continuation : undefined;
	for (let i = 0; continuation && i < QUEUE_PAGES; i++) {
		const more = await music.browseMore(continuation);
		learn(more.tracks);
		tracks = mergeItems(tracks, more.tracks);
		continuation = more.continuation;
	}
	return tracks.filter(isPlayable);
}

const queues = new Queues({
	pageTracks,
	mix: async (playlistId, videoId) => {
		const items = await music.queue(playlistId, videoId);
		learn(items);
		return items;
	}
});

async function resolveNext(sessionId: string, context: string | undefined) {
	if (!context) return {};
	try {
		const next = await Promise.race([
			queues.next(sessionId, context),
			new Promise<never>((_, reject) =>
				setTimeout(() => reject(new Error('timed out')), NEXT_TIMEOUT_MS).unref()
			)
		]);
		return next ? { sessionId: next } : {};
	} catch (err) {
		log('error', `next after ${sessionId} failed: ${errorText(err)}`);
		return {};
	}
}

// --- events ----------------------------------------------------------------

let typingTimer: ReturnType<typeof setTimeout> | undefined;
let suggestionFor = '';

function textOf(value: unknown): string {
	return typeof value === 'string' ? value.trim() : '';
}

async function suggest(text: string) {
	suggestionFor = text;
	let next: string[] = [];
	if (text) {
		try {
			next = (await music.suggestions(text)).slice(0, 8);
		} catch (err) {
			log('warn', `suggestions for "${text}" failed: ${errorText(err)}`);
		}
	}
	// An answer for text that has changed since would flash old entries.
	if (suggestionFor !== text) return;
	searchSuggestions = next;
	publishScreen();
}

function onTyping(value: unknown) {
	const text = textOf(value);
	clearTimeout(typingTimer);
	const current: NonNullable<typeof typing> = { text };
	typing = current;
	void suggest(text);
	if (text.length >= 2) {
		// Results follow the typing after a pause, so each keystroke
		// doesn't start its own search.
		typingTimer = setTimeout(async () => {
			try {
				const cached = searches.get(text)?.value;
				const results = cached ?? (await fetchSearch(text));
				if (!cached) searches.set(text, { value: results, at: Date.now() });
				if (typing === current) current.results = results;
			} catch (err) {
				log('error', `live results for "${text}" failed: ${errorText(err)}`);
				if (typing === current) current.failed = true;
			}
			if (typing === current) publishScreen();
		}, 400);
	}
	publishScreen();
}

function leaveTyping() {
	typing = undefined;
	clearTimeout(typingTimer);
	searchSuggestions = [];
	suggestionFor = '';
}

// Moods (home's chips) switch in place instead of piling up behind Back.
function isMood(view: View): boolean {
	return view.kind === 'page' && view.target.browseId === 'FEmusic_home' && !!view.target.params;
}

function open(view: View, replace = isMood(view) && isMood(currentView())) {
	leaveTyping();
	if (view.kind === 'section') stack = [view];
	else if (replace) stack = [...stack.slice(0, -1), view];
	else stack = [...stack, view];
	publishScreen();
	void ensureLoaded(view);
}

function runSearch(query: string) {
	rememberSearch(query);
	// A new search replaces one that is open, rather than stacking up.
	open({ kind: 'search', query }, currentView().kind === 'search');
}

function onBack() {
	if (typing) leaveTyping();
	else if (stack.length > 1) stack = stack.slice(0, -1);
	publishScreen();
	void ensureLoaded(currentView());
}

function onRetry() {
	const view = currentView();
	if (view.kind === 'mix') return void loadMix(view.playlistId, true);
	void ensureLoaded(view, true);
}

function routeUiEvent(eventId: string, value: unknown) {
	const [kind, ...rest] = eventId.split(':');
	const arg = rest.join(':');
	switch (kind) {
		case 'typing':
			return onTyping(value);
		case 'search': {
			const query = textOf(value);
			if (query) runSearch(query);
			return;
		}
		case 'recent': {
			const query = recentSearches()[Number(arg)];
			if (query) runSearch(query);
			return;
		}
		case 'clearRecent':
			forgetSearches();
			return publishScreen();
		case 'nav':
			if (SECTIONS.some((s) => s.id === arg)) open({ kind: 'section', id: arg as SectionId });
			return;
		case 'go': {
			const view = destinations.get(arg);
			if (view) open(view);
			return;
		}
		case 'more':
			return void loadMore(arg);
		case 'back':
			return onBack();
		case 'retry':
			return onRetry();
	}
}

// --- playback --------------------------------------------------------------

async function onResolveStream(
	sessionId: string,
	maxHeight?: number,
	codecs?: Parameters<typeof resolveStream>[2]
) {
	const stream = await resolveStream(sessionId, maxHeight, codecs);
	const item = known.get(sessionId);
	if (item) {
		rememberPlayed(item);
		publishDashboard();
		if (currentSection() === 'home' || currentSection() === 'recent') publishScreen();
	}
	return { ...stream, title: item?.title ?? stream.title };
}

// --- lifecycle -------------------------------------------------------------

let activated = false;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

function clearCaches() {
	pages.clear();
	searches.clear();
	filtered.clear();
	mixes.clear();
	failed.clear();
}

// YouTube may be unreachable when the app starts (the TV just booted, Wi-Fi
// is still joining), so connecting is retried until it works instead of
// leaving the app empty until it is restarted.
async function connect() {
	clearTimeout(retryTimer);
	try {
		await music.loadSession();
		connection = 'ready';
		publishScreen();
		await ensureLoaded(stack[0]);
		if (stack.length > 1) await ensureLoaded(currentView());
		publishDashboard();
	} catch (err) {
		log('error', `connecting failed: ${errorText(err)}`);
		connection = 'offline';
		publishScreen();
		retryTimer = setTimeout(() => void connect(), 15_000);
	}
}

const app = defineApp(() => ({
	async onActivate({ locale }) {
		t = textsFor(locale);
		music.setLocale(locale);
		activated = true;
		await loadHistory();
		publishScreen();
		publishDashboard();
		await connect();
	},

	// YouTube Music answers in the session's language and country, so a new
	// locale means a new session and everything fetched again.
	onLocale({ locale }) {
		t = textsFor(locale);
		const changed = music.setLocale(locale);
		if (!activated) return;
		if (changed && connection === 'ready') {
			clearCaches();
			connection = 'connecting';
			void connect();
		}
		publishScreen();
	},

	// Shelves change during the day; a stale home is fetched again.
	onRefreshDashboard() {
		if (connection !== 'ready') return;
		void ensureLoaded({ kind: 'section', id: 'home' });
	},

	onUiEvent(event) {
		if (event.screenId === SCREEN_ID) routeUiEvent(event.eventId, event.value);
	},

	resolveStream: ({ sessionId, maxHeight, codecs }) =>
		onResolveStream(sessionId, maxHeight, codecs),

	resolveNext: ({ sessionId, context }) => resolveNext(sessionId, context)
}));
