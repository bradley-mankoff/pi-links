/**
 * pi-links: turns each real Bead id and each existing file path in the model's replies into
 * a link, so a Ctrl-click opens it beside the conversation (fac-qpv.7.1). One markdown
 * transformer walks each reply once, so neither recogniser can link inside the other's
 * output.
 *
 * A Bead link is http://127.0.0.1:<port>/#/board?issue=<id>&workspace=<repo path>: the board
 * otherwise looks the id up in whichever project it last showed, so the workspace names the
 * session's repo and the link works whatever the board was showing. The port comes from
 * `BEADS_BOARD_PORT`, and is 3917 without one. An id becomes a link only when it exists in
 * the session's repo: the extension loads the ids with `bd list --all --brief --json
 * --limit 0` at session start and again after each turn, so a word that looks like an id,
 * such as beads-ui, stays plain. The limit is 0 because bd's default answer is the first 50
 * Beads, and a project with more would leave its later ids plain.
 *
 * A file link's target is the file's absolute file:// address, with the path shown as the
 * model wrote it. This is the contract herdr-click-open at
 * ~/Developer/projects/herdr-click-open opens on Ctrl-click, rendering .md files, and the
 * default app opens on a plain click. A path becomes a file link only when it names an
 * existing file: a bare word holding a / or a ., or a code span holding only a path. A relative
 * path resolves against the git repository root of the session's working folder first, then
 * against the working folder itself; the repository root is found once per session and is absent
 * outside a git repository, where only the working folder is used. An absolute path and a path
 * under ~ resolve as written. This is resolution of the path the model wrote, never a search: a
 * bare name that resolves in neither place stays plain.
 * A trailing :42, :42:5 or :42-50 becomes #L42 or #L42C5 on the address. This behaviour moves
 * here from the loose file-links.ts, whose paths were resolved against pi's process folder;
 * the session's working folder is the folder a reply is written in, so it is the base here.
 *
 * Fenced code blocks, autolinks and URLs are kept as written. A Markdown link the model wrote
 * to a file, such as [plan](docs/plan.md), is a small backstop: when its target is not a URL
 * and resolves, by the same rule as a bare path (repository root, then working folder), to an
 * existing file, its target is replaced with the file's absolute file:// address and its shown
 * words are kept. The model is told not to write such links; this only puts an existing path
 * into the link contract's form. A Markdown link whose target names no existing file, is
 * already a URL, or is a Bead id or the board is kept exactly as written. A code span is
 * left as it is too, unless it holds only a known id or only a path: that word is linked
 * with its code styling kept, so `fac-abc` in backticks becomes a clickable `fac-abc`.
 *
 * The links are markdown links handed to pi through its markdown transformer, so pi's
 * renderer draws the word alone, clickable, and the reply text pi keeps for the model never
 * holds a link. Writing the terminal's own escapes into the reply looked right in print
 * mode, which passes the text through, but pi's TUI stripped them, leaving the URL in the
 * conversation (pi-links-gzj).
 *
 * Each `$` before a digit is written `\$` first. The pi version the Factory pins (pi-tui 1.3.0)
 * reads a `$` with no closing `$` as the start of a formula when the rest of the paragraph has
 * a bracket or an operator such as `(`, and then draws the rest of the paragraph as raw text,
 * so a link after a dollar amount shows as markdown (pi-links-eqy). pi-tui 1.7.0 treats a
 * `$` before a digit as currency, so this escape can go once the Factory's pi is 1.7.0 or
 * later. A `$` before anything else is left alone: a shell variable such as `$HOME` still
 * swallows the links after it on 1.7.0, and that belongs to pi upstream.
 *
 * The extension also steers the model to write file references in the form this linker can
 * link, from the start rather than repaired afterwards: on `before_agent_start` it adds the
 * path guideline to pi's structured `promptGuidelines`, never by returning a whole system
 * prompt, so pi diffs the changed prompt section instead of throwing away the model's cached
 * prompt each turn. `systemPromptOptions` has been on `before_agent_start` since pi 0.68.0,
 * so it is present on both pi versions the Factory runs (1.7.0 and 1.8.0), with
 * `promptGuidelines` always an array there.
 */
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const DEFAULT_PORT = 3917;

