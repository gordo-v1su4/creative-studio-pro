import { episodeCode } from './shot-codes';
import type { Project } from './schemas';

/** A series as the top bar needs it: its name, and the show code its projects carry. */
export type SeriesName = { series_id: string; title: string; show_code?: string | null };

/**
 * The top bar's crumb, "Blood Rush / TR130": the series a project belongs to, then the project's short name.
 * The series is the episode's own (or the one Review Room names), else the one whose show code Review Room gives the project (BLR), else the one
 * its title starts with ("Blood Rush — Teaser Trailer"). The name is the project's Review Room code, else its
 * episode code (EP101), else its title.
 */
export function projectCrumb(project: Pick<Project, 'title' | 'series' | 'review_room'>, series: SeriesName[]): { series: string | null; name: string } {
	const ownId = project.series?.series_id ?? project.review_room?.reference_series_id;
	const own = ownId ? series.find((item) => item.series_id === ownId) : undefined;
	const showCode = project.review_room?.show_code;
	const byCode = showCode ? series.find((item) => item.show_code === showCode) : undefined;
	const title = project.title.toLowerCase();
	const byTitle = series
		.filter((item) => item.title && title.startsWith(item.title.toLowerCase()))
		.sort((a, b) => b.title.length - a.title.length)[0];
	const found = own ?? byCode ?? byTitle;
	const name = project.review_room?.code || episodeOf(project.series) || project.title;
	return { series: found?.title || null, name };
}

function episodeOf(series: Project['series']): string {
	if (!series) return '';
	try { return episodeCode(series.season, series.episode_number); } catch { return ''; }
}
