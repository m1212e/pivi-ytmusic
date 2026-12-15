// Reads YouTube Music's raw InnerTube responses (the WEB_REMIX client that
// music.youtube.com itself uses) into the few shapes this app shows: items,
// shelves of items, pages with a header and a track list, search results and
// play queues.
//
// This walks the JSON itself instead of using youtubei.js's parser classes:
// those throw on renderers they don't know and drop fields (ids of list items
// whose type they can't classify, artists of trending videos), and YouTube
// Music changes its renderers often. Every reader here tolerates missing
// fields and unknown renderers, and the fixtures in fixtures/ pin the shapes.
//
// No protocol code in here, so all of it is unit tested.

export type ItemKind =
	| 'song'
	| 'video'
	| 'episode'
	| 'album'
	| 'playlist'
	| 'artist'
	| 'podcast'
	| 'mix'
	| 'page';

/** Something a card can show: playable (song, video, episode) or a page to open. */
export type Item = {
	kind: ItemKind;
	// The video id for playable kinds, the browse id for pages (album, playlist,
	// artist, podcast, page), the playlist id for a mix.
	id: string;
	title: string;
	subtitle: string;
	thumbnailUrl?: string;
	// Browse params, for a `page` item that needs them (a chart, a genre).
	params?: string;
	// The list a playable item was shown as part of (an album, a chart).
	playlistId?: string;
	// "3:45", shown as the card's badge.
	duration?: string;
};

export type BrowseTarget = { browseId: string; params?: string };

export type Shelf = {
	title: string;
	items: Item[];
	// Where its "More" leads: a page to browse, or a filtered search.
	more?: BrowseTarget | { query: string; params: string };
};

/** A chip or a navigation button that opens another browse page. */
export type Link = { title: string } & BrowseTarget;

export type Page = {
	title?: string;
	subtitle?: string;
	description?: string;
	thumbnailUrl?: string;
	// What the header's Play button plays through, a playlist id.
	playlistId?: string;
	// A mix of this artist or album (watchPlaylistEndpoint), for "Radio".
	radioPlaylistId?: string;
	// The artist line of an album's header.
	artist?: string;
	// Tracks or episodes listed on the page itself (an album, a playlist).
	tracks: Item[];
	shelves: Shelf[];
	// Mood chips (home) and navigation buttons (explore).
	links: Link[];
	// Token for more tracks (or more shelves on a feed), undefined once done.
	continuation?: string;
};

export type SearchFilter = { title: string; query: string; params: string };

export type SearchResults = {
	// The best match YouTube Music puts first, and what its card lists with it.
	top?: Item;
	related: Item[];
	// The older layout: a titled shelf per category.
	shelves: Shelf[];
	// The current layout: one list mixing every kind, ranked.
	items: Item[];
	// Chips that narrow the search to one kind (songs, albums, …).
	filters: SearchFilter[];
	// A filtered search is one long list that pages.
	continuation?: string;
	// "Did you mean" or "Showing results for".
	correctedQuery?: string;
};

// --- JSON helpers ----------------------------------------------------------

type Obj = Record<string, unknown>;

function obj(value: unknown): Obj | undefined {
	return value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : undefined;
}