/**
 * The path guideline added to every session's system prompt: how the model is to name a
 * file so the path this linker resolves is the path it writes. The wording is the starting
 * text from pi-links-age.1.4, tightened by the measurement in pi-links-age.1.5 (counts on
 * that Bead): the shipped text left a file at the repository root written by its bare name
 * and a file referred to again by its shorthand, so the tightened text names both cases.
 */
const PATH_GUIDELINE =
	"When you name a file, every time you name it, write its path from the repository root (for example docs/plan.md), or its full path when it is outside the repository, as plain text or in backticks. Never give a file's bare name alone, not even when referring again to a file you already named by its path, and not even for a file at the repository root, where you must write ./ plus the name (for example ./README.md) or its full path. Do not wrap a path in a Markdown link.";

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

/** `command`'s standard output in `cwd`, or undefined when it fails or prints too much. */
const commandText = (
	command: string,
	args: Array<string>,
	cwd: string,
	maxBuffer: number,
): Promise<string | undefined> =>
	new Promise((done) => {
		execFile(command, args, { cwd, timeout: 10_000, maxBuffer }, (err, stdout) => {
			if (err) {return done(undefined);}

			done(stdout);
		});
	});

/** The ids the session's repo holds, or undefined when bd could not be asked. */
const listIds = async (cwd: string): Promise<Array<string> | undefined> => {
	const stdout = await commandText(
		"bd",
		["list", "--all", "--brief", "--json", "--limit", "0"],
		cwd,
		64 * 1024 * 1024,
	);

	if (stdout === undefined) {return undefined;}

	try {
		const parsed: unknown = JSON.parse(stdout);

		if (!Array.isArray(parsed)) {return undefined;}

		return parsed.flatMap((row) => {
			if (!isBeadRow(row)) {return [];}

			const id: unknown = row.id;

			return typeof id === "string" ? [id] : [];
		});
	} catch {
		return undefined;
	}
};

/** The git repository root of `cwd`, or undefined outside a git repository or when git fails. */
const findGitRoot = async (cwd: string): Promise<string | undefined> => {
	const stdout = await commandText("git", ["rev-parse", "--show-toplevel"], cwd, 1024 * 1024);
	const root = stdout?.trim();

	return root || undefined;
};

/**
 * Where a reply's links point, and the words that may become one: the session's repo, the
 * board's port, the ids that repo holds, and the git repository root of the session's
 * working folder (found once per session, and absent outside a git repository).
 */
type Board = { repo: string; port: number; ids: Set<string>; gitRoot: string | undefined };

const boardUrl = (id: string, board: Board): string =>
	`http://127.0.0.1:${board.port}/#/board?issue=${encodeURIComponent(id)}&workspace=${encodeURIComponent(board.repo)}`;

/** A markdown link to one Bead on the board, drawn as `shown`: the id, or its code span. */
const linkTo = (shown: string, id: string, board: Board): string => `[${shown}](<${boardUrl(id, board)}>)`;

/** Existing links, autolinks and URLs. A link here may still be rewritten by `rewriteMarkdownLink` when it is a model-written link to an existing file; autolinks and URLs are kept. */
const LINK_OR_URL = /\[[^\]\n]*\]\([^)\n]*\)|<[^>\s]+>|\b[a-z][\w+.-]*:\/\/\S+/;

