/**
 * pi installs pi-links with npm install --omit=dev --legacy-peer-deps --no-audit --no-fund.
 * That install must leave a fresh copy's package-lock.json as committed, or the copy stays
 * dirty and the next pi update cannot move it (pi-links-age.2). A fresh copy here is this
 * working tree copied without its .git folder or installed packages, committed in a
 * temporary repository, so the test checks the files as they stand before they are
 * committed as well as after. The install command is pi's, taken literally.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

const repoRoot = path.resolve(import.meta.dirname, "..");
const piCodingAgent = "@earendil-works/pi-coding-agent";
const temporaryCopies: Array<string> = [];

/** How long pi's install in a fresh copy may run before the test gives up on it. */
const timeoutForPiInstallMilliseconds = 300_000;

afterEach(() => {
	for (const dir of temporaryCopies.splice(0)) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

/** git in `dir`, its output as text; the identity is set for this repository alone. */
function git(dir: string, args: Array<string>): string {
	return execFileSync(
		"git",
		["-c", "user.name=pi-links test", "-c", "user.email=pi-links-test@example.invalid", ...args],
		{ cwd: dir, encoding: "utf8", stdio: "pipe" },
	);
}

/** A fresh copy of this repository in a temporary folder, committed and clean. */
function freshCopy(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-links-fresh-copy-"));
	temporaryCopies.push(dir);
	fs.cpSync(repoRoot, dir, {
		recursive: true,
		filter: (source) => {
			const topLevelName = path.relative(repoRoot, source).split(path.sep)[0];

			return topLevelName !== ".git" && topLevelName !== "node_modules";
		},
	});
	git(dir, ["init", "-q"]);
	git(dir, ["add", "-A"]);
	git(dir, ["commit", "-qm", "fresh copy"]);

	return dir;
}

test("pi's install command leaves a fresh copy clean", { timeout: timeoutForPiInstallMilliseconds }, () => {
	const dir = freshCopy();

	const result = spawnSync(
		"npm",
		["install", "--omit=dev", "--legacy-peer-deps", "--no-audit", "--no-fund"],
		{ cwd: dir, encoding: "utf8", timeout: timeoutForPiInstallMilliseconds },
	);

	assert.equal(result.status, 0, `pi's install command succeeds: ${result.error?.message ?? result.stderr}`);

	assert.equal(git(dir, ["status", "--porcelain"]), "", "pi's install leaves git status clean");
});

/** What package.json declares, where it holds dependency lists. */
type Manifest = {
	devDependencies: Record<string, string>;
	peerDependencies: Record<string, string>;
};

/** Whether a parsed package.json holds string-valued dependency lists a manifest test reads. */
function isManifest(value: unknown): value is Manifest {
	return (
		typeof value === "object" &&
		value !== null &&
		"devDependencies" in value &&
		"peerDependencies" in value &&
		typeof value.devDependencies === "object" &&
		value.devDependencies !== null &&
		Object.values(value.devDependencies).every((version) => typeof version === "string") &&
		typeof value.peerDependencies === "object" &&
		value.peerDependencies !== null &&
		Object.values(value.peerDependencies).every((version) => typeof version === "string")
	);
}

/** What this repo's package.json declares; a test fails if it holds no usable dependency lists. */
function declaredManifest(): Manifest {
	const parsed: unknown = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));

	if (!isManifest(parsed)) {
		assert.fail("package.json holds devDependencies and peerDependencies");
	}

	return parsed;
}

test("pi-coding-agent stays a peer dependency at *", () => {
	assert.equal(declaredManifest().peerDependencies[piCodingAgent], "*");
});

test("pi-coding-agent is a development dependency at the version the tests are written against", () => {
	assert.equal(declaredManifest().devDependencies[piCodingAgent], "1.7.0");
});

test("a committed .npmrc asks npm for legacy peer resolution, as pi's install does", () => {
	const npmrc = fs.readFileSync(path.join(repoRoot, ".npmrc"), "utf8");

	assert.ok(
		npmrc
			.split("\n")
			.map((line) => line.trim())
			.includes("legacy-peer-deps=true"),
	);
});
