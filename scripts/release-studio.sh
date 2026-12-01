#!/usr/bin/env bash
# Release the app to Hosted Studio (the Docker service on the App VM) by hand, from a workstation.
# Normally a push to main does this through .github/workflows/deploy-app-vm.yml; this is the fallback
# (a re-release, the runner being down), on the operator's word like any release.
#
#   scripts/release-studio.sh <commit>          release that commit
#   CSP_RELEASE_HOST=gordo@app-vm               where to release (default; Tailscale SSH)
#
# It archives the commit and copies it over; scripts/release-on-vm.sh (the same steps the workflow runs) then
# matches the checksum, builds the image, keeps the running image as rollback-<its commit>, switches production,
# checks health and the signed-out answers, and puts the previous image back if a check fails. It never touches data/.
# Afterwards, record the release in proxmox-home/docs/creative-studio-pro-hosting.md.
set -euo pipefail

host="${CSP_RELEASE_HOST:-gordo@app-vm}"
dir=/opt/creative-studio-pro
[ $# -eq 1 ] || { echo "usage: scripts/release-studio.sh <commit>" >&2; exit 2; }
sha="$(git rev-parse --verify "$1^{commit}" | cut -c1-7)"
case "$sha" in *[!0-9a-f]*|"") echo "not a commit: $1" >&2; exit 2;; esac

git fetch -q origin
git merge-base --is-ancestor "$sha" origin/main || { echo "$sha is not on origin/main; only main is released" >&2; exit 1; }

work="$(mktemp -d)"
tar="$work/$sha.tar"
git archive --format=tar -o "$tar" "$sha"
sum="$(shasum -a 256 "$tar" | cut -d' ' -f1)"
echo "archive  $sha  sha256 $sum"

# Reach the VM first: a failed connection must never read as "already released".
ssh -o BatchMode=yes -o ConnectTimeout=15 "$host" true || {
	echo "cannot reach $host over SSH; nothing was released." >&2
	echo "If Tailscale asked for an additional check, run: ssh $host true   then open the link it prints, approve, and run this again." >&2
	exit 1
}
scp -q -o BatchMode=yes "$tar" "$host:$dir/releases/$sha.tar"
# The VM half is this commit's own copy of release-on-vm.sh, so a release always runs the steps it shipped with.
git show "$sha:scripts/release-on-vm.sh" | ssh -o BatchMode=yes -o ServerAliveInterval=30 "$host" bash -s -- "$sha" "$sum" "$dir"

echo "Now check it in a signed-in browser, then record it in proxmox-home/docs/creative-studio-pro-hosting.md."
