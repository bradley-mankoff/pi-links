# pi-links

Links in pi replies: each real Bead id becomes a terminal link to that Bead on the Beads board,
and each existing file path becomes a link to that file's absolute file:// address, shown as
the path was written. A relative path resolves against the git repository root of the session's
working folder first, then against the working folder itself, and an
absolute path or a path under ~ resolves as written. A trailing :42, :42:5 or :42-50 becomes
#L42 or #L42C5 on the address. A path that names no existing file, or a folder, stays plain
text, as do fenced code blocks, existing links and URLs.

The board's port is the `BEADS_BOARD_PORT` environment variable, and 3917 when it is unset.

Moved out of the Factory (github.com/bradley-mankoff/factory) at its commit 9aaed8d on 2026-11-08, because pi extensions and herdr plugins are tools of the Human's own setup rather than parts of the Factory (Factory Bead fac-qpv.8). The Factory installs it as a dependency.

Install: `pi install git:github.com/bradley-mankoff/pi-links`
