#!/usr/bin/env bash
# Give every file a new version number so phones never mix old and new files.
# Run it from the repository's top folder before committing a change.
set -euo pipefail
new="$(date +%Y%m%d-%H%M%S)"
old="$(grep -o 'name="app-version" content="[^"]*"' index.html | sed 's/.*content="//; s/"//')"
[ -n "$old" ] || { echo "No app-version found in index.html" >&2; exit 1; }
sed -i "s/${old}/${new}/g" index.html js/app.js js/backend.js js/i18n.js
echo "Version ${old} -> ${new}"
