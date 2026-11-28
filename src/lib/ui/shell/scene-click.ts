/**
 * Look fix 4 (GitHub #65 / V1S-541): a click on a scene in the list. On the open scene it folds its shots away, or
 * shows them again; the grid keeps the scene it shows. On any other scene it opens that one, with its shots showing.
 * `shut` is the open scene when its shots are folded away, otherwise null.
 */
export function sceneClick(groupId: string, openGroupId: string, shut: string | null): { open: string | null; shut: string | null } {
	if (groupId !== openGroupId) return { open: groupId, shut: null };
	return { open: null, shut: shut === groupId ? null : groupId };
}
