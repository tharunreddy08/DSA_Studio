import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow = readFileSync(
  new URL("../.github/workflows/community-bot.yml", import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");

// Returns the text of one top-level job (from "  <name>:" to the next job).
function jobBlock(name) {
  const lines = workflow.split("\n");
  const start = lines.findIndex((line) => line === `  ${name}:`);
  assert.notEqual(start, -1, `job ${name} exists`);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^  [A-Za-z0-9_-]+:\s*$/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

// Pulls the `script: |` body out of a job so the shipped code is what runs.
function scriptOf(name) {
  const lines = jobBlock(name).split("\n");
  const at = lines.findIndex((line) => /^\s+script: \|\s*$/.test(line));
  assert.notEqual(at, -1, `${name} has an inline script`);
  const indent = lines[at + 1].match(/^ */)[0].length;
  const body = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() && line.match(/^ */)[0].length < indent) break;
    body.push(line.slice(indent));
  }
  return body.join("\n");
}

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

async function run(name, payload) {
  const comments = [];
  const context = { repo: { owner: "owner", repo: "studio" }, payload };
  const github = {
    rest: { issues: { createComment: async (params) => comments.push(params) } },
  };
  await new AsyncFunction("github", "context", scriptOf(name))(github, context);
  return comments;
}

const pullRequest = (extra = {}) => ({
  number: 148,
  user: { login: "contributor" },
  author_association: "CONTRIBUTOR",
  merged: false,
  ...extra,
});

test("PR handler stays on trusted metadata with comment-only permissions", () => {
  assert.match(workflow, /^permissions: \{\}$/m);
  assert.match(workflow, /^  pull_request_target:\n    types: \[opened, closed\]$/m);

  const job = jobBlock("pr-handler");
  assert.match(job, /permissions:\n      pull-requests: write\n/);
  assert.equal(job.match(/^ {6}[a-z-]+: (read|write)$/gm).length, 1, "exactly one permission");
  assert.doesNotMatch(job, /actions\/checkout/);
  assert.doesNotMatch(job, /^\s*(?:-\s+)?run:/m);
  assert.doesNotMatch(job, /head\.(sha|ref|repo)/);
  assert.doesNotMatch(job, /\$\{\{/);
});

test("PR open posts the standard welcome", async () => {
  const [comment, ...rest] = await run("pr-handler", {
    action: "opened",
    pull_request: pullRequest(),
  });
  assert.equal(rest.length, 0);
  assert.equal(comment.issue_number, 148);
  assert.deepEqual([comment.owner, comment.repo], ["owner", "studio"]);
  assert.match(comment.body, /Hi @contributor!/);
  assert.match(comment.body, /Please wait while the maintainer/);
  assert.doesNotMatch(comment.body, /Welcome to DSA Studio/);
});

test("first-time contributors get the first-PR welcome", async () => {
  for (const author_association of ["FIRST_TIME_CONTRIBUTOR", "FIRST_TIMER"]) {
    const [comment] = await run("pr-handler", {
      action: "opened",
      pull_request: pullRequest({ author_association }),
    });
    assert.match(comment.body, /Welcome to DSA Studio, @contributor!/);
    assert.match(comment.body, /very first pull request/);
  }
});

test("merged PR gets the merge acknowledgement", async () => {
  const [comment, ...rest] = await run("pr-handler", {
    action: "closed",
    pull_request: pullRequest({ number: 146, merged: true }),
  });
  assert.equal(rest.length, 0);
  assert.equal(comment.issue_number, 146);
  assert.match(comment.body, /Congratulations @contributor!/);
  assert.match(comment.body, /successfully merged/);
});

test("PR closed without merging posts nothing", async () => {
  const comments = await run("pr-handler", { action: "closed", pull_request: pullRequest() });
  assert.deepEqual(comments, []);
});

test("issue proof prompt is unchanged and still limited to issues: write", async () => {
  const job = jobBlock("issue-handler");
  assert.match(job, /permissions:\n      issues: write\n/);
  assert.match(job, /github\.event_name == 'issues' && github\.event\.action == 'opened'/);

  const asks = await run("issue-handler", {
    action: "opened",
    issue: { number: 7, user: { login: "reporter" }, body: "It crashes, no details." },
  });
  assert.equal(asks.length, 1);
  assert.match(asks[0].body, /proof of reference/);
  assert.match(asks[0].body, /@reporter/);

  for (const body of [
    "![shot](https://example.com/a.png)",
    "see https://youtu.be/abc",
    "repro: https://www.loom.com/share/x",
    "<video src=x>",
  ]) {
    const none = await run("issue-handler", {
      action: "opened",
      issue: { number: 8, user: { login: "reporter" }, body },
    });
    assert.deepEqual(none, [], body);
  }
});

test("CI workflow stays separate from the community bot", () => {
  const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8").replace(
    /\r\n/g,
    "\n",
  );
  assert.match(ci, /^name: CI$/m);
  assert.doesNotMatch(ci, /pull_request_target/);
  assert.doesNotMatch(workflow, /build-and-test/);
});
