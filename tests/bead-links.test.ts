/**
 * A Bead id in a reply becomes a link to that Bead on the board, naming its project
 * (fac-qpv.7.1). These tests drive the seam the Bead names: the markdown transformer pi
 * renders an assistant message through. A reply's words go in, and the markdown pi's
 * renderer draws comes out; the message pi holds for the model is never touched. The board
 * is at 127.0.0.1, its port from BEADS_BOARD_PORT or 3917, and its workspace is the
 * session's repo path, so a link opens the Bead in the right project.
 *
 * One test drives a real pi session in print mode, because the model's context is only
 * visible on the wire, through the provider at the edge.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import type { ExtensionHandler, MarkdownTransformContext, MarkdownTransformer, SessionStartEvent, TurnEndEvent } from "@earendil-works/pi-coding-agent";

const repoRoot = path.resolve(import.meta.dirname, "..");
const extension = path.join(repoRoot, "extensions", "bead-links.ts");
const testProvider = path.join(repoRoot, "tests", "fixtures", "bead-links-test-provider.ts");

/** One temporary Mac with its own Beads repo and pi folder. */
type Workspace = { dir: string; home: string; agentDir: string; log: string };

/** bd in the repo, under the repo's own HOME, as a Project Manager's shell runs it. */
const bd = (dir: string, home: string, args: Array<string>): void => {
	execFileSync("bd", args, {
		cwd: dir,
		env: { ...process.env, HOME: home, BD_NON_INTERACTIVE: "1" },
		stdio: "pipe",
	});
};

let template: string | undefined;

after(() => {
	if (template) {fs.rmSync(template, { recursive: true, force: true });}
});

/** One `bd init`, made once and copied, so each test starts from the same empty repo. */
function templateRepo(): string {
	if (template) {return template;}

	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bead-links-template-"));
	const home = path.join(dir, "home");
	fs.mkdirSync(home, { recursive: true });
	execFileSync("git", ["init", "-q", dir], { stdio: "pipe" });
	bd(dir, home, ["init", "--prefix", "fac", "--skip-agents", "--skip-hooks", "--non-interactive", "--quiet"]);
	template = dir;

	return dir;
}

function makeWorkspace(): Workspace {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bead-links-")));
	fs.cpSync(templateRepo(), dir, { recursive: true });
	// A lock the template's init left behind must not make the copy look busy.
	fs.rmSync(path.join(dir, ".beads", "embeddeddolt.gate.lock"), { force: true });
	const home = path.join(dir, "home");
	const agentDir = path.join(dir, "pi-agent");
	fs.mkdirSync(agentDir, { recursive: true });

	return {
		dir,
		home,
		agentDir,
		log: path.join(dir, "requests.jsonl"),
	};
}

/** A Bead the reply may name; a child id needs its parent first. */
const bead = (workspace: Workspace, id: string, type = "task"): void => {
	bd(workspace.dir, workspace.home, ["create", `Bead ${id}`, "--id", id, "--type", type, "--quiet"]);
};

const assistant: MarkdownTransformContext = { messageType: "assistant", isStreaming: false, availableWidth: 80 };
const fromTheUser: MarkdownTransformContext = { messageType: "user", isStreaming: false, availableWidth: 80 };

/** The events the extension subscribes to; a test naming another one is a mistake. */
type EventName = "session_start" | "turn_end";

/** A session or turn event the extension handles, with pi's session context. */
type TestEvent = SessionStartEvent | TurnEndEvent;

/** The handler the extension registers for a session or turn event. */
type TestHandler = ExtensionHandler<TestEvent>;

/** The pi surface the extension uses: subscribing and registering its transformer. */
type TestPi = {
	on(event: EventName, handler: TestHandler): void;
	registerMarkdownTransformer(candidate: MarkdownTransformer): void;
};

/** Whether a loaded module is the extension, with its default factory. */
function isExtensionModule(value: unknown): value is { default: (pi: TestPi) => void } {
	return typeof value === "object" && value !== null && "default" in value && typeof value.default === "function";
}

/** The events and transformer pi receives from the extension, standing in for pi's API. */
type Seam = {
	fire: (event: EventName, cwd: string) => Promise<void>;
	transform: MarkdownTransformer;
};