/** A code span: a reply keeps it as written, except one holding only a known id or only a path. */
const CODE_SPAN = /`[^`\n]+`/;

/** The pattern of a Bead id, which a code span's whole content must match to be linked as a Bead. */
const ID_PATTERN = String.raw`[a-z][\w.-]*\w`;
const WHOLE_ID = new RegExp(`^${ID_PATTERN}$`, "i");

/**
 * Today's Bead matching, kept exactly as it was before file paths joined the pass: a word
 * starting where the character before it is not a word character, a dot or a hyphen. Keeping
 * that lookbehind here, rather than the path pass's wider one, is what lets the Bead
 * recogniser still find an id inside a word the path recogniser has consumed, such as
 * fac-abc/fac-def or @fac-abc.
 */
const BEAD_WORD = new RegExp(`(?<![\\w.-])(${ID_PATTERN})`, "gi");

/**
 * The Bead recogniser, as its own function beside the path recogniser (`fileUrlFor`): the
 * text with each known Bead id in it linked to the board, and everything else as written.
 * A caller decides when Bead matching may run; this decides only where the ids are.
 */
const beadLinkIn = (text: string, board: Board): string =>
	text.replaceAll(BEAD_WORD, (match: string, id: string | undefined) =>
		id !== undefined && board.ids.has(id) ? linkTo(id, id, board) : match,
	);

/**
 * The pattern of a path as file-links.ts read one: an optional ~, ./ or ../ or / lead, then
 * word characters joined by /. A bare word must also hold a / or a . to be tried as a path,
 * so every plain word is not looked up on disk.
 */
const PATH_PATTERN = String.raw`(?:~|\.{1,2})?\/?[\w.@+-]+(?:\/[\w.@+-]+)*`;

/** A line suffix after a path: :42, :42:5 or :42-50. */
const LINE_SUFFIX = String.raw`:\d+(?:[:-]\d+)?`;

/** A line suffix after a path, or none. */
const LINE_PATTERN = String.raw`(?:${LINE_SUFFIX})?`;

/** A whole code-span content that is one path with an optional line suffix. */
const WHOLE_PATH = new RegExp(`^(${PATH_PATTERN})${LINE_PATTERN}$`);

/**
 * The absolute file:// address a written path names, with its line suffix (:42, :42:5 or
 * :42-50) as a #L42 or #L42C5 fragment, or undefined when it names no existing file (a
 * folder included). An absolute path and a path under ~ resolve as written. A relative
 * path resolves against the git repository root first, then against the working folder,
 * so a path written from the repository root links even when pi runs in a subfolder, and
 * the repository-root file wins when both resolve. Outside a git repository there is no
 * root, so only the working folder is tried. Nothing else is tried: a bare name that
 * resolves in neither place stays plain, and is never searched for.
 */
const fileUrlFor = (written: string, board: Board, suffix = ""): string | undefined => {
	const workingFolder = board.repo || process.cwd();

	const bases =
		board.gitRoot && board.gitRoot !== workingFolder ? [board.gitRoot, workingFolder] : [workingFolder];

	const candidates = written.startsWith("~/")
		? [resolve(homedir(), written.slice(2))]
		: isAbsolute(written)
			? [written]
			: bases.map((base) => resolve(base, written));

	const absolute = candidates.find((candidate) => {
		try {
			return statSync(candidate).isFile();
		} catch {
			return false;
		}
	});

	if (!absolute) {return undefined;}

	const lineSuffix = /^:(\d+)(?::(\d+))?/.exec(suffix);
	const fragment = lineSuffix ? `#L${lineSuffix[1]}${lineSuffix[2] ? `C${lineSuffix[2]}` : ""}` : "";

	return pathToFileURL(absolute).href + fragment;
};

/**
 * Leftmost alternative wins: existing links, autolinks and URLs match first (a Markdown link
 * the model wrote to an existing file is then rewritten by `rewriteMarkdownLink`; see
 * `linkLine`), then
 * code spans, then a whole word that may be a Bead id or a path, then a word matched as a
 * Bead id alone. The path alternative's wider lookbehind keeps a path from starting inside
 * another word or path, and the later Bead alternative, with today's narrower lookbehind,
 * rescues an id the path pattern cannot start at, such as the fac-abc in ~~fac-abc~~: no
 * match can start at either tilde (the first has no word character after it, the second is
 * behind a tilde), so the id is found at the f. Listing the path first keeps file links
 * ahead where both could start. A sentence's trailing dot is not part of the link, so
 * "fac-abc.1." and "see notes.md." link the word and keep the dot, handled in linkLine.
 */