function arr(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

function str(value: unknown): string | undefined {
	return typeof value === 'string' && value ? value : undefined;
}

/** Follows a path of keys and array indexes, undefined as soon as one is missing. */
export function dig(value: unknown, ...path: (string | number)[]): unknown {
	let current = value;
	for (const key of path) {
		if (typeof key === 'number') current = arr(current)[key];
		else current = obj(current)?.[key];
		if (current === undefined) return undefined;
	}
	return current;
}

type Run = { text?: string; navigationEndpoint?: unknown };

function runsOf(text: unknown): Run[] {
	return arr(obj(text)?.runs).filter((run): run is Run => !!obj(run));
}

/** The plain text of a `{ runs }` or `{ simpleText }` text object. */
export function textOf(text: unknown): string {
	const simple = str(obj(text)?.simpleText);
	if (simple) return simple;
	return runsOf(text)
		.map((run) => run.text ?? '')
		.join('');
}

/** Calls `visit` for every object in a JSON tree, depth first. */
export function walk(value: unknown, visit: (node: Obj) => void) {
	const stack: unknown[] = [value];
	while (stack.length > 0) {
		const node = stack.pop();
		if (Array.isArray(node)) {
			for (let i = node.length - 1; i >= 0; i--) stack.push(node[i]);
		} else if (node && typeof node === 'object') {
			visit(node as Obj);
			const values = Object.values(node);
			for (let i = values.length - 1; i >= 0; i--) stack.push(values[i]);
		}
	}
}

// --- thumbnails ------------------------------------------------------------

const VIDEO_ID = /^[\w-]{11}$/;

/** A video's 16:9 thumbnail, large enough for a TV card. */
export function videoThumbnail(videoId: string): string {
	return `https://i.ytimg.com/vi/${videoId}/hq720.jpg`;
}

/** A smaller thumbnail every video has, for when hq720 doesn't exist. */
export function thumbnailFallback(url: string | undefined): string | undefined {
	const match = url && /^https:\/\/i\.ytimg\.com\/vi\/([\w-]{11})\//.exec(url);
	return match ? `https://i.ytimg.com/vi/${match[1]}/mqdefault.jpg` : undefined;
}

// Google's image server takes the size in the URL (`=w120-h120-l90-rj`,
// `=s192`), so a small list thumbnail becomes a sharp one by asking for more.
function sharper(url: string): string {
	return url
		.replace(/=w\d+-h\d+(-[\w-]*)?$/, '=w544-h544$1')
		.replace(/=s\d+(-[\w-]*)?$/, '=s544$1');
}

function bestThumbnail(renderer: unknown): string | undefined {
	const thumbnails = arr(
		dig(renderer, 'musicThumbnailRenderer', 'thumbnail', 'thumbnails') ??
			dig(renderer, 'thumbnails') ??
			dig(renderer, 'croppedSquareThumbnailRenderer', 'thumbnail', 'thumbnails')
	);
	const last = str(obj(thumbnails.at(-1))?.url);
	if (!last) return undefined;
	const url = last.startsWith('//') ? `https:${last}` : last;
	// Video thumbnails in lists are 4:3 with black bars (hqdefault), the
	// 16:9 one at the same address fits the card.
	const video = /^https:\/\/i\.ytimg\.com\/vi\/([\w-]{11})\//.exec(url);
	if (video) return videoThumbnail(video[1]);
	return sharper(url);
}

// --- endpoints -------------------------------------------------------------

type Target =
	| { kind: 'song' | 'video' | 'episode'; id: string; playlistId?: string }
	| { kind: 'album' | 'playlist' | 'artist' | 'podcast' | 'page'; id: string; params?: string }
	| { kind: 'mix'; id: string };

const VIDEO_KINDS: Record<string, 'song' | 'video' | 'episode'> = {
	MUSIC_VIDEO_TYPE_ATV: 'song',
	MUSIC_VIDEO_TYPE_OFFICIAL_SOURCE_MUSIC: 'song',
	MUSIC_VIDEO_TYPE_PRIVATELY_OWNED_TRACK: 'song',
	MUSIC_VIDEO_TYPE_PODCAST_EPISODE: 'episode'
};

const PAGE_KINDS: Record<string, 'album' | 'playlist' | 'artist' | 'podcast'> = {
	MUSIC_PAGE_TYPE_ALBUM: 'album',
	MUSIC_PAGE_TYPE_AUDIOBOOK: 'album',
	MUSIC_PAGE_TYPE_PLAYLIST: 'playlist',
	MUSIC_PAGE_TYPE_ARTIST: 'artist',
	MUSIC_PAGE_TYPE_USER_CHANNEL: 'artist',
	MUSIC_PAGE_TYPE_LIBRARY_ARTIST: 'artist',
	MUSIC_PAGE_TYPE_PODCAST_SHOW_DETAIL_PAGE: 'podcast'
};

/** What an endpoint leads to, if it is one this app can follow. */
export function targetOf(endpoint: unknown): Target | undefined {
	const watch = obj(dig(endpoint, 'watchEndpoint'));
	const videoId = str(watch?.videoId);
	if (videoId && VIDEO_ID.test(videoId)) {
		const type = str(
			dig(watch, 'watchEndpointMusicSupportedConfigs', 'watchEndpointMusicConfig', 'musicVideoType')
		);
		return {
			kind: VIDEO_KINDS[type ?? ''] ?? 'video',
			id: videoId,
			playlistId: str(watch?.playlistId)
		};
	}
	const mix = str(dig(endpoint, 'watchPlaylistEndpoint', 'playlistId'));
	if (mix) return { kind: 'mix', id: mix };
	const browse = obj(dig(endpoint, 'browseEndpoint'));
	const browseId = str(browse?.browseId);
	if (!browseId) return undefined;
	const pageType = str(
		dig(
			browse,
			'browseEndpointContextSupportedConfigs',
			'browseEndpointContextMusicConfig',
			'pageType'
		)
	);
	// An episode's own page; its video id is the browse id without "MPED".
	if (pageType === 'MUSIC_PAGE_TYPE_NON_MUSIC_AUDIO_TRACK_PAGE' && browseId.startsWith('MPED')) {
		const id = browseId.slice(4);
		return VIDEO_ID.test(id) ? { kind: 'episode', id } : undefined;
	}
	const kind = PAGE_KINDS[pageType ?? ''] ?? 'page';
	return { kind, id: browseId, params: str(browse?.params) };
}

function playButtonEndpoint(overlay: unknown): unknown {
	return dig(
		overlay,
		'musicItemThumbnailOverlayRenderer',
		'content',
		'musicPlayButtonRenderer',
		'playNavigationEndpoint'
	);
}

// --- items -----------------------------------------------------------------

const DURATION = /^\d{1,2}(:\d{2}){1,2}$/;
const SEPARATOR = ' • ';

function cleanSubtitle(parts: string[]): string {
	return parts
		.flatMap((part) => part.split(SEPARATOR))
		.map((part) => part.trim())
		.filter((part) => part && !DURATION.test(part))
		.join(SEPARATOR);
}

function durationIn(texts: string[]): string | undefined {
	for (const text of texts) {
		const found = text.split(SEPARATOR).find((part) => DURATION.test(part.trim()));
		if (found) return found.trim();
	}
	return undefined;
}

function toItem(
	target: Target,
	title: string,
	subtitle: string,
	thumbnailUrl: string | undefined,
	duration?: string
): Item {
	const item: Item = { kind: target.kind, id: target.id, title, subtitle };
	if (thumbnailUrl) item.thumbnailUrl = thumbnailUrl;
	if ('playlistId' in target && target.playlistId) item.playlistId = target.playlistId;
	if ('params' in target && target.params) item.params = target.params;
	if (duration) item.duration = duration;
	return item;
}

// A card in a carousel: album, playlist, artist or video.
function twoRowItem(renderer: Obj): Item | undefined {
	const title = textOf(renderer.title);
	const target =
		targetOf(renderer.navigationEndpoint) ??
		targetOf(runsOf(renderer.title)[0]?.navigationEndpoint) ??
		targetOf(playButtonEndpoint(renderer.thumbnailOverlay));
	if (!target || !title) return undefined;
	const subtitle = textOf(renderer.subtitle);
	return toItem(
		target,
		title,
		cleanSubtitle([subtitle]),
		bestThumbnail(renderer.thumbnailRenderer),
		durationIn([subtitle])
	);
}

// A row in a list: a song of an album, a search result, a chart entry.
function listItem(renderer: Obj): Item | undefined {
	// Greyed out rows are tracks YouTube Music won't play here (not available
	// in this country); they have no link either.
	if (renderer.musicItemRendererDisplayPolicy === 'MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT')
		return undefined;
	const columns = arr(renderer.flexColumns).map((column) =>
		dig(column, 'musicResponsiveListItemFlexColumnRenderer', 'text')
	);
	const title = textOf(columns[0]);
	const videoId = str(dig(renderer, 'playlistItemData', 'videoId'));
	const target =
		targetOf(renderer.navigationEndpoint) ??
		targetOf(runsOf(columns[0])[0]?.navigationEndpoint) ??
		targetOf(playButtonEndpoint(renderer.overlay)) ??
		(videoId && VIDEO_ID.test(videoId) ? ({ kind: 'song', id: videoId } as const) : undefined);
	if (!target || !title) return undefined;
	const rest = columns.slice(1).map(textOf).filter(Boolean);
	const fixed = arr(renderer.fixedColumns).map((column) =>
		textOf(dig(column, 'musicResponsiveListItemFixedColumnRenderer', 'text'))
	);
	return toItem(
		target,
		title,
		cleanSubtitle(rest),
		bestThumbnail(renderer.thumbnail),
		durationIn([...fixed, ...rest])
	);
}

// A podcast episode with its show and description.
function multiRowItem(renderer: Obj): Item | undefined {
	const title = textOf(renderer.title);
	const target =
		targetOf(renderer.onTap) ??
		targetOf(runsOf(renderer.title)[0]?.navigationEndpoint) ??
		targetOf(playButtonEndpoint(renderer.overlay));
	if (!target || !title) return undefined;
	const show = textOf(renderer.secondTitle);
	const subtitle = cleanSubtitle([show, textOf(renderer.subtitle)].filter(Boolean));
	const duration = textOf(
		dig(renderer, 'playbackProgress', 'musicPlaybackProgressRenderer', 'durationText')
	)
		.replace(/^\s*•\s*/, '')
		.trim();
	return toItem(target, title, subtitle, bestThumbnail(renderer.thumbnail), duration || undefined);
}

// A row of the queue (watch next / radio).
function queueItem(renderer: Obj): Item | undefined {
	const videoId = str(renderer.videoId);
	const title = textOf(renderer.title);
	if (!videoId || !VIDEO_ID.test(videoId) || !title) return undefined;
	const target = targetOf(renderer.navigationEndpoint);
	const kind = target && target.kind !== 'mix' && 'playlistId' in target ? target.kind : 'song';
	const byline = textOf(renderer.longBylineText) || textOf(renderer.shortBylineText);
	return toItem(
		{ kind, id: videoId },
		title,
		cleanSubtitle([byline]),
		bestThumbnail(renderer.thumbnail),
		textOf(renderer.lengthText) || undefined
	);
}

/** The item a renderer wrapper (`{ musicTwoRowItemRenderer: … }`) describes, if any. */
export function itemOf(entry: unknown): Item | undefined {
	const o = obj(entry);
	if (!o) return undefined;
	const twoRow = obj(o.musicTwoRowItemRenderer);
	if (twoRow) return twoRowItem(twoRow);
	const list = obj(o.musicResponsiveListItemRenderer);
	if (list) return listItem(list);
	const multi = obj(o.musicMultiRowListItemRenderer);
	if (multi) return multiRowItem(multi);
	const queue =
		obj(o.playlistPanelVideoRenderer) ??
		obj(
			dig(o, 'playlistPanelVideoWrapperRenderer', 'primaryRenderer', 'playlistPanelVideoRenderer')
		);
	if (queue) return queueItem(queue);
	return undefined;
}

function itemsOf(entries: unknown, fill = true): Item[] {
	const items = arr(entries).flatMap((entry) => itemOf(entry) ?? []);
	return fill ? withThumbnails(items) : items;
}

/**
 * Gives every playable item without a picture one: `art` (an album's cover,
 * for its tracks, which come without their own), else the video's frame.
 */
export function withThumbnails(items: Item[], art?: string): Item[] {
	for (const item of items) {
		if (item.thumbnailUrl || !isPlayable(item)) continue;
		item.thumbnailUrl = art ?? videoThumbnail(item.id);
	}
	return items;
}

// --- continuations ---------------------------------------------------------

function continuationIn(entries: unknown, renderer?: Obj): string | undefined {
	for (const entry of arr(entries)) {
		const token = str(
			dig(entry, 'continuationItemRenderer', 'continuationEndpoint', 'continuationCommand', 'token')
		);
		if (token) return token;
	}
	return str(dig(renderer?.continuations, 0, 'nextContinuationData', 'continuation'));
}

// --- browse pages ----------------------------------------------------------

function headerTitle(header: unknown): string {
	return (
		textOf(dig(header, 'musicCarouselShelfBasicHeaderRenderer', 'title')) ||
		textOf(dig(header, 'gridHeaderRenderer', 'title')) ||
		textOf(dig(header, 'musicShelfRenderer', 'title'))
	);
}

function moreOf(header: unknown): BrowseTarget | undefined {
	const endpoint =
		dig(
			header,
			'musicCarouselShelfBasicHeaderRenderer',
			'moreContentButton',
			'buttonRenderer',
			'navigationEndpoint'
		) ??
		dig(header, 'musicCarouselShelfBasicHeaderRenderer', 'title', 'runs', 0, 'navigationEndpoint');
	const browse = obj(dig(endpoint, 'browseEndpoint'));
	const browseId = str(browse?.browseId);
	return browseId ? { browseId, params: str(browse?.params) } : undefined;
}

function linkOf(entry: unknown): Link | undefined {
	const button = obj(dig(entry, 'musicNavigationButtonRenderer'));
	const chip = obj(dig(entry, 'chipCloudChipRenderer'));
	const title = textOf(button?.buttonText ?? chip?.text);
	const browse = obj(dig(button?.clickCommand ?? chip?.navigationEndpoint, 'browseEndpoint'));
	const browseId = str(browse?.browseId);
	return title && browseId ? { title, browseId, params: str(browse?.params) } : undefined;
}

type Collected = Pick<Page, 'tracks' | 'shelves' | 'links' | 'continuation' | 'description'>;

function collectSection(section: unknown, into: Collected) {
	const carousel = obj(dig(section, 'musicCarouselShelfRenderer'));
	if (carousel) {
		const items = itemsOf(carousel.contents);
		const links = arr(carousel.contents).flatMap((entry) => linkOf(entry) ?? []);
		into.links.push(...links);
		if (items.length > 0)
			into.shelves.push({
				title: headerTitle(carousel.header),
				items,
				more: moreOf(carousel.header)
			});
		return;
	}
	const shelf =
		obj(dig(section, 'musicShelfRenderer')) ?? obj(dig(section, 'musicPlaylistShelfRenderer'));
	if (shelf) {
		// Filled in by parseBrowse, with the cover once the header is known.
		const items = itemsOf(shelf.contents, false);
		into.tracks.push(...items);
		into.continuation ??= continuationIn(shelf.contents, shelf);
		return;
	}
	const grid = obj(dig(section, 'gridRenderer'));
	if (grid) {
		const items = itemsOf(grid.items);
		into.links.push(...arr(grid.items).flatMap((entry) => linkOf(entry) ?? []));
		if (items.length > 0) into.shelves.push({ title: headerTitle(grid.header), items });
		return;
	}
	const description = obj(dig(section, 'musicDescriptionShelfRenderer'));
	if (description) {
		into.description ??= textOf(description.description) || undefined;
		return;
	}
	const chips = obj(dig(section, 'chipCloudRenderer'));
	if (chips) into.links.push(...arr(chips.chips).flatMap((chip) => linkOf(chip) ?? []));
}

function sectionLists(data: unknown): unknown[] {
	const single = dig(
		data,
		'contents',
		'singleColumnBrowseResultsRenderer',
		'tabs',
		0,
		'tabRenderer',
		'content',
		'sectionListRenderer'
	);
	const twoColumn = dig(data, 'contents', 'twoColumnBrowseResultsRenderer');
	return [
		single,
		dig(twoColumn, 'tabs', 0, 'tabRenderer', 'content', 'sectionListRenderer'),
		dig(twoColumn, 'secondaryContents', 'sectionListRenderer')
	].filter(Boolean);
}

function headerEndpoints(header: Obj): unknown[] {
	const endpoints: unknown[] = [];
	// The artist header's Mix comes first: it is the radio to offer.
	const radio = dig(header, 'startRadioButton', 'buttonRenderer', 'navigationEndpoint');
	if (radio) endpoints.push(radio);
	walk([header.buttons, header.playButton], (node) => {
		if (node.playNavigationEndpoint) endpoints.push(node.playNavigationEndpoint);
		if (node.navigationEndpoint) endpoints.push(node.navigationEndpoint);
	});
	return endpoints;
}

function readHeader(header: Obj | undefined, page: Page) {
	if (!header) return;
	page.title = textOf(header.title) || undefined;
	page.artist = textOf(header.straplineTextOne) || undefined;
	const subtitle = [
		textOf(header.subtitle),
		textOf(header.straplineTextOne),
		textOf(header.secondSubtitle),
		textOf(header.monthlyListenerCount)
	].filter(Boolean);
	page.subtitle = subtitle.length ? cleanSubtitle(subtitle) : undefined;
	page.description =
		textOf(dig(header, 'description', 'musicDescriptionShelfRenderer', 'description')) ||
		textOf(header.description) ||
		undefined;
	page.thumbnailUrl = bestThumbnail(header.thumbnail) ?? bestThumbnail(header.foregroundThumbnail);
	for (const endpoint of headerEndpoints(header)) {
		page.playlistId ??= str(dig(endpoint, 'watchEndpoint', 'playlistId'));
		page.radioPlaylistId ??= str(dig(endpoint, 'watchPlaylistEndpoint', 'playlistId'));
	}
}

/** A browse page: home, explore, charts, an album, a playlist, an artist, a podcast. */
export function parseBrowse(data: unknown): Page {
	const page: Page = { tracks: [], shelves: [], links: [] };
	const header = obj(dig(data, 'header'));
	readHeader(header ? obj(Object.values(header)[0]) : undefined, page);
	for (const list of sectionLists(data)) {
		for (const section of arr(obj(list)?.contents)) {
			// Albums and playlists put their header first in the tab itself.
			const responsiveHeader =
				obj(dig(section, 'musicResponsiveHeaderRenderer')) ??
				obj(
					dig(
						section,
						'musicEditablePlaylistDetailHeaderRenderer',
						'header',
						'musicResponsiveHeaderRenderer'
					)
				);
			if (responsiveHeader) readHeader(responsiveHeader, page);
			else collectSection(section, page);
		}
		// A feed (home) pages through whole shelves.
		page.continuation ??= continuationIn([], obj(list));
	}
	// An album's tracks come without a cover or an artist of their own.
	withThumbnails(page.tracks, page.thumbnailUrl);
	if (page.artist) {
		const artist = page.artist;
		for (const track of page.tracks) {
			if (!track.subtitle.includes(artist))
				track.subtitle = cleanSubtitle([artist, track.subtitle]);
		}
	}
	// Chips sit in the section list's own header on home.
	walk(dig(data, 'contents'), (node) => {
		const chip = obj(node.chipCloudChipRenderer);
		if (!chip) return;
		const link = linkOf(node);
		if (link && !page.links.some((l) => l.title === link.title)) page.links.push(link);
	});
	return page;
}

/** The next page of a page's tracks or shelves. */
export function parseBrowseContinuation(data: unknown): Collected {
	const into: Collected = { tracks: [], shelves: [], links: [] };
	const appended = arr(dig(data, 'onResponseReceivedActions')).flatMap((action) =>
		arr(dig(action, 'appendContinuationItemsAction', 'continuationItems'))
	);
	if (appended.length > 0) {
		into.tracks.push(...itemsOf(appended));
		into.continuation = continuationIn(appended);
		return into;
	}
	const contents = obj(dig(data, 'continuationContents'));
	const shelf =
		obj(contents?.musicPlaylistShelfContinuation) ?? obj(contents?.musicShelfContinuation);
	if (shelf) {
		into.tracks.push(...itemsOf(shelf.contents));
		into.continuation = continuationIn(shelf.contents, shelf);
		return into;
	}
	const sections = obj(contents?.sectionListContinuation);
	if (sections) {
		for (const section of arr(sections.contents)) collectSection(section, into);
		into.continuation = continuationIn([], sections);
	}
	return into;
}

// --- search ----------------------------------------------------------------

function topResult(card: Obj): Item | undefined {
	const title = textOf(card.title);
	const target =
		targetOf(card.onTap) ??
		targetOf(runsOf(card.title)[0]?.navigationEndpoint) ??
		targetOf(playButtonEndpoint(card.thumbnailOverlay));
	if (!target || !title) return undefined;
	const subtitle = textOf(card.subtitle);
	const item = toItem(
		target,
		title,
		cleanSubtitle([subtitle]),
		bestThumbnail(card.thumbnail),
		durationIn([subtitle])
	);
	return withThumbnails([item])[0];
}

function filterOf(chip: unknown): SearchFilter | undefined {
	const renderer = obj(dig(chip, 'chipCloudChipRenderer'));
	const search = obj(dig(renderer?.navigationEndpoint, 'searchEndpoint'));
	const title = textOf(renderer?.text);
	const query = str(search?.query);
	const params = str(search?.params);
	return title && query && params ? { title, query, params } : undefined;
}

/** Search results, unfiltered (a shelf per category, or one ranked list) or filtered. */
export function parseSearch(data: unknown): SearchResults {
	const results: SearchResults = { related: [], shelves: [], items: [], filters: [] };
	const tabs = arr(dig(data, 'contents', 'tabbedSearchResultsRenderer', 'tabs'));
	const selected = tabs.find((tab) => dig(tab, 'tabRenderer', 'selected')) ?? tabs[0];
	const list = obj(dig(selected, 'tabRenderer', 'content', 'sectionListRenderer'));
	results.filters = arr(dig(list?.header, 'chipCloudRenderer', 'chips')).flatMap(
		(chip) => filterOf(chip) ?? []
	);
	for (const section of arr(list?.contents)) {
		const card = obj(dig(section, 'musicCardShelfRenderer'));
		if (card) {
			results.top ??= topResult(card);
			results.related.push(...itemsOf(card.contents));
			continue;
		}
		const shelf = obj(dig(section, 'musicShelfRenderer'));
		if (shelf) {
			const items = itemsOf(shelf.contents);
			const search = obj(dig(shelf, 'bottomEndpoint', 'searchEndpoint'));
			const query = str(search?.query);
			const params = str(search?.params);
			if (items.length > 0) {
				results.shelves.push({
					title: textOf(shelf.title),
					items,
					more: query && params ? { query, params } : undefined
				});
			}
			results.continuation ??= continuationIn(shelf.contents, shelf);
			continue;
		}
		const itemSection = obj(dig(section, 'itemSectionRenderer'));
		if (itemSection) results.items.push(...itemsOf(itemSection.contents));
		walk(section, (node) => {
			const corrected = obj(node.showingResultsForRenderer) ?? obj(node.didYouMeanRenderer);
			if (!corrected || results.correctedQuery) return;
			const text = textOf(corrected.correctedQuery);
			if (text) results.correctedQuery = text;
		});
	}
	results.continuation ??= continuationIn([], list);
	return results;
}

/** The next page of a filtered search. */
export function parseSearchContinuation(data: unknown): { items: Item[]; continuation?: string } {
	const shelf = obj(dig(data, 'continuationContents', 'musicShelfContinuation'));
	if (shelf)
		return { items: itemsOf(shelf.contents), continuation: continuationIn(shelf.contents, shelf) };
	const appended = arr(dig(data, 'onResponseReceivedCommands'))
		.concat(arr(dig(data, 'onResponseReceivedActions')))
		.flatMap((action) => arr(dig(action, 'appendContinuationItemsAction', 'continuationItems')));
	return { items: itemsOf(appended), continuation: continuationIn(appended) };
}

/** The search box's suggestions, as plain text. */
export function parseSuggestions(data: unknown): string[] {
	const texts: string[] = [];
	walk(data, (node) => {
		const suggestion = obj(node.searchSuggestionRenderer);
		if (!suggestion) return;
		const text = textOf(suggestion.suggestion);
		if (text && !texts.includes(text)) texts.push(text);
	});
	return texts;
}

// --- queue -----------------------------------------------------------------

/** The play queue of a watch-next response: an album, a playlist or a radio. */
export function parseQueue(data: unknown): { items: Item[]; continuation?: string } {
	let panel: Obj | undefined;
	walk(data, (node) => {
		panel ??= obj(node.playlistPanelRenderer);
	});
	const items: Item[] = [];
	const seen = new Set<string>();
	// Only each entry's own track: a wrapper's `counterpart` is the same song
	// as a music video, which would otherwise play twice in a row.
	for (const entry of arr(panel?.contents)) {
		const renderer =
			obj(dig(entry, 'playlistPanelVideoRenderer')) ??
			obj(
				dig(
					entry,
					'playlistPanelVideoWrapperRenderer',
					'primaryRenderer',
					'playlistPanelVideoRenderer'
				)
			);
		const item = renderer && queueItem(renderer);
		if (item && !seen.has(item.id)) {
			seen.add(item.id);
			items.push(item);
		}
	}
	const continuation =
		str(dig(panel?.continuations, 0, 'nextRadioContinuationData', 'continuation')) ??
		str(dig(panel?.continuations, 0, 'nextContinuationData', 'continuation'));
	return { items: withThumbnails(items), continuation };
}

/** Every playable item of a page: its tracks first, then its shelves. */
export function playableItems(page: Pick<Page, 'tracks' | 'shelves'>): Item[] {
	const seen = new Set<string>();
	return [...page.tracks, ...page.shelves.flatMap((shelf) => shelf.items)].filter((item) => {
		if (!isPlayable(item) || seen.has(item.id)) return false;
		seen.add(item.id);
		return true;
	});
}

export function isPlayable(item: Pick<Item, 'kind'>): boolean {
	return item.kind === 'song' || item.kind === 'video' || item.kind === 'episode';
}
