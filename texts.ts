// The app's own words, in the languages it speaks. Everything else on screen
// (shelf titles, track names) comes from YouTube Music in the host's language.
import { pickLocale } from '@pivi/sdk/locale';

const en = {
	search: 'Search',
	searchPlaceholder: 'Songs, albums, artists, podcasts',
	home: 'Home',
	explore: 'Explore',
	newReleases: 'New releases',
	charts: 'Charts',
	podcasts: 'Podcasts',
	recentlyPlayed: 'Recently played',
	back: 'Back',
	play: 'Play',
	shuffle: 'Shuffle',
	radio: 'Radio',
	more: 'Show all',
	tryAgain: 'Try again',
	loadError: "Couldn't load this right now.",
	connecting: 'Connecting to YouTube Music…',
	offline: "Can't reach YouTube Music. Retrying…",
	nothingHere: 'Nothing here right now.',
	typeToSearch: 'Type something to search.',
	recentSearches: 'Recent searches',
	clearSearches: 'Clear recent searches',
	noResults: (query: string) => `No results for "${query}".`,
	resultsFor: (query: string) => `Results for "${query}"`,
	showingResultsFor: (query: string) => `Showing results for "${query}"`,
	nothingPlayed: 'Songs you play show up here.',
	topResult: 'Top result',
	tracks: 'Tracks',
	songs: 'Songs',
	videos: 'Videos',
	albums: 'Albums',
	artists: 'Artists',
	playlists: 'Playlists',
	episodes: 'Episodes',
	mix: 'Mix',
	album: 'Album',
	playlist: 'Playlist',
	artist: 'Artist',
	podcast: 'Podcast',
	appName: 'YouTube Music'
};

export type Texts = typeof en;

const de: Texts = {
	search: 'Suche',
	searchPlaceholder: 'Songs, Alben, Künstler, Podcasts',
	home: 'Startseite',
	explore: 'Entdecken',
	newReleases: 'Neuerscheinungen',
	charts: 'Charts',
	podcasts: 'Podcasts',
	recentlyPlayed: 'Zuletzt gehört',
	back: 'Zurück',
	play: 'Abspielen',
	shuffle: 'Zufallsmix',
	radio: 'Radio',
	more: 'Alle anzeigen',
	tryAgain: 'Erneut versuchen',
	loadError: 'Das konnte gerade nicht geladen werden.',
	connecting: 'Verbindung zu YouTube Music wird hergestellt…',
	offline: 'YouTube Music ist nicht erreichbar. Neuer Versuch läuft…',
	nothingHere: 'Hier gibt es gerade nichts.',
	typeToSearch: 'Gib etwas ein, um zu suchen.',
	recentSearches: 'Letzte Suchen',
	clearSearches: 'Letzte Suchen löschen',
	noResults: (query) => `Keine Ergebnisse für „${query}“.`,
	resultsFor: (query) => `Ergebnisse für „${query}“`,
	showingResultsFor: (query) => `Ergebnisse für „${query}“ werden angezeigt`,
	nothingPlayed: 'Was du hörst, erscheint hier.',
	topResult: 'Bestes Ergebnis',
	tracks: 'Titel',
	songs: 'Songs',
	videos: 'Videos',
	albums: 'Alben',
	artists: 'Künstler',
	playlists: 'Playlists',
	episodes: 'Folgen',
	mix: 'Mix',
	album: 'Album',
	playlist: 'Playlist',
	artist: 'Künstler',
	podcast: 'Podcast',
	appName: 'YouTube Music'
};

const TEXTS = { en, de };

export function textsFor(locale: string): Texts {
	return TEXTS[pickLocale(locale, ['en', 'de'], 'en')];
}
