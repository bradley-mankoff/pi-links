/**
 * bead-links: turns each real Bead id in the model's replies into a link to that Bead on
 * the board, so a Ctrl-click opens it beside the conversation (fac-qpv.7.1).
 *
 * The link is http://127.0.0.1:<port>/#/board?issue=<id>&workspace=<repo path>: the board
 * otherwise looks the id up in whichever project it last showed, so the workspace names the
 * session's repo and the link works whatever the board was showing. The port comes from
 * `BEADS_BOARD_PORT`, and is 3917 without one.
 *
 * An id becomes a link only when it exists in the session's repo: the extension loads the
 * ids with `bd list --all --brief --json --limit 0` at session start and again after each
 * turn, so a word that looks like an id, such as beads-ui, stays plain. The limit is 0
 * because bd's default answer is the first 50 Beads, and a project with more would leave
 * its later ids plain. Fenced code blocks, existing links and URLs are left as they are. A
 * code span is left as it is too, unless it holds only a known id: that id is linked with its
 * code styling kept, so `fac-abc` in backticks becomes a clickable `fac-abc`.
 *
 * The link is a markdown link `[<id>](<url>)` handed to pi through its markdown transformer,
 * so pi's renderer draws the id alone, clickable, and the reply text pi keeps for the model
 * never holds a link. Writing the terminal's own escapes into the reply looked right in
 * print mode, which passes the text through, but pi's TUI stripped them, leaving the URL in
 * the conversation (pi-links-gzj). It follows the work Mac's file-links.ts, which links file
 * paths in replies the same way.
 *
 * Each `$` before a digit is written `\$` first. The pi version the Factory pins (pi-tui 1.3.0)
 * reads a `$` with no closing `$` as the start of a formula when the rest of the paragraph has
 * a bracket or an operator such as `(`, and then draws the rest of the paragraph as raw text,
 * so a link after a dollar amount shows as markdown (pi-links-eqy). pi-tui 1.7.0 treats a
 * `$` before a digit as currency, so this escape can go once the Factory's pi is 1.7.0 or
 * later. A `$` before anything else is left alone: a shell variable such as `$HOME` still
 * swallows the links after it on 1.7.0, and that belongs to pi upstream.
 */
import { execFile } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const DEFAULT_PORT = 3917;

/** The board's port: `BEADS_BOARD_PORT` when it holds a usable port, and 3917 otherwise. */
const boardPort = (): number => {
	const value = Number((process.env.BEADS_BOARD_PORT ?? "").trim());

	return Number.isInteger(value) && value > 0 && value < 65_536 ? value : DEFAULT_PORT;
};

/** A bd list row that may hold a Bead id. */
type BeadRow = { id: unknown };

/** Whether a bd list row holds a Bead id slot. */
function isBeadRow(value: unknown): value is BeadRow {
	return typeof value === "object" && value !== null && "id" in value;
}

/** The ids the session's repo holds, or undefined when bd could not be asked. */
const listIds = (cwd: string): Promise<Array<string> | undefined> =>
	new Promise((resolve) => {
		execFile(
			"bd",
			["list", "--all", "--brief", "--json", "--limit", "0"],
			{ cwd, timeout: 10_000, maxBuffer: 64 * 1024 * 1024 },
			(err, stdout) => {
				if (err) {return resolve(undefined);}

				try {
					const parsed: unknown = JSON.parse(stdout);

					if (!Array.isArray(parsed)) {return resolve(undefined);}

					resolve(
						parsed.flatMap((row) => {
							if (!isBeadRow(row)) {return [];}

							const id: unknown = row.id;

							return typeof id === "string" ? [id] : [];
						}),
					);
				} catch {
					resolve(undefined);
				}
			},
		);
	});

/**
 * Where a reply's links point, and the words that may become one: the session's repo, the
 * board's port, and the ids that repo holds.
 */
type Board = { repo: string; port: number; ids: Set<string> };

const boardUrl = (id: string, board: Board): string =>
	`http://127.0.0.1:${board.port}/#/board?issue=${encodeURIComponent(id)}&workspace=${encodeURIComponent(board.repo)}`;

/** A markdown link to one Bead on the board, drawn as `shown`: the id, or its code span. */
const linkTo = (shown: string, id: string, board: Board): string => `[${shown}](<${boardUrl(id, board)}>)`;

