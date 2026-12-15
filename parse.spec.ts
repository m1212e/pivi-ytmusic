import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	parseBrowse,
	parseBrowseContinuation,
	parseQueue,
	parseSearch,
	parseSuggestions,
	playableItems,
	targetOf,
	type Item
} from './parse';

// Responses recorded from music.youtube.com's API (menus and tracking
// stripped, long lists cut to their first entries and their last).
function fixture(name: string): unknown {
	return JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
}

const VIDEO_ID = /^[\w-]{11}$/;

function expectWellFormed(items: Item[]) {
	for (const item of items) {
		expect(item.title).not.toBe('');
		expect(item.id).not.toBe('');
		if (item.kind === 'song' || item.kind === 'video' || item.kind === 'episode') {
			expect(item.id).toMatch(VIDEO_ID);
			expect(item.thumbnailUrl).toMatch(/^https:\/\//);
		}
	}
}

describe('parseBrowse', () => {
	it('reads the explore page into shelves and navigation links', () => {
		const page = parseBrowse(fixture('browse-explore'));
		expect(page.links.map((link) => link.browseId)).toEqual([
			'FEmusic_new_releases',
			'FEmusic_charts',
			'FEmusic_non_music_audio'
		]);
		const trending = page.shelves.find((shelf) => shelf.title === 'Trending');
		expect(trending?.items.length).toBeGreaterThan(5);
		// The trending list's rows carry the artist in their second column,
		// which the old parser lost (every card said "YouTube Music").
		expect(trending?.items[0]).toMatchObject({
			kind: 'video',
			id: 'mSeXTKI8Dzs',
			subtitle: 'YoungBoy Never Broke Again • 1.3M views'
		});
		expect(trending?.more).toEqual({ browseId: 'VLOLAK5uy_kNWGJvgWVqlt5LsFDL9Sdluly4M8TvGkM' });
		for (const shelf of page.shelves) expectWellFormed(shelf.items);
	});

	it('reads podcast episodes with their show and length', () => {
		const page = parseBrowse(fixture('browse-explore'));
		const episode = page.shelves[0].items[0];
		expect(episode.kind).toBe('episode');
		expect(episode.subtitle.startsWith('Nightcap')).toBe(true);
		expect(episode.duration).toBe('3 hr 3 min');
	});

	it('reads the home chips as links', () => {
		const page = parseBrowse(fixture('browse-home'));
		expect(page.links.map((link) => link.title)).toContain('Relax');
		expect(page.links.every((link) => link.browseId === 'FEmusic_home' && link.params)).toBe(true);
	});

	it('reads a playlist: header, play target and tracks with durations', () => {
		const page = parseBrowse(fixture('browse-playlist'));
		expect(page.title).toBe('Top 100 Songs United States');
		expect(page.description).toContain('ranking');
		expect(page.playlistId).toBe('PL4fGSI1pDJn6O1LS0XSdF3RyO0Rq_LDeI');
		expect(page.thumbnailUrl).toMatch(/=s544$/);
		expect(page.tracks.length).toBeGreaterThanOrEqual(3);
		expect(page.tracks[0]).toMatchObject({
			id: 'gset79KMmt0',
			title: 'Snowman',
			subtitle: 'Sia',
			duration: '2:53'
		});
		expectWellFormed(page.tracks);
	});

	it('leaves out tracks YouTube Music greys out', () => {
		const page = parseBrowse(fixture('browse-playlist'));
		expect(page.tracks.map((track) => track.title)).not.toContain(
			'All I Want for Christmas Is You (Make My Wish Come True Edition)'
		);
	});

	it('reads an artist: header, radio and shelves', () => {
		const page = parseBrowse(fixture('browse-artist'));
		expect(page.title).toBe('Queen');
		expect(page.subtitle).toBe('151M monthly audience');
		expect(page.radioPlaylistId).toBe('RDEMbHaAxpOZhcVmmF6I3y0siA');
		expect(page.shelves.map((shelf) => shelf.title)).toContain('Videos');
		expect(page.description).toContain('British rock band');
		for (const shelf of page.shelves) expectWellFormed(shelf.items);
	});

	it('reads charts with playlists and artists', () => {
		const page = parseBrowse(fixture('browse-charts'));
		const artists = page.shelves.find((shelf) => shelf.title === 'Top artists');
		expect(artists?.items[0]).toMatchObject({ kind: 'artist', id: 'UC0kxNxFQCK6d2spPz5Sme7Q' });
		const charts = page.shelves.find((shelf) => shelf.title === 'Video charts');
		expect(
			charts?.items.every((item) => item.kind === 'playlist' && item.id.startsWith('VL'))
		).toBe(true);
	});

	it('reads a podcast and the next page of its episodes', () => {
		const page = parseBrowse(fixture('browse-podcast'));
		expect(page.title).toBe('The Joe Rogan Experience');
		expect(page.tracks.length).toBeGreaterThan(5);
		expect(page.tracks.every((item) => item.kind === 'episode')).toBe(true);
		expect(page.continuation).toBeTruthy();
		const more = parseBrowseContinuation(fixture('browse-podcast-more'));
		expect(more.tracks.length).toBeGreaterThan(5);
		expect(more.tracks.every((item) => item.kind === 'episode')).toBe(true);
		expect(more.tracks[0].id).not.toBe(page.tracks[0].id);
	});

	it('gives album tracks the cover and the artist', () => {
		const page = parseBrowse(ALBUM);
		expect(page.title).toBe('Discovery');
		expect(page.artist).toBe('Daft Punk');
		expect(page.playlistId).toBe('OLAK5uy_album');
		expect(page.tracks).toEqual([
			{
				kind: 'song',
				id: 'FGBhQbmPwH8',
				title: 'One More Time',
				subtitle: 'Daft Punk • 500M plays',
				playlistId: 'OLAK5uy_album',
				duration: '5:21',
				thumbnailUrl: 'https://lh3.googleusercontent.com/cover=w544-h544-l90-rj'
			}
		]);
	});
});

describe('targetOf', () => {
	it('tells songs, videos, episodes, pages and mixes apart', () => {
		const watch = (type: string) => ({
			watchEndpoint: {
				videoId: 'abcdefghijk',
				watchEndpointMusicSupportedConfigs: { watchEndpointMusicConfig: { musicVideoType: type } }
			}
		});
		expect(targetOf(watch('MUSIC_VIDEO_TYPE_ATV'))?.kind).toBe('song');
		expect(targetOf(watch('MUSIC_VIDEO_TYPE_OMV'))?.kind).toBe('video');
		expect(targetOf(watch('MUSIC_VIDEO_TYPE_PODCAST_EPISODE'))?.kind).toBe('episode');
		expect(targetOf({ watchPlaylistEndpoint: { playlistId: 'RDAMVMx' } })).toEqual({
			kind: 'mix',
			id: 'RDAMVMx'
		});
		const browse = (pageType: string, browseId: string) => ({
			browseEndpoint: {
				browseId,
				browseEndpointContextSupportedConfigs: { browseEndpointContextMusicConfig: { pageType } }
			}
		});
		expect(targetOf(browse('MUSIC_PAGE_TYPE_ALBUM', 'MPREb_x'))?.kind).toBe('album');
		expect(
			targetOf(browse('MUSIC_PAGE_TYPE_NON_MUSIC_AUDIO_TRACK_PAGE', 'MPEDabcdefghijk'))
		).toEqual({
			kind: 'episode',
			id: 'abcdefghijk'
		});
		expect(targetOf({ browseEndpoint: { browseId: 'FEmusic_charts', params: 'p' } })).toEqual({
			kind: 'page',
			id: 'FEmusic_charts',
			params: 'p'
		});
		expect(targetOf({ urlEndpoint: { url: 'https://example.com' } })).toBeUndefined();
	});
});

describe('parseSearch', () => {
	it('reads the current layout: top result, filters and one ranked list', () => {
		const results = parseSearch(SEARCH);
		expect(results.top).toMatchObject({ kind: 'song', id: 'U4OZHCW1iCk', duration: '5:22' });
		expect(results.related.map((item) => item.id)).toEqual(['n6RTF4OPzf8']);
		expect(results.filters).toEqual([
			{ title: 'Songs', query: 'daft punk', params: 'EgWKAQIIAWo' }
		]);
		expect(results.items.map((item) => item.kind)).toEqual(['artist', 'album']);
		expect(results.items[0]).toMatchObject({
			id: 'UCRr1xG_2WIDs18a6cIiCxeA',
			subtitle: 'Artist • 65M monthly audience'
		});
	});

	it('reads the older layout: a shelf per category with its own "more"', () => {
		const results = parseSearch(SEARCH_SHELVES);
		expect(results.shelves).toHaveLength(1);
		expect(results.shelves[0]).toMatchObject({
			title: 'Songs',
			more: { query: 'queen', params: 'EgWKAQIIAWo' }
		});
		expect(results.shelves[0].items[0]).toMatchObject({
			kind: 'song',
			id: 'fJ9rUzIMcZQ',
			duration: '5:55'
		});
		expect(results.shelves[0].items[0].subtitle).toBe('Song • Queen • A Night at the Opera');
	});

	it('reads the corrected query', () => {
		expect(parseSearch(SEARCH_SHELVES).correctedQuery).toBe('queen');
	});
});

describe('parseQueue', () => {
	it('lists each entry once, without the music video counterparts', () => {
		const { items, continuation } = parseQueue(QUEUE);
		expect(items.map((item) => item.id)).toEqual(['kJQP7kiw5Fk', 'abcdefghijk']);
		expect(items[1]).toMatchObject({
			title: 'Second',
			subtitle: 'Artist • Album',
			duration: '3:10'
		});
		expect(continuation).toBe('radio-token');
	});
});

describe('parseSuggestions', () => {
	it('reads the suggestion texts', () => {
		expect(
			parseSuggestions({
				contents: [
					{
						searchSuggestionsSectionRenderer: {
							contents: [
								{
									searchSuggestionRenderer: {
										suggestion: { runs: [{ text: 'daft ' }, { text: 'punk', bold: true }] }
									}
								},
								{
									searchSuggestionRenderer: {
										suggestion: { runs: [{ text: 'daft punk discovery' }] }
									}
								},
								{ musicResponsiveListItemRenderer: {} }
							]
						}
					}
				]
			})
		).toEqual(['daft punk', 'daft punk discovery']);
	});
});

describe('playableItems', () => {
	it('lists tracks first and each video once', () => {
		const song = (id: string): Item => ({ kind: 'song', id, title: id, subtitle: '' });
		const album: Item = { kind: 'album', id: 'MPREb', title: 'a', subtitle: '' };
		expect(
			playableItems({
				tracks: [song('aaaaaaaaaaa')],
				shelves: [{ title: 's', items: [album, song('bbbbbbbbbbb'), song('aaaaaaaaaaa')] }]
			}).map((item) => item.id)
		).toEqual(['aaaaaaaaaaa', 'bbbbbbbbbbb']);
	});
});

// --- hand-written responses in the shapes music.youtube.com answers with ---

const text = (value: string, navigationEndpoint?: unknown) => ({
	runs: [{ text: value, ...(navigationEndpoint ? { navigationEndpoint } : {}) }]
});

const watch = (videoId: string, type: string, playlistId?: string) => ({
	watchEndpoint: {
		videoId,
		...(playlistId ? { playlistId } : {}),
		watchEndpointMusicSupportedConfigs: { watchEndpointMusicConfig: { musicVideoType: type } }
	}
});

const browse = (browseId: string, pageType: string) => ({
	browseEndpoint: {
		browseId,
		browseEndpointContextSupportedConfigs: { browseEndpointContextMusicConfig: { pageType } }
	}
});

const flex = (...columns: unknown[]) =>
	columns.map((column) => ({ musicResponsiveListItemFlexColumnRenderer: { text: column } }));

const thumb = (url: string) => ({
	musicThumbnailRenderer: { thumbnail: { thumbnails: [{ url }] } }
});

const ALBUM = {
	contents: {
		twoColumnBrowseResultsRenderer: {
			tabs: [
				{
					tabRenderer: {
						content: {
							sectionListRenderer: {
								contents: [
									{
										musicResponsiveHeaderRenderer: {
											title: text('Discovery'),
											subtitle: { runs: [{ text: 'Album' }, { text: ' • ' }, { text: '2001' }] },
											straplineTextOne: text('Daft Punk'),
											thumbnail: thumb('https://lh3.googleusercontent.com/cover=w120-h120-l90-rj'),
											buttons: [
												{
													musicPlayButtonRenderer: {
														playNavigationEndpoint: watch(
															'FGBhQbmPwH8',
															'MUSIC_VIDEO_TYPE_ATV',
															'OLAK5uy_album'
														)
													}
												}
											]
										}
									}
								]
							}
						}
					}
				}
			],
			secondaryContents: {
				sectionListRenderer: {
					contents: [
						{
							musicShelfRenderer: {
								contents: [
									{
										musicResponsiveListItemRenderer: {
											flexColumns: flex(
												text(
													'One More Time',
													watch('FGBhQbmPwH8', 'MUSIC_VIDEO_TYPE_ATV', 'OLAK5uy_album')
												),
												{},
												text('500M plays')
											),
											fixedColumns: [
												{ musicResponsiveListItemFixedColumnRenderer: { text: text('5:21') } }
											],
											playlistItemData: { videoId: 'FGBhQbmPwH8' }
										}
									}
								]
							}
						}
					]
				}
			}
		}
	}
};

const SEARCH = {
	contents: {
		tabbedSearchResultsRenderer: {
			tabs: [
				{
					tabRenderer: {
						selected: true,
						content: {
							sectionListRenderer: {
								header: {
									chipCloudRenderer: {
										chips: [
											{
												chipCloudChipRenderer: {
													text: text('Songs'),
													navigationEndpoint: {
														searchEndpoint: { query: 'daft punk', params: 'EgWKAQIIAWo' }
													}
												}
											}
										]
									}
								},
								contents: [
									{
										itemSectionRenderer: {
											contents: [{ messageRenderer: { text: text('About these results') } }]
										}
									},
									{
										musicCardShelfRenderer: {
											title: text(
												'One More Time (Radio Edit)',
												watch('U4OZHCW1iCk', 'MUSIC_VIDEO_TYPE_ATV')
											),
											subtitle: {
												runs: [
													{ text: 'Song' },
													{ text: ' • ' },
													{ text: 'Daft Punk' },
													{ text: ' • ' },
													{ text: '5:22' }
												]
											},
											thumbnail: thumb('https://lh3.googleusercontent.com/art=w120-h120-l90-rj'),
											contents: [
												{ messageRenderer: { text: text('Also on YouTube') } },
												{
													musicResponsiveListItemRenderer: {
														flexColumns: flex(
															text(
																'Daft Punk - One More Time',
																watch('n6RTF4OPzf8', 'MUSIC_VIDEO_TYPE_UGC')
															),
															text('Someone • 50M views')
														)
													}
												}
											]
										}
									},
									{
										itemSectionRenderer: {
											contents: [
												{
													musicResponsiveListItemRenderer: {
														navigationEndpoint: browse(
															'UCRr1xG_2WIDs18a6cIiCxeA',
															'MUSIC_PAGE_TYPE_ARTIST'
														),
														flexColumns: flex(
															text('Daft Punk'),
															text('Artist • 65M monthly audience')
														)
													}
												}
											]
										}
									},
									{
										itemSectionRenderer: {
											contents: [
												{
													musicResponsiveListItemRenderer: {
														navigationEndpoint: browse(
															'MPREb_7ltM34kr0mH',
															'MUSIC_PAGE_TYPE_ALBUM'
														),
														flexColumns: flex(text('Discovery'), text('Album • Daft Punk • 2001'))
													}
												}
											]
										}
									}
								]
							}
						}
					}
				},
				{ tabRenderer: { title: 'Library', content: { sectionListRenderer: { contents: [] } } } }
			]
		}
	}
};

const SEARCH_SHELVES = {
	contents: {
		tabbedSearchResultsRenderer: {
			tabs: [
				{
					tabRenderer: {
						content: {
							sectionListRenderer: {
								contents: [
									{
										itemSectionRenderer: {
											contents: [{ showingResultsForRenderer: { correctedQuery: text('queen') } }]
										}
									},
									{
										musicShelfRenderer: {
											title: text('Songs'),
											bottomEndpoint: { searchEndpoint: { query: 'queen', params: 'EgWKAQIIAWo' } },
											contents: [
												{
													musicResponsiveListItemRenderer: {
														flexColumns: flex(
															text(
																'Bohemian Rhapsody',
																watch('fJ9rUzIMcZQ', 'MUSIC_VIDEO_TYPE_ATV')
															),
															{
																runs: [
																	{ text: 'Song' },
																	{ text: ' • ' },
																	{
																		text: 'Queen',
																		navigationEndpoint: browse(
																			'UCiMhD4jzUqG-IgPzUmmytRQ',
																			'MUSIC_PAGE_TYPE_ARTIST'
																		)
																	},
																	{ text: ' • ' },
																	{ text: 'A Night at the Opera' },
																	{ text: ' • ' },
																	{ text: '5:55' }
																]
															}
														)
													}
												}
											]
										}
									}
								]
							}
						}
					}
				}
			]
		}
	}
};

const QUEUE = {
	contents: {
		singleColumnMusicWatchNextResultsRenderer: {
			tabbedRenderer: {
				watchNextTabbedResultsRenderer: {
					tabs: [
						{
							tabRenderer: {
								content: {
									musicQueueRenderer: {
										content: {
											playlistPanelRenderer: {
												contents: [
													{
														playlistPanelVideoWrapperRenderer: {
															primaryRenderer: {
																playlistPanelVideoRenderer: {
																	videoId: 'kJQP7kiw5Fk',
																	title: text('Despacito')
																}
															},
															counterpart: [
																{
																	counterpartRenderer: {
																		playlistPanelVideoRenderer: {
																			videoId: 'FXovf5dsRTw',
																			title: text('Despacito')
																		}
																	}
																}
															]
														}
													},
													{
														playlistPanelVideoRenderer: {
															videoId: 'abcdefghijk',
															title: text('Second'),
															longBylineText: {
																runs: [{ text: 'Artist' }, { text: ' • ' }, { text: 'Album' }]
															},
															lengthText: text('3:10')
														}
													}
												],
												continuations: [
													{ nextRadioContinuationData: { continuation: 'radio-token' } }
												]
											}
										}
									}
								}
							}
						}
					]
				}
			}
		}
	}
};
