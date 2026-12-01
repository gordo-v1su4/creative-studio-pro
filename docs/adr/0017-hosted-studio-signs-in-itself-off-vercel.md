---
status: accepted (2026-12-01)
---

# Hosted Studio signs in by itself on the App VM; Vercel is dropped

Hosted Studio ran as two halves: a Vercel gateway that owned `studio.v1su4.com`, signed the operator in with Vercel Authentication and forwarded every request with a secret proof header, and the app on the App VM, released by hand with `scripts/release-studio.sh`. The operator wants it off Vercel ("we removed it from vercel to not be dependant on it"), with a push to `main` deploying the App VM the way Review Room, Beatsmaxxer and Stack already do on the same machine. Their GitHub Actions runners live on the App VM, their credentials never leave it, and the App VM's Caddy edge routes their hostnames.

**Sign-in: in the app, Review Room's way.** One operator signs in with an email and password on a page the origin serves itself. The origin answers with an HMAC-signed, HttpOnly, Secure, SameSite=Lax session cookie that lasts 30 days. The password is the one Review Room's owner account already uses (`PROXMOX_HOME_SHARED_OPERATOR_APP_PASSWORD`). Signed out, every page goes to `/sign-in` and every API call and write gets 401. The app's built client assets (`/_app/…`: code, no data) are served before any hook runs, as the origin already serves them today. After ten wrong tries from one address, that address waits 15 minutes (so the domain stays DNS-only, not behind a shared proxy address). Changing the password signs every session out.

We chose this over the alternatives because it adds no new service and no third-party account:
- **GitHub OAuth on the VM** (what Vercel Authentication gave, and what Stack does) needs a new OAuth app and a callback to keep working, and is more than a single operator needs.
- **A proxy-level login in front of the app** (Caddy `basic_auth`, or `forward_auth` to oauth2-proxy) adds a component and an ugly browser prompt, and the app would still need to trust a header from it.
- **Convex Auth, Review Room's own** needs a Convex backend this app does not have.

**Deploys: a runner on the App VM.** `.github/workflows/deploy-app-vm.yml` runs on every push to `main` on the repo's own self-hosted runner (label `creative-studio-pro-production`, GitHub environment `production-app-vm`). It runs `scripts/release-on-vm.sh`, the same steps the manual `release-studio.sh` runs:
- checksum the archive and build the image
- keep the running image as `rollback-<commit>` and switch `:production`
- check health, an anonymous 401 from the origin, and the signed-out domain
- put the previous image back and fail the run if any check fails

Pushing to `main` stays on the operator's word.

**Consequences**:
- `studio.v1su4.com` is a Caddy route on the App VM to `127.0.0.1:18110`.
- Until the cut-over's last step, the origin also accepts the Vercel gateway's proof header, so this change can be released with nothing live changing.
- The origin sets `Cache-Control: private, no-store` on everything except the derived media the signed-in browser may keep, which the Vercel gateway used to do.
- Once DNS has moved and the Vercel project is removed, `CSP_STUDIO_ORIGIN`, `vercel.json`, `scripts/build-studio-gateway.ts` and the `studio-origin.v1su4.dev` route go too. The `x-csp-gateway` header stays only as the studio's own maintenance scripts' credential (the operator token), since they run in the container against its listener (done 2026-12-01).
- The domain becomes reachable only through the home edge, so the studio is down whenever the App VM or the home connection is, as Review Room already is.