/** The extension as pi loads it: the handlers it subscribes, and the transformer it registers. */
async function loadExtension(): Promise<Seam> {
	const handlers = new Map<EventName, TestHandler>();
	let transformer: MarkdownTransformer | undefined;

	const pi: TestPi = {
		on(event: EventName, handler: TestHandler): void {
			handlers.set(event, handler);
		},
		registerMarkdownTransformer(candidate: MarkdownTransformer): void {
			transformer = candidate;
		},
	};

	const loaded: unknown = await import(extension);

	if (!isExtensionModule(loaded)) {
		assert.fail("the extension has a default export");
	}

	loaded.default(pi);
	assert.ok(transformer, "the extension registered a markdown transformer");

	return {
		fire: async (event, cwd) => {
			const handler = handlers.get(event);
			assert.ok(handler, `the extension subscribed to ${event}`);
			await handler({}, { cwd });
		},
		transform: transformer,
	};
}

/** The extension with a session already started in `cwd`, its ids loaded when it can. */
async function startSessionIn(cwd: string): Promise<Seam> {
	const seam = await loadExtension();
	await seam.fire("session_start", cwd);

	return seam;
}

/** An assistant reply as pi's renderer receives it, after the extension's transformer. */
async function renderReply(
	workspace: Workspace,
	markdown: string,
	context: MarkdownTransformContext = assistant,
): Promise<string> {
	const { transform } = await startSessionIn(workspace.dir);

	return transform(markdown, context);
}

/** An assistant reply after a session started in `cwd`. */
async function renderReplyFrom(cwd: string, markdown: string): Promise<string> {
	const seam = await startSessionIn(cwd);

	return seam.transform(markdown, assistant);
}

type PiOutput = { status: number | null; stdout: string; stderr: string };

