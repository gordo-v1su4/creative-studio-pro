#!/usr/bin/env bash
# The App VM half of a Hosted Studio release. Runs ON the App VM, two ways:
#   - the deploy workflow (.github/workflows/deploy-app-vm.yml) on the VM's own runner, after a push to main;
#   - scripts/release-studio.sh <commit> from a workstation, which pipes this file over SSH.
#
#   release-on-vm.sh <short-sha> <sha256-of-archive> [service-dir]
#
# Expects <service-dir>/releases/<short-sha>.tar (a `git archive` of that commit). It checks the checksum, builds
# the image, keeps the running image as rollback-<its commit>, switches :production, and waits for healthy, an
# anonymous 401 from the origin and a signed-out domain. If any check fails it puts the previous image back and
# exits non-zero, so the run shows red. It never touches data/.
set -euo pipefail

sha="${1:?usage: release-on-vm.sh <short-sha> <sha256> [service-dir]}"
sum="${2:?usage: release-on-vm.sh <short-sha> <sha256> [service-dir]}"
dir="${3:-/opt/creative-studio-pro}"
domain="${CSP_RELEASE_DOMAIN:-https://studio.v1su4.com}"
case "$sha" in *[!0-9a-f]*|"") echo "not a commit: $sha" >&2; exit 2;; esac

# One release at a time, whichever way it was started.
exec 9>"$dir/releases/.release.lock"
flock -w 900 9 || { echo "another release is still running" >&2; exit 1; }

cd "$dir/releases"
[ "$(sha256sum "$sha.tar" | cut -d' ' -f1)" = "$sum" ] || { echo "checksum mismatch for $sha.tar" >&2; exit 1; }

running="$(sudo -n docker images -q creative-studio-pro:production)"
if [ -n "$running" ] && [ "$running" = "$(sudo -n docker images -q "creative-studio-pro:$sha" 2>/dev/null)" ]; then
	echo "$sha is already the production image; nothing to do"
	exit 0
fi
# A folder from a release that never went live (a failed build or check) is rebuilt from the archive.
rm -rf "$sha"
mkdir "$sha"
tar -xf "$sha.tar" -C "$sha"
image="$(cd "$sha" && sudo -n docker build -q -f infra/studio/Dockerfile -t "creative-studio-pro:$sha" .)"

# The running image keeps the tag of the commit it was built from; that commit names the rollback.
previous="$(sudo -n docker images creative-studio-pro --format '{{.Tag}} {{.ID}}' | awk -v id="$running" '!found && $2 == id && $1 ~ /^[0-9a-f]{7,}$/ { print $1; found = 1 }')"
[ -n "$previous" ] || previous="unknown-$(date +%Y%m%d%H%M%S)"
sudo -n docker tag creative-studio-pro:production "creative-studio-pro:rollback-$previous"

activate() {
	sudo -n docker tag "$1" creative-studio-pro:production
	(cd "$dir" && sudo -n docker compose up -d 2>&1 | tail -1)
	local state=starting
	for _ in $(seq 1 20); do
		state="$(sudo -n docker inspect -f '{{.State.Health.Status}}' creative-studio-pro)"
		[ "$state" = healthy ] && break
		sleep 6
	done
	echo "$state"
}

state="$(activate "creative-studio-pro:$sha" | tail -1)"
anonymous="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:18110/api/projects)"
# The domain, signed out: the API refuses and a page goes to sign-in. Until studio.v1su4.com leaves Vercel, its own
# sign-in (302 to vercel.com/sso-api) also counts; ADR 0017's last cut-over step makes this the App VM's alone.
domain_api="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$domain/api/projects" || true)"
domain_page="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 20 "$domain/" || true)"
echo "image    ${image#sha256:}" | cut -c1-21
echo "rollback rollback-$previous"
echo "health   $state"
echo "anonymous origin list  $anonymous"
echo "domain   api $domain_api, page $domain_page"

ok=1
[ "$state" = healthy ] || ok=0
[ "$anonymous" = 401 ] || ok=0
case "$domain_api" in 401|302) ;; *) ok=0 ;; esac
case "$domain_page" in 302\ *sign-in*|302\ *sso-api*) ;; *) ok=0 ;; esac
if [ "$ok" = 1 ]; then
	echo "Released $sha."
	exit 0
fi

echo "NOT RELEASED: a check failed; putting rollback-$previous back." >&2
back="$(activate "creative-studio-pro:rollback-$previous" | tail -1)"
echo "rolled back to rollback-$previous: health $back" >&2
exit 1
