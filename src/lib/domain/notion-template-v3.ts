/**
 * Live chat 5 (V1S-570): the blank Series Template (v3) as data, so the app can make a new series in Notion.
 * The public API cannot duplicate a page, so the app makes the root page, its Story page and the five databases
 * with exactly these properties (read from the template, read-only, 2026-11-29; the test fixtures in
 * tests/fixtures/notion/template-v3/ are that same read). If the template changes in Notion, change it here too.
 */

export type TemplateDatabase = 'references' | 'episodes' | 'scenes' | 'story_beats' | 'shots';
type Color = 'default' | 'gray' | 'brown' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple' | 'pink' | 'red';
type Common = { description?: string };
export type TemplateProp = Common & (
	| { type: 'title' | 'rich_text' | 'checkbox' | 'files' | 'multi_select' | 'unique_id' }
	| { type: 'number'; format: 'number' }
	| { type: 'select'; options: Array<[string, Color]> }
	| { type: 'relation'; to: TemplateDatabase; synced: string }
	| { type: 'rollup'; relation: string; property: string; fn: 'count' | 'sum' }
);

/** The order the databases are made in: a relation is made by the later of its two databases. */
export const TEMPLATE_V3_ORDER: TemplateDatabase[] = ['references', 'episodes', 'scenes', 'story_beats', 'shots'];

