#!/usr/bin/env bash
# Starts EveryLauncher from an unpacked copy instead of from inside the AppImage.
# Steam's "Exit game" also ends the process that serves the AppImage's files, and a
# program running from those files then crashes. If no copy can be made, run in place.
here=$(dirname "$(readlink -f "$0")")
id=@BUILD_ID@
in_use() {
  local exe
  for exe in /proc/[0-9]*/exe; do [ "$exe" -ef "$1/everylauncher.bin" ] && return 0; done
  return 1
}
if [ -n "$APPIMAGE" ] && [ -n "$APPDIR" ]; then
  base=${EVERYLAUNCHER_DATA_DIR:-$HOME/.local/share/EveryLauncher}/app
  copy=$base/$id
  if [ ! -d "$copy" ] && mkdir -p "$base" && new=$(mktemp -d "$base/.new.XXXXXX"); then
    # Renamed only when complete, so a copy that was cut short is never used.
    cp -a "$here/." "$new" 2>/dev/null && chmod 755 "$new" && mv -T "$new" "$copy" 2>/dev/null
    rm -rf "$new"
  fi
  if [ -d "$copy" ]; then
    for old in "$base"/* "$base"/.new.*; do
      [ -d "$old" ] && [ "$old" != "$copy" ] || continue
      # Another version may still be running, or being unpacked right now.
      case $old in
        */.new.*) [ -z "$(find "$old" -maxdepth 0 -mmin +10)" ] && continue ;;
        *) in_use "$old" && continue ;;
      esac
      rm -rf "$old"
    done
    for name in PATH LD_LIBRARY_PATH XDG_DATA_DIRS GSETTINGS_SCHEMA_DIR; do
      [ -n "${!name}" ] && export "$name=${!name//"$APPDIR"/"$copy"}"
    done
    export APPDIR=$copy
    here=$copy
  fi
fi
exec "$here/everylauncher.bin" "$@"
