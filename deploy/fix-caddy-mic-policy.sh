#!/usr/bin/env bash
# Fix Permissions-Policy so the admin STT page can use the laptop microphone.
# Live symptom: header is microphone=() → browser NotAllowedError even if user clicked Allow.
#
# Usage (on the VPS):
#   cd /path/to/StreamAudio/Server
#   chmod +x deploy/fix-caddy-mic-policy.sh
#   ./deploy/fix-caddy-mic-policy.sh
#   # or with explicit paths:
#   ./deploy/fix-caddy-mic-policy.sh /etc/caddy/Caddyfile server-caddy-1
set -euo pipefail

CADDYFILE="${1:-}"
CONTAINER="${2:-server-caddy-1}"

candidates=()
if [[ -n "$CADDYFILE" ]]; then
  candidates+=("$CADDYFILE")
else
  candidates+=(
    "./Caddyfile"
    "./deploy/existing-docker-caddy.Caddyfile"
    "/etc/caddy/Caddyfile"
  )
  # Common Docker bind-mount sources for an existing Caddy container
  if docker inspect "$CONTAINER" >/dev/null 2>&1; then
    while IFS= read -r src; do
      [[ -n "$src" && -f "$src" ]] && candidates+=("$src")
    done < <(
      docker inspect -f '{{range .Mounts}}{{if eq .Destination "/etc/caddy/Caddyfile"}}{{.Source}}{{"\n"}}{{end}}{{end}}' "$CONTAINER" 2>/dev/null || true
    )
    while IFS= read -r src; do
      [[ -n "$src" && -f "$src" ]] && candidates+=("$src")
    done < <(
      docker inspect -f '{{range .Mounts}}{{if eq .Destination "/etc/caddy"}}{{.Source}}/Caddyfile{{"\n"}}{{end}}{{end}}' "$CONTAINER" 2>/dev/null || true
    )
  fi
fi

fixed=0
seen=()
for f in "${candidates[@]}"; do
  [[ -f "$f" ]] || continue
  # de-dupe
  skip=0
  for s in "${seen[@]+"${seen[@]}"}"; do
    [[ "$s" == "$f" ]] && skip=1 && break
  done
  [[ "$skip" -eq 1 ]] && continue
  seen+=("$f")

  if grep -qE 'microphone=\(\)|microphone=\(self\)' "$f"; then
    echo "Patching $f"
    sed -i.bak -E \
      -e 's/microphone=\(\)/microphone=*/g' \
      -e 's/microphone=\(self\)/microphone=*/g' \
      "$f"
    fixed=$((fixed + 1))
    grep -n 'Permissions-Policy' "$f" || true
  else
    echo "No blocked mic policy in $f"
  fi
done

if [[ "$fixed" -eq 0 ]]; then
  echo
  echo "No file patched. Edit the Caddyfile that serves $DOMAIN / your site and set:"
  echo '  Permissions-Policy "camera=(), geolocation=(), microphone=*"'
  echo "Then: docker restart $CONTAINER"
  exit 1
fi

if docker inspect "$CONTAINER" >/dev/null 2>&1; then
  echo "Restarting $CONTAINER…"
  docker restart "$CONTAINER"
else
  echo "Container $CONTAINER not found — reload Caddy yourself (docker restart / systemctl reload caddy)."
fi

echo
echo "Check:"
echo "  curl -sI https://st.fifa2012.ir/ | grep -i permissions"
echo "Expect: microphone=*   (not microphone=())"