/** A pi session in print mode with the extension, the test provider and the test's reply. */
function runPi(workspace: Workspace, prompts: Array<string>, reply: string): PiOutput {
	const env: NodeJS.ProcessEnv = { ...process.env };
	delete env.BEADS_BOARD_PORT;

	const result = spawnSync(
		"pi",
		[
			"-ns",
			"-ne",
			"-e",
			extension,
			"-e",
			testProvider,
			"--model",
			"bead-links-test/reply",
			"-p",
			...prompts,
		],
		{
			cwd: workspace.dir,
			encoding: "utf8",
			env: {
				...env,
				HOME: workspace.home,
				PI_CODING_AGENT_DIR: workspace.agentDir,
				PI_SKIP_VERSION_CHECK: "1",
				PI_OFFLINE: "1",
				PI_TELEMETRY: "0",
				BEAD_LINKS_TEST_REPLY: reply,
				BEAD_LINKS_TEST_LOG: workspace.log,
			},
		},
	);

	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** What the test provider logged for one request: the messages it carried and its system prompt. */
type LoggedRequest = { messages: Array<string>; systemPrompt: string };

/** Whether a provider log line parsed to what the test provider logs for one request. */
function isLoggedRequest(value: unknown): value is LoggedRequest {
	return (
		typeof value === "object" &&
		value !== null &&
		"messages" in value &&
		"systemPrompt" in value &&
		Array.isArray(value.messages) &&
		value.messages.every((entry) => typeof entry === "string") &&
		typeof value.systemPrompt === "string"
	);
}

/** Every request the test provider logged in `workspace`, in the order it received them. */
const loggedRequests = (workspace: Workspace): Array<LoggedRequest> =>
	fs
		.readFileSync(workspace.log, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => {
			const parsed: unknown = JSON.parse(line);

			if (!isLoggedRequest(parsed)) {
				assert.fail("the provider log holds the messages and the system prompt of each request");
			}

			return parsed;
		});

/** The board's URL for one Bead: the id, and the project as the session's repo path. */
const board = (id: string, repoPath: string, port = 3917): string =>
	`http://127.0.0.1:${port}/#/board?issue=${id}&workspace=${encodeURIComponent(repoPath)}`;

/** The markdown link pi's renderer draws as the id alone, clickable. */
const link = (id: string, repoPath: string, port = 3917): string => `[${id}](<${board(id, repoPath, port)}>)`;

/** The same link around the id's code span, so the id is drawn in code styling and clickable. */
const codeLink = (id: string, repoPath: string, port = 3917): string =>
	`[\`${id}\`](<${board(id, repoPath, port)}>)`;

/** The markdown link pi's renderer draws as the written path alone, pointing at the file's absolute file:// address. */
const fileLink = (shown: string, absolutePath: string, fragment = ""): string =>
	`[${shown}](<file://${absolutePath}${fragment}>)`;

/** The same file link around the path's code span, so the path is drawn in code styling and clickable. */
const codeFileLink = (written: string, absolutePath: string, fragment = ""): string =>
	fileLink(`\`${written}\``, absolutePath, fragment);

/** One docs/plan.md file in a workspace, at its absolute path. */
const writePlanFile = (workspace: Workspace): string => {
	const planFile = path.join(workspace.dir, "docs", "plan.md");
	fs.mkdirSync(path.join(workspace.dir, "docs"), { recursive: true });
	fs.writeFileSync(planFile, "# Plan\n");

	return planFile;
};

/** The theme pi-tui draws a reply with, standing in for its MarkdownTheme. */
type PiTuiTheme = Record<string, ((text: string) => string) | undefined>;

/** The pieces of pi-tui's Markdown component a reply is drawn with. */
type PiTuiMarkdown = new (
	text: string,
	paddingX: number,
	paddingY: number,
	theme: PiTuiTheme,
) => { render(width: number): Array<string> };

/** Whether a loaded module holds pi-tui's Markdown component. */
function isPiTuiModule(value: unknown): value is { Markdown: PiTuiMarkdown } {
	return typeof value === "object" && value !== null && "Markdown" in value && typeof value.Markdown === "function";
}

/**
 * pi-tui's Markdown component from the pi this machine runs, the renderer replies are drawn
 * with. The `pi` on PATH is the one runPi spawns, so the component is the one pi uses; pi-tui
 * sits beside it in pi-coding-agent's node_modules, where the binary's own path finds it.
 */
async function piTuiMarkdown(): Promise<PiTuiMarkdown> {
	const bin = fs.realpathSync(execFileSync("which", ["pi"], { encoding: "utf8" }).trim());
	const entry = createRequire(bin).resolve("@earendil-works/pi-tui");
	const imported: unknown = await import(pathToFileURL(entry).href);

	if (!isPiTuiModule(imported)) {
		assert.fail("pi-tui exports a Markdown component");
	}

	return imported.Markdown;
}

/** A reply drawn by pi-tui's Markdown component, with a theme that leaves every word as it is. */
async function drawReply(markdown: string): Promise<string> {
	const Markdown = await piTuiMarkdown();

	const theme = new Proxy({}, {
		get: (_theme, style) => (style === "highlightCode" ? undefined : (text: string) => text),
	});

	return new Markdown(markdown, 0, 0, theme).render(200).join("\n");
}

/**
 * The drawn reply with its colour codes and hyperlink wrappers removed, and the spaces the
 * renderer pads each line with to its width: the words pi shows.
 */
const visibleText = (drawn: string): string =>
	drawn
		.replaceAll(/\u001b\]8;;[^\u001b]*\u001b\\/g, "")
		.replaceAll(/\u001b\[[0-9;]*m/g, "")
		.replaceAll(/ +$/gm, "");

/** The URL of each hyperlink in a drawn reply, in the order they appear. */
const hyperlinkTargets = (drawn: string): Array<string> =>
	[...drawn.matchAll(/\u001b\]8;;([^\u001b]+)\u001b\\/g)].map((match) => match[1]);

/** The words each hyperlink in a drawn reply wraps, in the order they appear. */
const hyperlinkTexts = (drawn: string): Array<string> =>
	[...drawn.matchAll(/\u001b\]8;;[^\u001b]+\u001b\\([^\u001b]*)\u001b\]8;;\u001b\\/g)].map((match) => match[1]);