export const TEMPLATE_V3: Record<TemplateDatabase, { title: string; props: Record<string, TemplateProp> }> = {
	references: {
		title: 'References',
		props: {
			'Scenes': { type: 'relation', to: 'scenes', synced: "References" },
			'Handles': { type: 'rich_text', description: "Short @ names, comma separated, e.g. @Kai, @Hoodie" },
			'Name on sheet': { type: 'checkbox', description: "Ticked when the Name is visibly printed on the image" },
			'File name': { type: 'rich_text', description: "The file in Review Room _References; must contain the Name" },
			'Role line': { type: 'rich_text', description: "One line: who or what this is" },
			'Kind': { type: 'select', options: [['Character', 'blue'], ['Location', 'green'], ['Prop', 'orange']] },
			'Name': { type: 'title', description: "Exact string printed on the image" },
		}
	},
	episodes: {
		title: 'Episodes',
		props: {
			'Shots': { type: 'relation', to: 'shots', synced: "Episode" },
			'Episode outline': { type: 'rich_text', description: "Main story points in order, each with its section; flashbacks marked" },
			'Summary': { type: 'rich_text', description: "Episode logline / synopsis" },
			'Show code': { type: 'rich_text', description: "Written by the app; do not edit" },
			'Shot Count': { type: 'rollup', relation: "Shots", property: "Shot", fn: 'count' },
			'Status': { type: 'select', options: [['Outline', 'gray'], ['Shot List', 'blue'], ['Generating', 'yellow'], ['Review', 'orange'], ['Locked', 'green']] },
			'Total Duration (s)': { type: 'rollup', relation: "Shots", property: "Duration (s)", fn: 'sum' },
			'Season Beats': { type: 'relation', to: 'story_beats', synced: "Episode" },
			'Scenes': { type: 'relation', to: 'scenes', synced: "Episode" },
			'Locked': { type: 'checkbox', description: "Ticked by the app when codes lock" },
			'Season': { type: 'number', format: 'number' },
			'Mid-Episode Twist': { type: 'rich_text' },
			'Scene Count': { type: 'rollup', relation: "Scenes", property: "Scene", fn: 'count' },
			'Priority': { type: 'select', options: [['ASAP', 'red'], ['Next', 'orange'], ['Later', 'gray']] },
			'Notes': { type: 'rich_text' },
			'Episode #': { type: 'number', format: 'number', description: "Episode number within the season" },
			'Act': { type: 'select', options: [['Teaser', 'red'], ['Act I', 'orange'], ['Act II', 'purple'], ['Act III', 'blue']] },
			'Episode code': { type: 'rich_text', description: "Written by the app, e.g. EP101; do not edit" },
			'Cliffhanger': { type: 'rich_text' },
			'Title': { type: 'title' },
		}
	},
	scenes: {
		title: 'Scenes',
		props: {
			'Action': { type: 'rich_text', description: "Beat-by-beat what happens in the scene" },
			'Episode': { type: 'relation', to: 'episodes', synced: "Scenes" },
			'Notes': { type: 'rich_text' },
			'Section': { type: 'select', options: [['Teaser', 'gray'], ['Act 1', 'blue'], ['Act 2', 'orange'], ['Act 3', 'purple'], ['Tag', 'green']], description: "TV-episode section; when set it wins over the act in Timecode" },
			'Shots': { type: 'relation', to: 'shots', synced: "Scene" },
			'Scene #': { type: 'number', format: 'number', description: "Story order in tens: 10, 20, 30" },
			'Location': { type: 'rich_text' },
			'References': { type: 'relation', to: 'references', synced: "Scenes" },
			'INT/EXT': { type: 'select', options: [['INT', 'blue'], ['EXT', 'green'], ['INT/EXT', 'purple']] },
			'Status': { type: 'select', options: [['Outline', 'gray'], ['Shot List', 'blue'], ['Generating', 'yellow'], ['Review', 'orange'], ['Locked', 'green']] },
			'Dialogue': { type: 'rich_text', description: "Spoken lines in order: SPEAKER (delivery): \"line\"" },
			'Timecode': { type: 'rich_text', description: "Act and runtime slot, e.g. Act 1 · 0:35-1:20, Teaser, Tag" },
			'Season Beats': { type: 'relation', to: 'story_beats', synced: "Scenes" },
			'Total Duration (s)': { type: 'rollup', relation: "Shots", property: "Duration (s)", fn: 'sum' },
			'Characters': { type: 'multi_select' },
			'Scene code': { type: 'rich_text', description: "Written by the app; do not edit" },
			'Locked': { type: 'checkbox', description: "Ticked by the app when codes lock" },
			'Summary': { type: 'rich_text', description: "What happens in this scene" },
			'Time of Day': { type: 'select', options: [['Dawn', 'pink'], ['Day', 'yellow'], ['Dusk', 'orange'], ['Night', 'blue']] },
			'Shot Count': { type: 'rollup', relation: "Shots", property: "Shot", fn: 'count' },
			'Scene': { type: 'title' },
		}
	},
	story_beats: {
		title: 'Story Beats',
		props: {
			'Order': { type: 'number', format: 'number' },
			'Summary': { type: 'rich_text' },
			'Section': { type: 'select', options: [['Opening Image', 'gray'], ['Theme Stated', 'gray'], ['Set-Up', 'blue'], ['Catalyst', 'orange'], ['Debate', 'yellow'], ['Break into Two', 'orange'], ['B Story', 'pink'], ['Fun and Games', 'green'], ['Midpoint', 'purple'], ['Bad Guys Close In', 'red'], ['All Is Lost', 'red'], ['Dark Night of the Soul', 'brown'], ['Break into Three', 'orange'], ['Finale', 'purple'], ['Final Image', 'gray']] },
			'Scenes': { type: 'relation', to: 'scenes', synced: "Season Beats" },
			'Episode': { type: 'relation', to: 'episodes', synced: "Season Beats" },
			'Beat': { type: 'title' },
		}
	},
	shots: {
		title: 'Shots',
		props: {
			'Duration (s)': { type: 'number', format: 'number' },
			'Description': { type: 'rich_text', description: "Action / what we see" },
			'Audio / SFX': { type: 'rich_text' },
			'Dialogue / VO': { type: 'rich_text' },
			'Camera Movement': { type: 'select', options: [['Static', 'gray'], ['Pan', 'blue'], ['Tilt', 'blue'], ['Dolly In', 'green'], ['Dolly Out', 'green'], ['Tracking', 'yellow'], ['Handheld', 'orange'], ['Crane', 'purple'], ['Orbit', 'pink'], ['Zoom', 'red']] },
			'Shot ID': { type: 'unique_id' },
			'Shot code': { type: 'rich_text', description: "Written by the app, e.g. BLR_EP101_PAR_0020; do not edit" },
			'Status': { type: 'select', options: [['To Do', 'gray'], ['Keyframe', 'blue'], ['Video', 'yellow'], ['Review', 'orange'], ['Final', 'green']] },
			'Seedance Refs': { type: 'rich_text', description: "What to upload as @Image_1, @Image_2 for this shot" },
			'Image Prompt (Keyframe)': { type: 'rich_text', description: "Image-model prompt for the 16:9 keyframe" },
			'Shot #': { type: 'number', format: 'number', description: "Order within the scene" },
			'Scene': { type: 'relation', to: 'scenes', synced: "Shots" },
			'Episode': { type: 'relation', to: 'episodes', synced: "Shots" },
			'Characters': { type: 'multi_select' },
			'Lens': { type: 'select', options: [['24mm', 'gray'], ['35mm', 'blue'], ['50mm', 'green'], ['85mm', 'yellow'], ['135mm', 'orange'], ['Anamorphic', 'purple']] },
			"Video Prompt (Seedance 2.5)": { type: 'rich_text', description: "Prompt for the video model" },
			'Thumbnail': { type: 'files' },
			'Locked': { type: 'checkbox', description: "Ticked by the app when codes lock" },
			'Shot Size': { type: 'select', options: [['Extreme Wide', 'purple'], ['Wide', 'blue'], ['Medium Wide', 'blue'], ['Medium', 'green'], ['Medium Close-Up', 'yellow'], ['Close-Up', 'orange'], ['Extreme Close-Up', 'red'], ['Insert', 'gray']] },
			'Notes': { type: 'rich_text' },
			'Angle': { type: 'select', options: [['Eye Level', 'default'], ['High', 'blue'], ['Low', 'orange'], ['Dutch', 'purple'], ['Over-the-Shoulder', 'green'], ['POV', 'yellow'], ['Birds Eye', 'gray'], ['Worms Eye', 'brown']] },
			'Shot': { type: 'title', description: "e.g. E01 S01 SH01" },
		}
	},
};