/** Existing links, autolinks and URLs, which a reply keeps as written. */
const LINK_OR_URL = /\[[^\]\n]*\]\([^)\n]*\)|<[^>\s]+>|\b[a-z][\w+.-]*:\/\/\S+/;

/** A code span: a reply keeps it as written, except one holding only a known id. */
const CODE_SPAN = /`[^`\n]+`/;

/** The pattern of a Bead id, which a plain word and a code span's whole content must both match. */
const ID_PATTERN = String.raw`[a-z][\w.-]*\w`;
const WHOLE_ID = new RegExp(`^${ID_PATTERN}$`, "i");

/**
 * Leftmost alternative wins: existing links, autolinks and URLs are kept as written, then
 * code spans, then a whole word that may be a Bead id. A sentence's trailing dot is not
 * part of the word, so "fac-abc.1." links the id and keeps the dot.
 */
const KEPT_OR_WORD = new RegExp(
	`(${LINK_OR_URL.source})|(${CODE_SPAN.source})|(?<![\\w.-])(${ID_PATTERN})`,
	"gi",
);

/**
 * Replaces one match of KEPT_OR_WORD. A code span holding only a known id becomes a link around
 * the span, `[`fac-abc`](<url>)`. A span with a backtick touching it, such as the inner pair of
 * ``fac-abc``, is kept, so the link never lands inside a longer run of backticks.
 */
const linkLine = (line: string, board: Board): string =>
	line.replaceAll(
		KEPT_OR_WORD,
		(
			match,
			kept: string | undefined,
			span: string | undefined,
			word: string | undefined,
			offset: number,
		) => {
			if (kept !== undefined) {return match;}

			if (span !== undefined) {
				const id = span.slice(1, -1);
				const touched = line[offset - 1] === "`" || line[offset + match.length] === "`";

				return WHOLE_ID.test(id) && board.ids.has(id) && !touched ? linkTo(span, id, board) : match;
			}

			return word && board.ids.has(word) ? linkTo(word, word, board) : match;
		},
	);

/**
 * A `$` before a digit, which pi-tui 1.3.0 may read as a formula. Code spans, existing links,
 * URLs, backslash pairs such as an escaped `\$`, and `$$` match first, so a dollar in them is
 * left as written.
 */
const KEPT_OR_DOLLAR = new RegExp(
	`(?:${LINK_OR_URL.source}|${CODE_SPAN.source}|\\\\[\\s\\S]|\\$\\$)|(\\$)(?=\\d)`,
	"gi",
);

const escapeDollars = (line: string): string =>
	line.replaceAll(KEPT_OR_DOLLAR, (match, dollar: string | undefined) => (dollar === undefined ? match : String.raw`\$`));

/**
 * Every line outside a fenced code block, with its dollar amounts escaped and its Bead ids
 * linked; the fences themselves and their lines are kept.
 */
const linkMarkdown = (markdown: string, board: Board): string => {
	let fence: string | undefined;

	return markdown
		.split("\n")
		.map((line) => {
			const open = /^\s*(`{3,}|~{3,})/.exec(line);

			if (open && (!fence || open[1].startsWith(fence))) {
				fence = fence ? undefined : open[1];

				return line;
			}

			return fence ? line : linkLine(escapeDollars(line), board);
		})
		.join("\n");
};

export default function beadLinks(pi: ExtensionAPI): void {
	const board: Board = { repo: "", port: DEFAULT_PORT, ids: new Set() };

	const refresh = async (cwd: string): Promise<void> => {
		const listed = await listIds(cwd);

		if (listed) {board.ids = new Set(listed);}
	};

	pi.on("session_start", async (_event, ctx) => {
		board.repo = ctx.cwd;
		board.port = boardPort();
		await refresh(ctx.cwd);
	});
	// A turn may create Beads with a tool call, so the ids are reloaded after each turn,
	// in time for the next reply to link them.
	pi.on("turn_end", async (_event, ctx) => {
		await refresh(ctx.cwd);
	});
	// Only the assistant's reply is drawn with links; the message pi keeps stays as written.
	pi.registerMarkdownTransformer((markdown, context) =>
		context.messageType === "assistant" ? linkMarkdown(markdown, board) : markdown,
	);
}