test("a Bead id in an assistant reply becomes a markdown link to that Bead on the board, in the session's repo", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc", "epic");
		bead(workspace, "fac-abc.1");
		const rendered = await renderReply(workspace, "Bead fac-abc.1 is ready.");
		assert.equal(rendered, `Bead ${link("fac-abc.1", workspace.dir)} is ready.`);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("the board's port comes from BEADS_BOARD_PORT, and is 3917 without it", async () => {
	const workspace = makeWorkspace();
	const original = process.env.BEADS_BOARD_PORT;

	try {
		bead(workspace, "fac-abc");
		delete process.env.BEADS_BOARD_PORT;
		assert.equal(
			await renderReply(workspace, "Bead fac-abc is ready."),
			`Bead ${link("fac-abc", workspace.dir, 3917)} is ready.`,
		);

		process.env.BEADS_BOARD_PORT = "4400";
		assert.equal(
			await renderReply(workspace, "Bead fac-abc is ready."),
			`Bead ${link("fac-abc", workspace.dir, 4400)} is ready.`,
		);
	} finally {
		if (original === undefined) {delete process.env.BEADS_BOARD_PORT;}
		else {process.env.BEADS_BOARD_PORT = original;}

		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("only ids that exist in the repo become links; a fenced block, a code span with more than an id, existing links and the user's own words stay as they are", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc", "epic");
		bead(workspace, "fac-abc.1");

		const reply = [
			"Bead fac-abc.1 is ready.",
			"",
			"fac-abc.9, beads-ui and file-links are not Beads.",
			"",
			"`bd show fac-abc.1` in a code span stays plain.",
			"",
			"```text",
			"fac-abc.1",
			"```",
			"",
			"[the Bead](http://127.0.0.1:3917/#/board?issue=fac-abc.1) stays a link.",
			"http://127.0.0.1:3917/#/board?issue=fac-abc.1 stays a URL.",
			"",
			"Bead fac-abc.1.",
		].join("\n");

		const linked = reply
			.replace("Bead fac-abc.1 is ready.", `Bead ${link("fac-abc.1", workspace.dir)} is ready.`)
			.replace("Bead fac-abc.1.", `Bead ${link("fac-abc.1", workspace.dir)}.`);

		assert.equal(await renderReply(workspace, reply), linked);
		assert.equal(await renderReply(workspace, reply, fromTheUser), reply, "the user's words are not linked");
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Bead created during one turn becomes a link in the next turn's reply", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc", "epic");
		const seam = await startSessionIn(workspace.dir);
		bead(workspace, "fac-abc.2");
		await seam.fire("turn_end", workspace.dir);
		assert.equal(
			seam.transform("I made Bead fac-abc.2.", assistant),
			`I made Bead ${link("fac-abc.2", workspace.dir)}.`,
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("the model's context holds the reply as written, with no link in it", () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc");
		const reply = "Bead fac-abc is ready.";
		const run = runPi(workspace, ["what is next?", "and now?"], reply);
		assert.equal(run.status, 0, run.stderr);
		assert.equal(run.stdout, `${reply}\n`, "the printed reply holds the id, not a link or an escape");

		const requests = loggedRequests(workspace);

		assert.equal(requests.length, 2, "both prompts reached the model");
		assert.ok(
			requests[1].messages.includes(reply),
			`the second request carried the earlier reply as written: ${JSON.stringify(requests[1].messages)}`,
		);
		assert.ok(
			!requests[1].messages.some((text) => text.includes("](<") || text.includes("\u001b]8;")),
			"no link reached the model",
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("the system prompt the model receives holds the path guideline, on every turn", () => {
	const workspace = makeWorkspace();

	try {
		const run = runPi(workspace, ["what is next?", "and now?"], "answered");
		assert.equal(run.status, 0, run.stderr);

		const systemPrompts = loggedRequests(workspace).map((request) => request.systemPrompt);

		const guideline =
			"When you name a file, every time you name it, write its path from the repository root (for example docs/plan.md), or its full path when it is outside the repository, as plain text or in backticks. Never give a file's bare name alone, not even when referring again to a file you already named by its path, and not even for a file at the repository root, where you must write ./ plus the name (for example ./README.md) or its full path. Do not wrap a path in a Markdown link.";

		assert.equal(systemPrompts.length, 2, "both prompts reached the model");

		for (const systemPrompt of systemPrompts) {
			assert.ok(systemPrompt.includes(guideline), "the system prompt holds the path guideline");
			assert.equal(systemPrompt.split(guideline).length - 1, 1, "the guideline appears once");
		}
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a dollar amount before a Bead id is escaped, so pi's renderer does not read the link as part of a formula", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc");
		const rendered = await renderReply(workspace, "Server on the $0 mix, teams only (fac-abc) is waiting.");
		assert.equal(rendered, `Server on the \\$0 mix, teams only (${link("fac-abc", workspace.dir)}) is waiting.`);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("pi-tui draws the dollar amount and the Bead's link in the same paragraph", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc");
		const reply = await renderReply(workspace, "Server on the $0 mix, teams only (fac-abc) is waiting.");
		const drawn = await drawReply(reply);
		assert.equal(visibleText(drawn), "Server on the $0 mix, teams only (fac-abc) is waiting.");
		assert.deepEqual(hyperlinkTargets(drawn), [board("fac-abc", workspace.dir)]);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a dollar amount on the first line of a paragraph is escaped when the Bead id is on a later line", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc");
		const reply = "Between $5 and $10\na month (fac-abc).";
		const rendered = await renderReply(workspace, reply);
		assert.equal(rendered, `Between \\$5 and \\$10\na month (${link("fac-abc", workspace.dir)}).`);
		assert.deepEqual(hyperlinkTargets(await drawReply(rendered)), [board("fac-abc", workspace.dir)]);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a dollar amount in a code span is left as written", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc");
		assert.equal(
			await renderReply(workspace, "Run `echo $5` for (fac-abc)."),
			`Run \`echo $5\` for (${link("fac-abc", workspace.dir)}).`,
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a dollar amount in a fenced code block is left as written", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc");
		const reply = ["```text", "$5 in a block", "```"].join("\n");
		assert.equal(await renderReply(workspace, reply), reply);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a dollar sign already escaped is not escaped twice", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc");
		assert.equal(
			await renderReply(workspace, String.raw`Pay \$5, then (fac-abc).`),
			`Pay \\$5, then (${link("fac-abc", workspace.dir)}).`,
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a $$ is left as written", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc");
		assert.equal(
			await renderReply(workspace, "See $$y$$, then (fac-abc)."),
			`See $$y$$, then (${link("fac-abc", workspace.dir)}).`,
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a $ before a letter, such as $x$ or $HOME, is left as written", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc");
		assert.equal(
			await renderReply(workspace, "Set $x$ or $HOME, then (fac-abc)."),
			`Set $x$ or $HOME, then (${link("fac-abc", workspace.dir)}).`,
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a user's message keeps its dollar amounts as written", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc");
		const reply = "Server on the $0 mix, teams only (fac-abc) is waiting.";
		assert.equal(await renderReply(workspace, reply, fromTheUser), reply);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a code span holding only a known Bead id becomes a link to that Bead, with the id kept in code", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc", "epic");
		assert.equal(
			await renderReply(workspace, "The Bead `fac-abc` is next."),
			`The Bead ${codeLink("fac-abc", workspace.dir)} is next.`,
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("pi-tui draws a code span holding only a known Bead id as a link whose text is the id", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc", "epic");
		const drawn = await drawReply(await renderReply(workspace, "The Bead `fac-abc` is next."));
		assert.equal(visibleText(drawn), "The Bead fac-abc is next.");
		assert.deepEqual(hyperlinkTexts(drawn), ["fac-abc"]);
		assert.deepEqual(hyperlinkTargets(drawn), [board("fac-abc", workspace.dir)]);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a code span holding a known Bead id with a .N suffix is linked as it would be in plain text", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc", "epic");
		bead(workspace, "fac-abc.1");
		assert.equal(
			await renderReply(workspace, "The Bead `fac-abc.1` is next."),
			`The Bead ${codeLink("fac-abc.1", workspace.dir)} is next.`,
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a code span holding more than a Bead id stays as written", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc", "epic");
		const reply = "Run `bd show fac-abc` or `fac-abc.md`.";
		assert.equal(await renderReply(workspace, reply), reply);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a code span holding a string that is not a known Bead id stays as written", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc", "epic");
		const reply = "The Bead `fac-zzz` is next.";
		assert.equal(await renderReply(workspace, reply), reply);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a known Bead id inside a fenced code block stays as written, even alone on its line", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc", "epic");
		const reply = ["```text", "`fac-abc`", "```"].join("\n");
		assert.equal(await renderReply(workspace, reply), reply);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a code span holding a known Bead id that is already inside a markdown link is not linked twice", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc", "epic");
		const reply = `See [\`fac-abc\`](<${board("fac-abc", workspace.dir)}>).`;
		assert.equal(await renderReply(workspace, reply), reply);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a user's code span holding only a known Bead id stays as written", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc", "epic");
		const reply = "The Bead `fac-abc` is next.";
		assert.equal(await renderReply(workspace, reply, fromTheUser), reply);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a known Bead id inside a longer run of backticks stays as written, so the link never lands in the run's delimiters", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc", "epic");
		const reply = "Quote ``fac-abc`` as is.";
		assert.equal(await renderReply(workspace, reply), reply);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("Bead ids either side of a slash both link, as they did before file paths joined the pass", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc", "epic");
		bead(workspace, "fac-def");
		assert.equal(
			await renderReply(workspace, "See fac-abc/fac-def today."),
			`See ${link("fac-abc", workspace.dir)}/${link("fac-def", workspace.dir)} today.`,
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Bead id before a :42 still links as a Bead, with the :42 left as plain text", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc");
		assert.equal(
			await renderReply(workspace, "See fac-abc:42 today."),
			`See ${link("fac-abc", workspace.dir)}:42 today.`,
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Bead id followed by a hyphen, joined by a plus, or preceded by @ or / still links as a Bead", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc", "epic");
		bead(workspace, "fac-def");
		const abc = link("fac-abc", workspace.dir);
		const def = link("fac-def", workspace.dir);
		assert.equal(
			await renderReply(workspace, "fac-abc-, fac-abc+fac-def, /fac-abc and @fac-abc."),
			`${abc}-, ${abc}+${def}, /${abc} and @${abc}.`,
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Bead id after a tilde, as in strikethrough, still links as a Bead", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc", "epic");
		bead(workspace, "fac-abc.1");
		bead(workspace, "fac-def");
		const abc = link("fac-abc", workspace.dir);
		assert.equal(
			await renderReply(workspace, "See ~~fac-abc~~ today."),
			`See ~~${abc}~~ today.`,
		);
		assert.equal(
			await renderReply(workspace, "x~fac-abc and fac-def~fac-abc.1 today."),
			`x~${abc} and ${link("fac-def", workspace.dir)}~${link("fac-abc.1", workspace.dir)} today.`,
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an existing file's bare path in an assistant reply becomes a link to its absolute file:// address, shown as written", async () => {
	const workspace = makeWorkspace();

	try {
		fs.mkdirSync(path.join(workspace.dir, "docs"), { recursive: true });
		fs.writeFileSync(path.join(workspace.dir, "docs", "plan.md"), "# Plan\n");
		assert.equal(
			await renderReply(workspace, "See docs/plan.md for details."),
			`See ${fileLink("docs/plan.md", path.join(workspace.dir, "docs", "plan.md"))} for details.`,
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an existing file's path as a whole code span becomes a link to its absolute file:// address, shown as written", async () => {
	const workspace = makeWorkspace();

	try {
		fs.mkdirSync(path.join(workspace.dir, "docs"), { recursive: true });
		fs.writeFileSync(path.join(workspace.dir, "docs", "plan.md"), "# Plan\n");
		assert.equal(
			await renderReply(workspace, "The plan is `docs/plan.md` today."),
			`The plan is ${codeFileLink("docs/plan.md", path.join(workspace.dir, "docs", "plan.md"))} today.`,
		);
		assert.equal(
			await renderReply(workspace, "The plan is `docs/plan.md` for the user.", fromTheUser),
			"The plan is `docs/plan.md` for the user.",
			"the user's words are not linked",
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a trailing :42, :42:5 or :42-50 becomes #L42 or #L42C5 on the file address, shown as written", async () => {
	const workspace = makeWorkspace();

	try {
		fs.writeFileSync(path.join(workspace.dir, "notes.md"), "# Notes\n");
		const absolute = path.join(workspace.dir, "notes.md");
		assert.equal(
			await renderReply(workspace, "See notes.md:42 for details."),
			`See ${fileLink("notes.md:42", absolute, "#L42")} for details.`,
		);
		assert.equal(
			await renderReply(workspace, "See notes.md:42:5 for details."),
			`See ${fileLink("notes.md:42:5", absolute, "#L42C5")} for details.`,
		);
		assert.equal(
			await renderReply(workspace, "See notes.md:42-50 for details."),
			`See ${fileLink("notes.md:42-50", absolute, "#L42")} for details.`,
		);
		assert.equal(
			await renderReply(workspace, "See `notes.md:42` for details."),
			`See ${codeFileLink("notes.md:42", absolute, "#L42")} for details.`,
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a trailing sentence dot stays outside a file link", async () => {
	const workspace = makeWorkspace();

	try {
		fs.writeFileSync(path.join(workspace.dir, "notes.md"), "# Notes\n");
		assert.equal(
			await renderReply(workspace, "See notes.md."),
			`See ${fileLink("notes.md", path.join(workspace.dir, "notes.md"))}.`,
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a path that names no existing file, or a folder, stays plain text", async () => {
	const workspace = makeWorkspace();

	try {
		fs.mkdirSync(path.join(workspace.dir, "guides.dir"), { recursive: true });
		const reply = "See docs/missing.md and guides.dir today.";
		assert.equal(await renderReply(workspace, reply), reply);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a file path in a fenced block, a web link, an autolink and a URL stays as written", async () => {
	const workspace = makeWorkspace();

	try {
		fs.mkdirSync(path.join(workspace.dir, "docs"), { recursive: true });
		fs.writeFileSync(path.join(workspace.dir, "docs", "plan.md"), "# Plan\n");

		const reply = [
			"```text",
			"docs/plan.md",
			"```",
			"",
			"[the plan](https://example.com/plan.md) stays a link.",
			"<https://example.com/docs/plan.md> stays an autolink.",
			"https://example.com/docs/plan.md stays a URL.",
			"Run `cat docs/plan.md` stays a code span.",
		].join("\n");

		assert.equal(await renderReply(workspace, reply), reply);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Bead id and a file path on the same line both link, and neither link lands inside the other", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc");
		fs.mkdirSync(path.join(workspace.dir, "docs"), { recursive: true });
		fs.writeFileSync(path.join(workspace.dir, "docs", "plan.md"), "# Plan\n");
		assert.equal(
			await renderReply(workspace, "Bead fac-abc and docs/plan.md are ready."),
			`Bead ${link("fac-abc", workspace.dir)} and ${fileLink("docs/plan.md", path.join(workspace.dir, "docs", "plan.md"))} are ready.`,
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an absolute path and a ~ path become links to the file as written", async () => {
	const workspace = makeWorkspace();
	const originalHome = process.env.HOME;

	try {
		fs.mkdirSync(path.join(workspace.dir, "docs"), { recursive: true });
		fs.writeFileSync(path.join(workspace.dir, "docs", "plan.md"), "# Plan\n");
		fs.writeFileSync(path.join(workspace.home, "notes.md"), "# Notes\n");
		process.env.HOME = workspace.home;
		const absolute = path.join(workspace.dir, "docs", "plan.md");
		assert.equal(
			await renderReply(workspace, `See ${absolute} today.`),
			`See ${fileLink(absolute, absolute)} today.`,
		);
		assert.equal(
			await renderReply(workspace, "See ~/notes.md today."),
			`See ${fileLink("~/notes.md", path.join(workspace.home, "notes.md"))} today.`,
		);
	} finally {
		if (originalHome === undefined) {delete process.env.HOME;}
		else {process.env.HOME = originalHome;}

		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a path written from the repository root links to that file when pi was started in a subfolder", async () => {
	const workspace = makeWorkspace();

	try {
		fs.mkdirSync(path.join(workspace.dir, "docs"), { recursive: true });
		fs.writeFileSync(path.join(workspace.dir, "docs", "plan.md"), "# Plan\n");
		const subfolder = path.join(workspace.dir, "notes");
		fs.mkdirSync(subfolder, { recursive: true });
		assert.equal(
			await renderReplyFrom(subfolder, "See docs/plan.md for details."),
			`See ${fileLink("docs/plan.md", path.join(workspace.dir, "docs", "plan.md"))} for details.`,
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a path that exists only relative to the working folder still links when pi was started in a subfolder", async () => {
	const workspace = makeWorkspace();

	try {
		const subfolder = path.join(workspace.dir, "notes");
		fs.mkdirSync(path.join(subfolder, "drafts"), { recursive: true });
		fs.writeFileSync(path.join(subfolder, "drafts", "local.md"), "# Local\n");
		assert.equal(
			await renderReplyFrom(subfolder, "See drafts/local.md for details."),
			`See ${fileLink("drafts/local.md", path.join(subfolder, "drafts", "local.md"))} for details.`,
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when a path resolves from both the repository root and the working folder, the repository-root file wins", async () => {
	const workspace = makeWorkspace();

	try {
		fs.mkdirSync(path.join(workspace.dir, "docs"), { recursive: true });
		fs.writeFileSync(path.join(workspace.dir, "docs", "plan.md"), "# Root plan\n");
		const subfolder = path.join(workspace.dir, "notes");
		fs.mkdirSync(path.join(subfolder, "docs"), { recursive: true });
		fs.writeFileSync(path.join(subfolder, "docs", "plan.md"), "# Subfolder plan\n");
		assert.equal(
			await renderReplyFrom(subfolder, "See docs/plan.md for details."),
			`See ${fileLink("docs/plan.md", path.join(workspace.dir, "docs", "plan.md"))} for details.`,
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a bare name that resolves in neither the repository root nor the working folder stays plain text", async () => {
	const workspace = makeWorkspace();

	try {
		fs.mkdirSync(path.join(workspace.dir, "docs"), { recursive: true });
		fs.writeFileSync(path.join(workspace.dir, "docs", "plan.md"), "# Plan\n");
		const subfolder = path.join(workspace.dir, "notes");
		fs.mkdirSync(subfolder, { recursive: true });
		const reply = "See plan.md for details.";
		assert.equal(await renderReplyFrom(subfolder, reply), reply);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("outside a git repository, a path resolves against the working folder alone, with no error", async () => {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bead-links-plain-")));

	try {
		fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
		fs.writeFileSync(path.join(dir, "docs", "plan.md"), "# Plan\n");
		assert.equal(
			await renderReplyFrom(dir, "See docs/plan.md for details."),
			`See ${fileLink("docs/plan.md", path.join(dir, "docs", "plan.md"))} for details.`,
		);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("a Markdown link the model wrote to an existing file gets the file's absolute file:// address as its target, with the same shown words", async () => {
	const workspace = makeWorkspace();

	try {
		const planFile = writePlanFile(workspace);
		assert.equal(
			await renderReply(workspace, "See [plan](docs/plan.md) for details."),
			`See ${fileLink("plan", planFile)} for details.`,
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Markdown link the model wrote resolves its target from the repository root when pi was started in a subfolder", async () => {
	const workspace = makeWorkspace();

	try {
		const planFile = writePlanFile(workspace);
		const subfolder = path.join(workspace.dir, "notes");
		fs.mkdirSync(subfolder, { recursive: true });
		assert.equal(
			await renderReplyFrom(subfolder, "See [plan](docs/plan.md) for details."),
			`See ${fileLink("plan", planFile)} for details.`,
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a line suffix on a Markdown link target the model wrote carries over as #L42", async () => {
	const workspace = makeWorkspace();

	try {
		const planFile = writePlanFile(workspace);
		assert.equal(
			await renderReply(workspace, "See [plan](docs/plan.md:42) for details."),
			`See ${fileLink("plan", planFile, "#L42")} for details.`,
		);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Markdown link whose target names no existing file is kept exactly as written", async () => {
	const workspace = makeWorkspace();

	try {
		const reply = "See [missing](docs/missing.md) today.";
		assert.equal(await renderReply(workspace, reply), reply);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Markdown link whose target is already a URL is kept exactly as written", async () => {
	const workspace = makeWorkspace();

	try {
		writePlanFile(workspace);
		const reply = "See [web](https://example.com/docs/plan.md) today.";
		assert.equal(await renderReply(workspace, reply), reply);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Markdown link whose target is already a file:// address is kept exactly as written", async () => {
	const workspace = makeWorkspace();

	try {
		writePlanFile(workspace);
		const reply = "See [file](file:///docs/plan.md) today.";
		assert.equal(await renderReply(workspace, reply), reply);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Markdown link to a Bead id is unchanged", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc");
		const reply = "See [fac-abc](fac-abc) today.";
		assert.equal(await renderReply(workspace, reply), reply);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Markdown link to the board is unchanged", async () => {
	const workspace = makeWorkspace();

	try {
		bead(workspace, "fac-abc");
		const reply = `See ${link("fac-abc", workspace.dir)} today.`;
		assert.equal(await renderReply(workspace, reply), reply);
	} finally {
		fs.rmSync(workspace.dir, { recursive: true, force: true });
	}
});