const KEPT_CODE_OR_WORD = new RegExp(
	`(${LINK_OR_URL.source})|(${CODE_SPAN.source})|(?<![\\w/.~@+-])(${PATH_PATTERN})${LINE_PATTERN}|(?<![\\w.-])(${ID_PATTERN})`,
	"gi",
);

/** A Markdown link as written: the shown words in brackets and the target in parentheses. */
const MARKDOWN_LINK = /^\[([^\]\n]*)\]\(([^)\n]*)\)$/;

/**
 * A target that is already a URL, a protocol-relative address or a bare fragment: a scheme
 * followed by `://`, a `file:`, `mailto:` or `tel:` target, a leading `//`, or a leading
 * `#`. A path holding a line suffix, such as `notes.md:42`, is none of these: its colon
 * follows other path characters rather than naming a listed scheme.
 */
const URL_TARGET = /^(?:[a-z][\w+.-]*:\/\/|\/\/|#|(?:file|mailto|tel):)/i;

/** A path holding a line suffix at its end: the path, then the suffix. */
const PATH_WITH_LINE_SUFFIX = new RegExp(`^(.+?)(${LINE_SUFFIX})$`);

/**
 * One link, autolink or URL matched in a reply, as written, except for a Markdown link the
 * model wrote to an existing file: when its target is not a URL and resolves, by the same
 * rule as a bare path (`fileUrlFor`: repository root, then working folder; absolute and
 * `~` paths as written), to an existing file, the target is replaced with the file's
 * absolute file:// address and the shown words are kept. A line suffix on the target,
 * such as `docs/plan.md:42`, carries over as `#L42` through `fileUrlFor`, and a `#fragment`
 * on the target carries over when there is no line suffix. Anything else is kept exactly as
 * written: a target naming no existing file (a folder included), a target that is already a
 * URL (the board included), a target that is a known Bead id, a target holding whitespace
 * or a title, and every autolink and bare URL.
 */
const rewriteMarkdownLink = (match: string, board: Board): string => {
	const parsed = MARKDOWN_LINK.exec(match);

	if (!parsed) {return match;}

	const shown = parsed[1];
	const rawTarget = parsed[2].trim();

	const target =
		rawTarget.startsWith("<") && rawTarget.endsWith(">") ? rawTarget.slice(1, -1).trim() : rawTarget;

	if (!target || /\s/.test(target) || URL_TARGET.test(target)) {return match;}

	const fragmentIndex = target.indexOf("#");
	const beforeFragment = fragmentIndex >= 0 ? target.slice(0, fragmentIndex) : target;
	const writtenFragment = fragmentIndex >= 0 ? target.slice(fragmentIndex + 1) : "";
	const suffixMatch = PATH_WITH_LINE_SUFFIX.exec(beforeFragment);
	const path = suffixMatch ? suffixMatch[1] : beforeFragment;
	const suffix = suffixMatch ? suffixMatch[2] : "";

	if (!path || board.ids.has(path)) {return match;}

	const url = fileUrlFor(path, board, suffix);

	if (!url) {return match;}

	const fragment = writtenFragment && !suffix ? `#${writtenFragment}` : "";

	return `[${shown}](<${url}${fragment}>)`;
};

/**
 * One code span matched in a reply: linked as a Bead when it holds only a known id, as a file
 * when it holds only a path to an existing file, and kept as written otherwise, including
 * when a backtick touches it (see `linkLine`).
 */
const linkCodeSpan = (span: string, touched: boolean, board: Board): string => {
	if (touched) {return span;}

	const content = span.slice(1, -1);

	if (WHOLE_ID.test(content) && beadLinkIn(content, board) !== content) {
		return linkTo(span, content, board);
	}

	const pathMatch = WHOLE_PATH.exec(content);

	const url = pathMatch && fileUrlFor(pathMatch[1], board, pathMatch[0].slice(pathMatch[1].length));

	return url ? `[${span}](<${url}>)` : span;
};

/**
 * Replaces one match of KEPT_CODE_OR_WORD. A match from the link-or-URL alternative goes to
 * `rewriteMarkdownLink`, which rewrites only a Markdown link the model wrote to an existing
 * file and keeps everything else as written. A code span holding only a known id becomes a Bead
 * link around the span, `[`fac-abc`](<url>)`; a span holding only a path to an existing file
 * becomes a file link the same way. A span with a backtick touching it, such as the inner
 * pair of ``fac-abc``, is kept, so the link never lands inside a longer run of backticks. A
 * bare word is linked as a known Bead id first, so fac-abc.1 keeps its board link even though
 * it also reads as a path; otherwise it is linked as a file when it holds a / or a . and names
 * an existing file, with any line suffix kept in the shown words and any trailing sentence
 * dots kept outside the link. A word that is neither a known id as a whole nor an existing
 * file falls back to the Bead recogniser inside it, with today's matching, so fac-abc/fac-def,
 * fac-abc:42, fac-abc-, @fac-abc and /fac-abc link their ids as they did before file paths
 * joined the pass. The file check runs before that fallback, so a file link still takes
 * priority and neither kind of link lands inside the other. A word matched by the Bead
 * alternative alone (a tilde case the path pattern cannot start at, such as
 * ~~fac-abc~~) goes straight to that same Bead recogniser.
 */
const linkLine = (line: string, board: Board): string => {
	return line.replaceAll(
		KEPT_CODE_OR_WORD,
		(
			match,
			linkOrUrl: string | undefined,
			span: string | undefined,
			word: string | undefined,
			beadWord: string | undefined,
			offset: number,
		) => {
			if (linkOrUrl !== undefined) {return rewriteMarkdownLink(match, board);}

			if (span !== undefined) {
				const touched = line[offset - 1] === "`" || line[offset + match.length] === "`";

				return linkCodeSpan(span, touched, board);
			}

			if (beadWord !== undefined) {return beadLinkIn(match, board);}

			if (word === undefined) {return match;}

			const path = word.replace(/\.+$/, "");
			const trailingDots = word.slice(path.length);
			const suffix = match.slice(word.length);

			if (!suffix && WHOLE_ID.test(path)) {
				const linked = beadLinkIn(path, board);

				if (linked !== path) {return `${linked}${trailingDots}`;}
			}

			if (path.includes("/") || path.includes(".")) {
				const url = fileUrlFor(path, board, suffix);

				if (url) {return `[${path}${suffix}](<${url}>)${trailingDots}`;}
			}

			return beadLinkIn(match, board);
		},
	);
};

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
 * and file paths linked; the fences themselves and their lines are kept.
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
	const board: Board = { repo: "", port: DEFAULT_PORT, ids: new Set(), gitRoot: undefined };

	const refresh = async (cwd: string): Promise<void> => {
		const listed = await listIds(cwd);

		if (listed) {board.ids = new Set(listed);}
	};

	// The path guideline rides pi's structured prompt guidelines, not a returned whole
	// system prompt, so the prompt does not change from turn to turn and pi keeps the
	// model's cached prompt. It is added once: a later handler or a later turn must not
	// see it twice.
	pi.on("before_agent_start", (event) => {
		const guidelines = event.systemPromptOptions.promptGuidelines;

		if (!guidelines.includes(PATH_GUIDELINE)) {
			guidelines.push(PATH_GUIDELINE);
		}
	});
	pi.on("session_start", async (_event, ctx) => {
		board.repo = ctx.cwd;
		board.port = boardPort();
		// Found once per session: a relative path is read from the repository root first.
		board.gitRoot = await findGitRoot(ctx.cwd);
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
