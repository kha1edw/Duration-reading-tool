import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { BorrowResult, SessionCookie } from "@course-analyzer/local-session";
import { hostRewritingFetch, startRangeServer } from "@course-analyzer/video-probe";
import { runCli } from "./cli.js";
import type { CourseResult } from "./types.js";
import { buildCourseFiles, bunnyRewriteMap, COURSE_PATH } from "./test-utils/course-fixture.js";

const COOKIE = "wordpress_logged_in_test=opaque-session-token";

function pathOf(rawUrl: string): string {
  return new URL(rawUrl, "http://x").pathname;
}

test("runCli: --cookie-header writes CSV/HTML/JSON and prints the Arabic lines", async () => {
  const server = await startRangeServer(buildCourseFiles(), "range");
  const tmp = mkdtempSync(join(tmpdir(), "tutor-cli-"));
  try {
    const out: string[] = [];
    const fetchImpl = hostRewritingFetch(bunnyRewriteMap(server.url));
    const code = await runCli(
      [`${server.url}${COURSE_PATH}`, "--cookie-header", COOKIE, "--out", "reports", "--quiet"],
      { out: (l) => out.push(l), err: (l) => out.push(l), cwd: tmp, fetchImpl, env: {} },
    );
    assert.equal(code, 0);

    const text = out.join("\n");
    assert.match(text, /النطاق: 127\.0\.0\.1/); // an IP-literal host is its own "domain"
    assert.match(text, /العثور على 3 قسماً و6 درساً/);
    assert.match(text, /الإجمالي: 6 درساً · 5 فيديو/);
    assert.match(text, /CSV : /);
    assert.match(text, /HTML: /);
    assert.match(text, /JSON: /);
    assert.doesNotMatch(text, /تحذير/);
    // A raw cookie value must never be printed.
    assert.equal(text.includes("opaque-session-token"), false);

    const csv = readFileSync(join(tmp, "reports", "test.csv"), "utf8");
    assert.ok(csv.startsWith("﻿القسم,#,عنوان الدرس,المدة,ثوانٍ,النوع\r\n"));
    assert.ok(csv.includes("1. القسم الأول,1,الدرس الأول,0:07,7,bunny\r\n"));
    assert.ok(csv.trimEnd().endsWith("الإجمالي,,,0:33,33,0.0 ساعة"));

    const html = readFileSync(join(tmp, "reports", "test.html"), "utf8");
    assert.ok(html.includes("<div class=total>6 درساً · 5 فيديو · المدة الكلية <b>0:33</b> (0.0 ساعة)</div>"));

    const json = JSON.parse(readFileSync(join(tmp, "reports", "test.json"), "utf8")) as CourseResult;
    assert.deepEqual(json.totals, { sections: 3, lessons: 6, videos: 5, seconds: 33 });
    assert.deepEqual(json.failed, []);
  } finally {
    await server.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("runCli: a multi-line --cookie-file is merged into one header and its values never leak", async () => {
  const server = await startRangeServer(buildCourseFiles(), "range");
  const tmp = mkdtempSync(join(tmpdir(), "tutor-cli-"));
  try {
    const cookieFile = join(tmp, "cookie.txt");
    writeFileSync(cookieFile, "wordpress_logged_in_x=SECRETVALUE1\r\nwordpress_sec_x=SECRETVALUE2\r\n", "utf8");
    const out: string[] = [];
    const written: string[] = [];
    const code = await runCli([`${server.url}${COURSE_PATH}`, "--cookie-file", cookieFile, "--quiet"], {
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      cwd: tmp,
      fetchImpl: hostRewritingFetch(bunnyRewriteMap(server.url)),
      env: {},
      writeFile: (_p, d) => void written.push(d),
    });
    assert.equal(code, 0);
    const text = out.join("\n");
    assert.match(text, /أسطراً متعددة/);
    assert.equal(text.includes("SECRETVALUE"), false);
    assert.equal(written.join("\n").includes("SECRETVALUE"), false);

    const courseReqs = server.requests.filter((r) => pathOf(r.url).startsWith(COURSE_PATH));
    assert.ok(courseReqs.length >= 7);
    for (const r of courseReqs) {
      const c = r.cookie ?? "";
      assert.ok(c.includes("wordpress_logged_in_x=") && c.includes("; wordpress_sec_x="), `cookie on ${r.url}`);
      assert.equal(c.includes("\n"), false);
    }
  } finally {
    await server.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("runCli: GNU-style --option=value works and an unknown option never echoes its value", async () => {
  const server = await startRangeServer(buildCourseFiles(), "range");
  const tmp = mkdtempSync(join(tmpdir(), "tutor-cli-"));
  try {
    const out: string[] = [];
    const code = await runCli([`${server.url}${COURSE_PATH}`, `--cookie-header=${COOKIE}`, "--quiet", "--out=rep"], {
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      cwd: tmp,
      fetchImpl: hostRewritingFetch(bunnyRewriteMap(server.url)),
      env: {},
    });
    assert.equal(code, 0);
    assert.equal(out.join("\n").includes("opaque-session-token"), false);
    assert.ok(readFileSync(join(tmp, "rep", "test.csv"), "utf8").includes("bunny"));
    const lessonReqs = server.requests.filter((r) => pathOf(r.url).startsWith(`${COURSE_PATH}lesson/`));
    assert.ok(lessonReqs.length >= 6 && lessonReqs.every((r) => r.cookie === COOKIE));
  } finally {
    await server.close();
    rmSync(tmp, { recursive: true, force: true });
  }

  const bad: string[] = [];
  const code = await runCli(["https://x/courses/c/", "--bogus=wordpress_logged_in_x=SECRETVALUE"], {
    out: (l) => bad.push(l),
    err: (l) => bad.push(l),
  });
  assert.equal(code, 2);
  assert.deepEqual(bad, ["خيار غير معروف: --bogus"]);

  const flag: string[] = [];
  assert.equal(await runCli(["https://x/courses/c/", "--json=1"], { out: (l) => flag.push(l) }), 2);
  assert.match(flag.join("\n"), /--json لا يقبل قيمة/);
});

function borrowResult(cookies: SessionCookie[], loggedInCookieNames: string[]): BorrowResult {
  return {
    ok: true,
    browser: "xvast",
    profile: "Default",
    cookies,
    loggedIn: loggedInCookieNames.length > 0,
    loggedInCookieNames,
    schemaVersion: 24,
    attempts: [],
  };
}

function cookie(name: string, value: string, path: string, domain = "127.0.0.1"): SessionCookie {
  return { name, value, domain, path, expires: -1, httpOnly: true, secure: false };
}

test("runCli: borrowed cookies are matched per request URL (sub-path login cookies are kept)", async () => {
  const server = await startRangeServer(buildCourseFiles(), "range");
  const tmp = mkdtempSync(join(tmpdir(), "tutor-cli-"));
  try {
    const out: string[] = [];
    const cookies = [
      cookie("wordpress_logged_in_abc", "user%7C1700000000%7Copaque-login-token", "/courses/"),
      cookie("wp-settings-1", "mfold%3Do%26libraryContent%3Dbrowse", "/"),
      cookie("other_site", "zzzz-9999-should-not-be-sent", "/", "other.example"),
    ];
    const code = await runCli([`${server.url}${COURSE_PATH}`, "--browser", "xvast", "--quiet"], {
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      cwd: tmp,
      fetchImpl: hostRewritingFetch(bunnyRewriteMap(server.url)),
      env: {},
      borrow: (opts) => {
        assert.deepEqual(opts.browsers, []); // restricted to xvast; none installed here
        return Promise.resolve(borrowResult(cookies, ["wordpress_logged_in_abc"]));
      },
    });
    assert.equal(code, 0);
    const text = out.join("\n");
    assert.doesNotMatch(text, /تحذير/);
    assert.equal(text.includes("opaque-login-token"), false);
    assert.equal(text.includes("mfold"), false);

    const courseReqs = server.requests.filter((r) => pathOf(r.url).startsWith(COURSE_PATH));
    assert.ok(courseReqs.length >= 7);
    for (const r of courseReqs) {
      const c = r.cookie ?? "";
      assert.ok(c.includes("wordpress_logged_in_abc=") && c.includes("wp-settings-1="), `cookie on ${r.url}`);
      assert.equal(c.includes("other_site"), false);
    }
    const probeReqs = server.requests.filter((r) => !pathOf(r.url).startsWith(COURSE_PATH));
    assert.ok(probeReqs.length >= 4 && probeReqs.every((r) => r.cookie === undefined), "probes stay cookie-free");
  } finally {
    await server.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("runCli: warns when the borrowed login cookies do not apply to the course URL", async () => {
  const server = await startRangeServer(buildCourseFiles(), "range");
  const tmp = mkdtempSync(join(tmpdir(), "tutor-cli-"));
  try {
    const out: string[] = [];
    const cookies = [
      cookie("wordpress_logged_in_abc", "user%7C1700000000%7Copaque-login-token", "/academy/"),
      cookie("wp-settings-1", "mfold%3Do%26libraryContent%3Dbrowse", "/"),
    ];
    const code = await runCli([`${server.url}${COURSE_PATH}`, "--quiet"], {
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      cwd: tmp,
      fetchImpl: hostRewritingFetch(bunnyRewriteMap(server.url)),
      env: {},
      borrow: () => Promise.resolve(borrowResult(cookies, ["wordpress_logged_in_abc"])),
    });
    assert.equal(code, 0);
    const text = out.join("\n");
    assert.match(text, /كوكيز تسجيل الدخول \(1\) لا تنطبق/);
    assert.equal(text.includes("opaque-login-token"), false);
    const courseReqs = server.requests.filter((r) => pathOf(r.url).startsWith(COURSE_PATH));
    assert.ok(courseReqs.every((r) => r.cookie !== undefined && !r.cookie.includes("wordpress_logged_in_abc")));
  } finally {
    await server.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("runCli: missing course URL exits 2 with the usage line", async () => {
  const out: string[] = [];
  const code = await runCli([], { out: (l) => out.push(l), err: (l) => out.push(l) });
  assert.equal(code, 2);
  assert.match(out.join("\n"), /استخدم:/);
});

test("runCli: an unknown --browser value exits 2", async () => {
  const out: string[] = [];
  const code = await runCli(["https://x/courses/c/", "--browser", "safari"], {
    out: (l) => out.push(l),
    err: (l) => out.push(l),
  });
  assert.equal(code, 2);
  assert.match(out.join("\n"), /safari/);
});

test("cli entry: runs when invoked directly AND through a symlink", async (t) => {
  const cliPath = fileURLToPath(new URL("./cli.js", import.meta.url));
  const run = promisify(execFile);
  const exec = async (script: string): Promise<{ code: number; text: string }> => {
    try {
      const { stdout, stderr } = await run(process.execPath, [script], { timeout: 20_000 });
      return { code: 0, text: stdout + stderr };
    } catch (e) {
      const err = e as { code?: number; stdout?: string; stderr?: string };
      return { code: typeof err.code === "number" ? err.code : -1, text: `${err.stdout ?? ""}${err.stderr ?? ""}` };
    }
  };

  const direct = await exec(cliPath);
  assert.equal(direct.code, 2);
  assert.match(direct.text, /استخدم:/);

  const tmp = mkdtempSync(join(tmpdir(), "tutor-cli-link-"));
  try {
    const link = join(tmp, "course-duration.js");
    try {
      symlinkSync(cliPath, link);
    } catch {
      t.skip("symlinks not available");
      return;
    }
    const linked = await exec(link);
    assert.equal(linked.code, 2, "a symlinked entry must still run (not exit 0 silently)");
    assert.match(linked.text, /استخدم:/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
