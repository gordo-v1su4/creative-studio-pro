---
status: accepted (2026-11-30)
---

# The studio store holds media until Review Room does; no computer keeps media

ADR 0001 put every take in Review Room, but in practice everything not yet in Review Room (renders on uncoded shots, board drops, Prep sources) and every poster, frame strip and playback copy sat in `data/projects/<id>/files/` on whichever computer made it. The App VM grew to 8.6 GB of project media on a nearly full disk, and the Mac and the PC each showed different files for the same project. We chose a **studio store** (this app's own RustFS bucket on the server) over keeping files on disk with a sync between computers, because a sync between disks is the same two-masters drift ADR 0001 rejected, and the server already runs RustFS, the Sharp media API and a GPU video worker.

**The rule.**
- A take on a coded shot in a connected project goes straight to Review Room, as today.
- Everything else (an unstored take, a board drop, a Prep source) goes to the studio store, keyed `media-uploads/YYYY/MM_DD/<sha256>/…` like every other app's bucket; the project's JSON says which shot it belongs to, so moving a take never moves its file.
- Posters, frame strips and playback copies are made once on arrival and kept in the studio store beside the file (for a stored take, Review Room's own poster is used where it has one).
- A file is deleted from the studio store once Review Room confirms the version.
- Test copies on the Mac or the PC use the same store under a `tests/` prefix, so a local dev server needs only the JSON and the server's address.

**Consequences**: `files/` stops being where media lives and is removed once every take plays from the store or Review Room; the existing files are moved (unstored) or deleted (already in Review Room) on the operator's word, App VM first, after a check that every take still plays; the app needs write access to its bucket, not only to the media gateway; playback depends on the server being reachable.
