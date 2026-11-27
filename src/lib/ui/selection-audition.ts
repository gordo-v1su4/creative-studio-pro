/**
 * The selection fill stays one token (`--color-selected`), and the operator auditions other values in context
 * (issue 01, open item 5). On the local copy `?sel=` sets it live: a preset name, or any CSS colour.
 */
export const SELECTION_PRESETS = {
	/** Chosen 2026-11-27 (DECISIONS.md, "the visual pass, from references"). */
	graphite: 'oklch(.24 .004 70)',
	/** The lifted solid grey, kept on the switches for one more look. */
	solid: 'oklch(.29 .0045 70)'
} as const;

const cssSupportsColour = (value: string) => typeof CSS !== 'undefined' && CSS.supports('color', value);

/** The value `?sel=` asks for, or null when there is none or it is not a colour. */
export function auditionSelection(param: string | null, isColour: (value: string) => boolean = cssSupportsColour): string | null {
	const asked = param?.trim();
	if (!asked) return null;
	if (asked in SELECTION_PRESETS) return SELECTION_PRESETS[asked as keyof typeof SELECTION_PRESETS];
	return isColour(asked) ? asked : null;
}
