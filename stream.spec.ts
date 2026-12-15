import { describe, expect, it } from 'vitest';
import { resolveFromInfo, type YtDlpInfo, formatSelector } from './stream';

const live: YtDlpInfo = {
	title: 'Live now',
	duration: 0,
	is_live: true,
	url: 'https://manifest.googlevideo.com/variant.m3u8',
	manifest_url: 'https://manifest.googlevideo.com/master.m3u8',
	vcodec: 'avc1.64001F',
	acodec: 'mp4a.40.2',
	ext: 'mp4',
	formats: [
		{ height: 1080, vcodec: 'avc1' },
		{ height: 720, vcodec: 'avc1' }
	]
};

describe('resolveFromInfo for a livestream', () => {
	it('plays the master playlist as live HLS without seeking', () => {
		const stream = resolveFromInfo('abc', live);
		expect(stream).toMatchObject({
			videoUrl: 'https://manifest.googlevideo.com/master.m3u8',
			videoContainer: 'hls',
			live: true,
			duration: 0,
			qualities: [1080, 720],
			controls: { seek: false, seekButtons: false }
		});
		expect(stream.audioUrl).toBeUndefined();
	});

	it('falls back to the chosen variant when there is no master playlist', () => {
		const stream = resolveFromInfo('abc', { ...live, manifest_url: undefined });
		expect(stream.videoUrl).toBe('https://manifest.googlevideo.com/variant.m3u8');
	});

	it('finds the master playlist on the requested or listed formats', () => {
		const pair = {
			...live,
			url: undefined,
			manifest_url: undefined,
			requested_formats: [
				{
					url: 'https://v/video.m3u8',
					ext: 'mp4',
					manifest_url: 'https://manifest.googlevideo.com/master.m3u8'
				},
				{ url: 'https://v/audio.m3u8', ext: 'm4a' }
			]
		};
		expect(resolveFromInfo('abc', pair).videoUrl).toBe(
			'https://manifest.googlevideo.com/master.m3u8'
		);
		const listed = {
			...live,
			url: undefined,
			manifest_url: undefined,
			formats: [{ height: 720, vcodec: 'avc1', manifest_url: 'https://m/master.m3u8' }]
		};
		expect(resolveFromInfo('abc', listed).videoUrl).toBe('https://m/master.m3u8');
	});

	it('still treats a finished video as a normal one', () => {
		const stream = resolveFromInfo('abc', {
			...live,
			is_live: false,
			duration: 120,
			url: 'https://rr1.googlevideo.com/v.mp4'
		});
		expect(stream.live).toBeUndefined();
		expect(stream.videoContainer).toBe('mp4');
	});
});

describe('resolveFromInfo with a codec preference', () => {
	const format = (vcodec: string, height: number, ext: 'mp4' | 'webm', fps = 30, tbr = 1000) => ({
		url: `https://rr1.googlevideo.com/${vcodec}-${height}-${fps}`,
		vcodec,
		acodec: 'none',
		ext,
		height,
		fps,
		tbr,
		protocol: 'https'
	});
	const audio = {
		url: 'https://rr1.googlevideo.com/audio',
		vcodec: 'none',
		acodec: 'opus',
		ext: 'webm',
		protocol: 'https'
	};
	const video: YtDlpInfo = {
		title: 'A video',
		duration: 100,
		requested_formats: [format('vp09.00.40.08', 1080, 'webm'), audio],
		formats: [
			format('avc1.640028', 1080, 'mp4', 30, 4000),
			format('avc1.64002a', 1080, 'mp4', 60, 6000),
			format('vp09.00.40.08', 1080, 'webm'),
			format('av01.0.08M.08', 1080, 'mp4'),
			format('avc1.4d401f', 720, 'mp4'),
			format('vp09.00.51.08', 2160, 'webm'),
			audio
		]
	};

	it('swaps to the preferred codec at the same height', () => {
		const stream = resolveFromInfo('x', video, ['h264', 'vp9']);
		expect(stream.vcodec).toBe('avc1.64002a');
		expect(stream.videoContainer).toBe('mp4');
		expect(stream.audioUrl).toBe(audio.url);
	});

	it('never changes the height to get the codec', () => {
		const uhd = { ...video, requested_formats: [format('vp09.00.51.08', 2160, 'webm'), audio] };
		expect(resolveFromInfo('x', uhd, ['h264']).vcodec).toBe('vp09.00.51.08');
	});

	it('keeps the pick when it already is the first codec available', () => {
		expect(resolveFromInfo('x', video, ['hevc', 'vp9']).vcodec).toBe('vp09.00.40.08');
	});

	it('follows a preference for a codec that plays worse', () => {
		expect(resolveFromInfo('x', video, ['av1', 'h264']).vcodec).toBe('av01.0.08M.08');
	});

	it("keeps yt-dlp's pick without a preference", () => {
		expect(resolveFromInfo('x', video).vcodec).toBe('vp09.00.40.08');
	});
});

describe('formatSelector', () => {
	it('honors the height the viewer picked exactly', () => {
		expect(formatSelector(1440)).toMatch(
			/^best\[height=1440\]\/bestvideo\[height<=1440\]\+bestaudio/
		);
		expect(formatSelector(360)).toContain('bestvideo[height<=360]+bestaudio');
	});

	it('caps a music video at 1080p without a choice', () => {
		expect(formatSelector(undefined)).toContain('bestvideo[height<=1080]+bestaudio');
	});
});
