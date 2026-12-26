#!/bin/sh
# ember: image=docker.io/library/node:26.15.1-bookworm@sha256:46b1474ea201f33d5e7e48161021d9951de265d886ec0e638ebfb430ac3e84be vcpus=4 memory=6144
# T3 Code fork Radicle CI: builds and smoke-tests the Linux x64 CLI archive
# inside an ember microVM, writing the archive, SHA256SUMS, and metadata.json
# as a tar on stdout for the host-side publisher. All logs go to stderr.
set -eu
exec 3>&1
exec >&2

repo="danielphan2003/t3code"
upstream="pingdotgg/t3code"
node_version="26.15.1"
pnpm_version="12.26.0"

# IPv4 UDP 53 is blocked upstream while TCP 53 works; Ember guests use public resolvers.
RES_OPTIONS=use-vc
export RES_OPTIONS

if [ ! -f package.json ]; then
  echo "ci.sh: run from the repository root"
  exit 1
fi

apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
  libatomic1 patchelf ca-certificates curl jq tar gzip coreutils git >/dev/null
rm -rf /var/lib/apt/lists/*

required_node=$(jq -er '.engines.node' package.json)
if [ "$required_node" != "$node_version" ]; then
  echo "ci.sh: T3 requires Node $required_node, but ci.sh pins $node_version."
  exit 1
fi

if ! command -v pnpm >/dev/null 2>&1 || [ "$(pnpm --version)" != "$pnpm_version" ]; then
  npm install --global --no-fund --no-audit --allow-scripts=pnpm "pnpm@$pnpm_version"
fi

# Fetch the latest official nightly tag from GitHub's Atom feed (avoids REST API
# rate limits) to compute a fork version that sits above official nightlies.
latest_nightly_tag=$(
  curl -fsSL -H "User-Agent: t3code-radicle-ci" "https://github.com/$upstream/releases.atom" \
    | grep -oE 'releases/tag/v[^"<]*-nightly\.[^"<]*' \
    | head -n 1 \
    | sed 's|releases/tag/||'
)
if [ -z "$latest_nightly_tag" ]; then
  echo "ci.sh: could not determine latest official nightly tag."
  exit 1
fi
base=$(printf '%s' "$latest_nightly_tag" | sed 's/^v//; s/-.*//')
version="${base}-nightly.$(date -u +%Y%m%d).9$(date -u +%H%M)"
commit=$(git rev-parse HEAD 2>/dev/null || echo unknown)

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/monitor" "$work/upstream" "$work/out"

# Reuse the checksum-verified resource-monitor binary from the latest official nightly.
nightly_ver="${latest_nightly_tag#v}"
archive_name="t3-${nightly_ver}-linux-x64.tar.gz"
base_dl="https://github.com/$upstream/releases/download/${latest_nightly_tag}"
curl -fsSL "$base_dl/SHA256SUMS" -o "$work/upstream/SHA256SUMS"
curl -fsSL "$base_dl/$archive_name" -o "$work/upstream/$archive_name"
(cd "$work/upstream" && grep -E "  ${archive_name}$" SHA256SUMS | sha256sum -c -)
tar -xzf "$work/upstream/$archive_name" -C "$work/upstream"
monitor_src=$(find "$work/upstream" -maxdepth 3 -type d -name resource-monitor | head -n 1)
if [ -z "$monitor_src" ]; then
  echo "ci.sh: resource-monitor directory not found in $archive_name"
  find "$work/upstream" -maxdepth 2
  exit 1
fi
cp -r "$monitor_src/." "$work/monitor/"

export CI=1
export NODE_OPTIONS="--max-old-space-size=4096"
export PATH="$PWD/node_modules/.bin:$PATH"
export T3CODE_RELAY_URL="https://relay.t3.codes"
export T3CODE_CLERK_PUBLISHABLE_KEY="pk_live_Y2xlcmsudDMuY29kZXMk"
export T3CODE_CLERK_JWT_TEMPLATE="t3-relay"
export T3CODE_CLERK_CLI_OAUTH_CLIENT_ID="hzxSgY2cH10sDU2r"

echo "ci.sh: building $repo $version at $commit"
pnpm install --frozen-lockfile --yes
node scripts/update-release-package-versions.ts "$version"
vp run --filter @t3tools/web build
node apps/server/scripts/cli.ts build
node apps/server/scripts/cli.ts build-exe
node scripts/build-cli-archive.ts --platform linux --arch x64 --version "$version" \
  --resource-monitor-dir "$work/monitor" --output-dir "$work/out"
node scripts/smoke-cli-archive.ts --archive "$work/out/t3-${version}-linux-x64.tar.gz" \
  --expect-version "$version"

(cd "$work/out" && sha256sum "t3-${version}-linux-x64.tar.gz" > SHA256SUMS)
jq -n \
  --arg repo "$repo" \
  --arg version "$version" \
  --arg commit "$commit" \
  --arg archive "t3-${version}-linux-x64.tar.gz" \
  '{repo: $repo, version: $version, commit: $commit, archive: $archive}' \
  > "$work/out/metadata.json"

tar -C "$work/out" -cf - . >&3