/** Is this relation made from `key` (its other end was made earlier), or does it appear there as the synced side? */
export const madeHere = (key: TemplateDatabase, prop: TemplateProp) =>
	prop.type === 'relation' && TEMPLATE_V3_ORDER.indexOf(prop.to) < TEMPLATE_V3_ORDER.indexOf(key);

type Ids = Partial<Record<TemplateDatabase, string>>;
const describe = (prop: TemplateProp) => (prop.description ? { description: prop.description } : {});

/** The properties `databases.create` gets: everything but rollups and the relations a later database makes. */
export function createProperties(key: TemplateDatabase, sources: Ids): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [name, prop] of Object.entries(TEMPLATE_V3[key].props)) {
		if (prop.type === 'rollup' || (prop.type === 'relation' && !madeHere(key, prop))) continue;
		if (prop.type === 'relation') {
			const target = sources[prop.to];
			if (!target) throw new Error(`${TEMPLATE_V3[prop.to].title} has to be made before ${TEMPLATE_V3[key].title}`);
			out[name] = { ...describe(prop), relation: { data_source_id: target, type: 'dual_property', dual_property: { synced_property_name: prop.synced } } };
		} else if (prop.type === 'select') out[name] = { ...describe(prop), select: { options: prop.options.map(([option, color]) => ({ name: option, color })) } };
		else if (prop.type === 'number') out[name] = { ...describe(prop), number: { format: prop.format } };
		else if (prop.type === 'multi_select') out[name] = { ...describe(prop), multi_select: { options: [] } };
		else if (prop.type === 'unique_id') out[name] = { ...describe(prop), unique_id: { prefix: null } };
		else out[name] = { ...describe(prop), [prop.type]: {} };
	}
	return out;
}

/** The rollups, added once every relation they count through exists. */
export function rollupProperties(key: TemplateDatabase): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [name, prop] of Object.entries(TEMPLATE_V3[key].props)) {
		if (prop.type === 'rollup') out[name] = { ...describe(prop), rollup: { relation_property_name: prop.relation, rollup_property_name: prop.property, function: prop.fn } };
	}
	return out;
}

export type ReadProps = Record<string, { type: string; relation?: { data_source_id?: string } }>;

/**
 * What a data source read back from Notion still lacks against the template, given what has been made so far
 * (`stage`: the databases made; rollups only count once `rollups` is true). Empty when it matches.
 */
export function templateGaps(key: TemplateDatabase, read: ReadProps, sources: Ids, stage: { made: TemplateDatabase[]; rollups: boolean }): string[] {
	const gaps: string[] = [];
	for (const [name, prop] of Object.entries(TEMPLATE_V3[key].props)) {
		if (prop.type === 'rollup' && !stage.rollups) continue;
		if (prop.type === 'relation' && !stage.made.includes(prop.to)) continue;
		const got = read[name];
		if (!got) { gaps.push(`${name} is missing`); continue; }
		if (got.type !== prop.type) { gaps.push(`${name} is ${got.type}, not ${prop.type}`); continue; }
		if (prop.type === 'relation' && got.relation?.data_source_id?.replace(/-/g, '') !== sources[prop.to]?.replace(/-/g, '')) gaps.push(`${name} points at the wrong database`);
	}
	return gaps;
}

/**
 * The synced end of a relation Notion named itself ("Related to …"): the template's name for it, keyed by the
 * name Notion gave. Only relations into a database already made, and only names the template doesn't use.
 */
export function syncedRenames(key: TemplateDatabase, read: ReadProps, sources: Ids): Record<string, string> {
	const renames: Record<string, string> = {};
	const wanted = TEMPLATE_V3[key].props;
	for (const [name, prop] of Object.entries(wanted)) {
		if (prop.type !== 'relation' || read[name] || !sources[prop.to]) continue;
		const stray = Object.entries(read).find(([other, got]) => !(other in wanted) && !(other in renames) && got.type === 'relation' && got.relation?.data_source_id?.replace(/-/g, '') === sources[prop.to]!.replace(/-/g, ''));
		if (stray) renames[stray[0]] = name;
	}
	return renames;
}
