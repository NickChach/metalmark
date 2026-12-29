import assert from "node:assert/strict";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { chromium } from "playwright-core";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { commitBaseline, project } from "./project.ts";
import { fixtureComparison } from "./workspace-fixture.ts";
import { packDashboard, serveDashboard } from "./browser-support.mjs";

describe("local dashboard", () => {
  let temp, server, browser, repository, cli;
  before(async () => {
    temp = createTempDirectory("phase-iii-browser");
    repository = join(temp.path, "freight");
    mkdirSync(repository);
    const fee = "export function freightFee() { return 12; }\n";
    const route = [
      'import { freightFee } from "./fee";', 'import { manifest } from "./view";',
      "export function dispatch(loop = false): number { return loop ? manifest() : freightFee(); }",
    ].join("\n");
    project(repository, {
      "fee.ts": fee,
      "route.ts": route,
      "view.ts": 'import { dispatch } from "./route";\nexport function manifest() { return dispatch(); }',
      "zone.ts": "export function zone() { return 3; }",
    });
    commitBaseline(repository);
    writeFileSync(join(repository, "fee.ts"), fee.replace("12", "17"));
    writeFileSync(join(repository, "zone.ts"), "export function zone() { return 8; }");
    cli = packDashboard(temp.path);
    server = await serveDashboard(cli, repository);
    browser = await chromium.launch();
  });
  after(async () => {
    try {
      await browser?.close();
    } finally {
      try { await server?.close(); } finally { temp?.[Symbol.dispose](); }
    }
  });

  async function open(t, setup, url = server.url) {
    const page = await browser.newPage();
    t.after(() => page.close());
    page.setDefaultTimeout(5000);
    await setup?.(page);
    const response = await page.goto(url, { timeout: 90_000 });
    assert.equal(response.status(), 200, (await page.locator("body").innerText()).slice(0, 1000));
    return page;
  }

  async function openFixture(t, wide = false) {
    const page = await open(t, async page => {
      await page.route("**/api/project", route => route.fulfill({
        json: { name: "fixture", nodes: [], edges: [], diagnostics: [] },
      }));
      await page.route("**/api/comparison", route => route.fulfill({ json: fixtureComparison(wide) }));
    });
    await page.getByRole("button", { name: "Changes (1)" }).click();
    return page;
  }

  async function openRepository(t) {
    const page = await open(t);
    await page.getByText("freight", { exact: true }).waitFor({ timeout: 30_000 });
    return page;
  }

  async function openChanges(t) {
    const page = await openRepository(t);
    await page.getByRole("button", { name: /^Changes \(\d+\)$/u }).click({ timeout: 30_000 });
    return page;
  }

  function graph(page) { return page.getByRole("region", { name: /^Impact of / }); }
  function inspector(page) { return page.getByRole("complementary", { name: "Dependency path" }); }
  function symbol(page, name) { return graph(page).getByRole("button", { name }); }

  test("dashboard / the packed sample works without a project or external assets", async t => {
    const sample = await serveDashboard(cli, temp.path, "-sample");
    t.after(() => sample.close());
    const errors = [];
    const page = await open(t, async page => {
      page.on("pageerror", error => errors.push(error.message));
      page.on("response", response => { if (!response.ok()) errors.push(response.url()); });
      await page.route("**/*", route => {
        if (new URL(route.request().url()).origin === sample.url) return route.continue();
        errors.push(route.request().url());
        return route.abort();
      });
    }, sample.url);
    await page.getByText("Sample report", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Changes (1)" }).click();
    await symbol(page, "quoteTotal Changed").waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    assert.deepEqual(errors, []);
  });

  test("dashboard / restricts requests to the local origin and selected project", async () => {
    function status(path, headers = {}, method = "GET") {
      return new Promise((resolve, reject) => {
        const request = httpRequest(server.url + path, { method, headers }, response => {
          response.resume();
          resolve(response.statusCode);
        });
        request.on("error", reject);
        request.end();
      });
    }
    assert.equal(await status("/", { Host: "other.example" }), 403);
    assert.equal(await status("/api/project", { Origin: "http://other.example" }), 403);
    assert.equal(await status("/api/comparison", { "Sec-Fetch-Site": "cross-site" }), 403);
    assert.equal(await status("/api/project", {}, "POST"), 405);
    for (const path of ["/api/project?project=other", "/api/comparison?base=main", "/cli.js", "/package.json", "/_next/static/%2e%2e%2fcli.js"]) {
      assert.equal(await status(path), 404, path);
    }
    assert.equal(await status("/", { Origin: server.url }), 200);
  });

  test("dashboard / reload recovers from a project error at the explicit config path", async t => {
    const config = join(temp.path, "other config.json");
    writeFileSync(config, "{");
    const other = await serveDashboard(cli, repository, "-project", "../other config.json");
    t.after(() => other.close());
    const page = await open(t, undefined, other.url);
    const failure = page.getByRole("main").getByRole("alert");
    await failure.filter({ hasText: /could not analyse/u }).waitFor({ timeout: 30_000 });
    writeFileSync(config, JSON.stringify({ compilerOptions: { types: [] }, files: ["price.ts"] }));
    writeFileSync(join(temp.path, "price.ts"), "export const repaired = 1;");
    await page.reload();
    const region = page.getByRole("region", { name: "Project graph" });
    await region.getByRole("heading", { name: "repaired" }).waitFor({ timeout: 30_000 });
    assert.deepEqual(await failure.allTextContents(), []);
  });

  test("dashboard / homepage shows a graph and opens the diff view", async t => {
    const page = await open(t);
    await page.getByRole("heading", { name: "Metalmark", exact: true }).waitFor();
    const explorer = page.getByRole("region", { name: "Project graph" });
    await explorer.getByRole("button", { name: /freightFee Focus.*M/u }).waitFor({ timeout: 30_000 });
    await page.getByRole("button", { name: "View Git diff" }).click();
    assert.equal(await page.getByRole("region", { name: "Analysis diagnostics" }).count(), 0);
    await page.getByLabel("Git diff for freightFee").waitFor();
    await page.getByRole("button", { name: "Explorer", exact: true }).click();
    await explorer.getByRole("heading", { name: "freightFee" }).waitFor();
  });

  test("dashboard / reselecting the changed root preserves Back and Forward history", async t => {
    const page = await openChanges(t);
    const root = symbol(page, "freightFee Changed");
    await root.click();
    await page.getByRole("button", { name: /Back/u }).click();
    await page.getByRole("region", { name: "Project graph" }).waitFor();
    await page.getByRole("button", { name: /Forward/u }).click();
    await root.waitFor();
    assert.equal(await root.getAttribute("aria-pressed"), "true");
    await symbol(page, "manifest Transitive").click();
    await page.getByRole("button", { name: /Back/u }).click();
    await root.click();
    await page.getByRole("button", { name: /Forward/u }).click();
    await inspector(page).getByRole("heading", { name: "manifest" }).waitFor();
  });

  test("graph / renders the symbols, typed edges and distance groups", async t => {
    const page = await openFixture(t);
    const region = graph(page);
    await symbol(page, "cost Changed").waitFor();
    assert.deepEqual((await region.getByRole("button").allTextContents()).sort(), [
      "chargeDirect", "computeDirect", "costChanged", "renderTransitive",
    ]);
    assert.ok(await region.getByText("2 direct dependents / 1 transitive dependent").isVisible());
    // Each rendered arrow has the product's edge identity, including parallel relationships.
    const expected = [
      ["charge", "CALLS", "cost"], ["compute", "CALLS", "cost"],
      ["compute", "REFERENCES", "cost"], ["render", "CALLS", "compute"],
    ].map(edge => JSON.stringify(edge)).sort();
    await region.locator("svg path[id]").first().waitFor({ state: "attached" });
    const arrows = await region.locator("svg path[id]").evaluateAll(paths =>
      paths.filter(path => path.getTotalLength() > 0).map(path => path.id).sort());
    assert.deepEqual(arrows, expected);
  });

  test("graph / wide rows scroll inside the graph and both ends remain selectable", async t => {
    const page = await openFixture(t, true);
    await page.setViewportSize({ width: 390, height: 844 });
    const root = symbol(page, "cost Changed");
    await root.waitFor();
    const region = graph(page);
    const bounds = await region.boundingBox();
    assert.ok(bounds.width <= 390);
    for (const name of ["caller0", "caller11"]) {
      const button = symbol(page, name + " Direct");
      await button.click();
      await inspector(page).getByRole("heading", { name, exact: true }).waitFor();
      const box = await button.boundingBox();
      assert.ok(box.width >= 120 && box.x >= bounds.x && box.x + box.width <= bounds.x + bounds.width);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  });

  test("paths / selecting a graph node shows its ordered hops and every evidence location", async t => {
    const page = await openFixture(t);
    await symbol(page, "render Transitive").click();
    const details = inspector(page);
    await details.getByRole("heading", { name: "render" }).waitFor();
    assert.ok(await details.getByText("Transitive dependent / 2 hops").isVisible());
    for (const name of ["render Transitive", "compute Direct", "cost Changed"]) {
      assert.equal(await symbol(page, name).getAttribute("data-in-path"), "true");
    }
    assert.equal(await symbol(page, "charge Direct").getAttribute("data-in-path"), "false");
    const steps = await details.getByRole("listitem").allInnerTexts();
    assert.deepEqual(steps.map(step => step.split(/\s*\n\s*/u)), [
      ["render", "Calls compute at", "view.ts:12"],
      ["compute", "Calls cost at", "compute.ts:5", "compute.ts:7", "References cost at", "compute.ts:9"],
      ["cost", "Changed declaration", "cost.ts:3"],
    ]);
    await symbol(page, "charge Direct").click();
    await details.getByRole("heading", { name: "charge" }).waitFor();
    assert.ok(await details.getByText("Direct dependent / 1 hop").isVisible());
    assert.equal(await details.getByRole("listitem").count(), 2);
    assert.ok(await details.getByText("charge.ts:2").isVisible());
    assert.equal(await details.getByText("compute.ts:5").count(), 0);
  });

  test("graph / switching to the diff and refocusing the changed symbol resets the path", async t => {
    const page = await openFixture(t);
    await symbol(page, "render Transitive").click();
    await page.getByRole("button", { name: "Git diff", exact: true }).click();
    const diff = page.getByLabel("Git diff for cost");
    await diff.waitFor();
    assert.match(await diff.innerText(), /3\s*-\s*return 10;[\s\S]*3\s*\+\s*return 15;/u);
    assert.equal(await graph(page).count(), 0);
    await page.getByRole("button", { name: "Focus changed symbol cost in cost.ts" }).click();
    await inspector(page).getByText("Changed symbol", { exact: true }).waitFor();
    assert.equal(await symbol(page, "cost Changed").getAttribute("aria-pressed"), "true");
    assert.equal(await inspector(page).getByRole("listitem").count(), 1);
    assert.equal(await diff.isVisible(), false);
  });

  test("cycles / exposes a call cycle in the selected impact view", async t => {
    const page = await openChanges(t);
    await page.getByRole("button", { name: /freightFee.*fee\.ts/u }).click();
    const cycles = page.getByRole("region", { name: /cycles|circular dependencies/iu });
    await cycles.waitFor();
    const text = await cycles.innerText();
    assert.match(text, /\bdispatch\b/u);
    assert.match(text, /\bmanifest\b/u);
    assert.match(text, /\bcalls?\b/iu);
    assert.doesNotMatch(text, /\bfreightFee\b/u);
  });

  test("dashboard / opens the configured local repository and reports both changed files", async t => {
    const page = await openChanges(t);
    const files = page.getByRole("complementary", { name: /Changed files/u });
    assert.equal(await files.getByRole("button").count(), 2);
    await files.getByRole("button", { name: /freightFee.*fee\.ts/u }).click();
    await symbol(page, "manifest Transitive").click();
    const details = inspector(page);
    assert.ok(await details.getByText("route.ts:3", { exact: true }).isVisible());
    assert.ok(await details.getByText("view.ts:2", { exact: true }).isVisible());
    await page.getByRole("button", { name: "Git diff", exact: true }).click();
    const diff = page.getByLabel("Git diff for freightFee");
    assert.match(await diff.innerText(), /-\s*export function freightFee\(\) \{ return 12; \}/u);
    assert.match(await diff.innerText(), /\+\s*export function freightFee\(\) \{ return 17; \}/u);
    await files.getByRole("button", { name: /zone.*zone\.ts/u }).click();
    await graph(page).getByRole("heading", { name: "Impact of zone" }).waitFor();
    assert.equal(await symbol(page, "manifest Transitive").count(), 0);
    assert.ok(await graph(page).getByText("0 direct dependents / 0 transitive dependents").isVisible());
    await page.getByRole("button", { name: "Explorer", exact: true }).click();
    await page.getByRole("region", { name: "Project graph" }).getByRole("heading", { name: "zone" }).waitFor();
  });

  test("explorer / a clean project supports search, directed paths, history and cycles", async t => {
    const clean = join(temp.path, "original");
    renameSync(repository, clean);
    mkdirSync(repository);
    t.after(() => {
      renameSync(repository, join(temp.path, "explored"));
      renameSync(clean, repository);
    });
    project(repository, {
      "src/math.ts": [
        "export function amount() { return 1; }",
        "export function price() { return amount(); }",
        "export function total() { return price(); }",
        "export function invoice() { return total(); }",
      ].join("\n"),
      "src/unrelated.ts": "export function retry(): number { return retry(); }",
      "blank.ts": "// no declarations",
    });
    commitBaseline(repository);
    const page = await openRepository(t);
    const region = page.getByRole("region", { name: "Project graph" });
    const files = page.getByRole("complementary", { name: "Project files" });
    await page.getByRole("button", { name: "Changes (0)" }).waitFor({ timeout: 30_000 });
    await files.getByText("blank.ts", { exact: true }).click();
    await files.getByRole("button", { name: "File dependencies for blank.ts" }).click();
    await region.getByRole("heading", { name: "blank.ts" }).waitFor();
    await files.getByRole("searchbox").fill("total");
    await files.getByRole("button", { name: /total.*math.ts/u }).click();
    await region.getByRole("button", { name: "invoice Dependent" }).waitFor();
    await region.getByRole("button", { name: "price Dependency" }).waitFor();
    await region.getByRole("button", { name: "Dependencies", exact: true }).click();
    assert.equal(await region.getByRole("button", { name: /invoice|amount/u }).count(), 0);
    await region.getByLabel("Depth").selectOption("2");
    await region.getByRole("button", { name: "amount Dependency" }).click();
    const steps = await inspector(page).getByRole("listitem").allInnerTexts();
    assert.match(steps[0], /total.*Calls price.*math.ts:3/su);
    assert.match(steps[1], /price.*Calls amount.*math.ts:2/su);
    await inspector(page).getByRole("button", { name: "Explore amount" }).click();
    await region.getByRole("heading", { name: "amount" }).waitFor();
    await page.getByRole("button", { name: /Back/u }).click();
    await region.getByRole("heading", { name: "total" }).waitFor();
    await inspector(page).getByText("Transitive dependency / 2 hops").waitFor();
    await page.getByRole("button", { name: /Forward/u }).click();
    await region.getByRole("button", { name: "Dependents", exact: true }).click();
    await region.getByRole("button", { name: "total Dependent" }).click();
    await inspector(page).getByText("Transitive dependent / 2 hops").waitFor();
    await page.getByRole("button", { name: "Cycles (1)" }).click();
    await page.getByRole("button", { name: /retry.*unrelated.ts/u }).click();
    await region.getByRole("heading", { name: "retry" }).waitFor();
  });

  test("calls / distinguishes known destinations from callback signatures and restores filters", async t => {
    const dir = join(temp.path, "calls");
    mkdirSync(dir);
    project(dir, {
      "a.ts": "export function demo(cb: () => void) { Math.abs(-2); cb(); }",
      "b.ts": 'import { demo } from "./a";\nexport function run() { demo(() => {}); }',
    });
    const dashboard = await serveDashboard(cli, dir);
    t.after(() => dashboard.close());
    const page = await open(t, undefined, dashboard.url);
    await page.getByRole("button", { name: "Calls", exact: true }).click({ timeout: 30000 });
    const coverage = page.getByRole("region", { name: "Call coverage" });
    const inspector = page.getByRole("complementary", { name: "Call evidence" });
    await inspector.getByText("a.ts:1:40–1:52").waitFor();
    await inspector.getByText("Standard library").waitFor();
    assert.equal(await coverage.locator("dd").first().innerText(), "1");
    await coverage.getByRole("combobox", { name: "Destination", exact: true }).selectOption({ label: "Dynamic" });
    await inspector.getByText("a.ts:1:54–1:58").waitFor();
    await inspector.getByText("parameter", { exact: true }).waitFor();
    await inspector.getByText("Selected signature").waitFor();
    await inspector.getByText("a.ts:1:26").waitFor();
    await inspector.getByText("Candidate implementations (1)").waitFor();
    await inspector.getByText("partial", { exact: true }).waitFor();
    await inspector.getByText(/exported-function/u).waitFor();
    await inspector.getByRole("button", { name: "Explore enclosing symbol" }).click();
    await page.getByRole("region", { name: "Project graph" }).waitFor();
    await page.getByRole("button", { name: /Back/u }).click();
    await inspector.getByText("Dynamic").waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await coverage.getByRole("combobox", { name: "Missing edge reason", exact: true }).selectOption({ label: "Unsupported scope" });
    await coverage.getByText("No calls match these filters.").waitFor();
    await coverage.getByRole("button", { name: "Clear filters" }).click();
    await coverage.getByRole("button", { name: /a.ts:1:54/u }).click();
    await inspector.getByText("Selected signature").waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  });

  test("calls / displays candidate groups with local edges and constructor provenance", async t => {
    const dir = join(temp.path, "call-implementations");
    mkdirSync(dir);
    project(dir, {
      "main.ts": [
        "export function a() {}",
        "export function b() {}",
        "declare const flag: boolean;",
        "const selected = flag ? a : b;",
        "selected();",
        "const Decoder = TextDecoder;",
        "new Decoder();",
        "new TextDecoder();",
        "'abc'[Symbol.iterator]();",
        "export function run(cb: () => void) { cb(); }",
        "function choose(first: () => void, second = first) { return second; }",
        "choose(a)();",
        "choose(b)();",
      ].join("\n"),
    });
    const dashboard = await serveDashboard(cli, dir);
    t.after(() => dashboard.close());
    const page = await open(t, undefined, dashboard.url);
    await page.getByRole("button", { name: "Calls", exact: true }).click({ timeout: 30000 });
    const coverage = page.getByRole("region", { name: "Call coverage" });
    const evidence = page.getByRole("complementary", { name: "Call evidence" });
    await coverage.getByRole("button", { name: /main.ts:8:1–/u }).click();
    await evidence.getByText("TextDecoder", { exact: true }).waitFor();
    await coverage.getByRole("button", { name: /main.ts:9:1–/u }).click();
    await evidence.getByText("Symbol.iterator", { exact: true }).waitFor();
    await coverage.getByRole("button", { name: /^Implementations/u }).click();
    const resolution = coverage.getByRole("combobox", { name: "Resolution" });
    await resolution.selectOption("=alternatives");
    await evidence.getByText("main.ts:5:1–5:11").waitFor();
    await evidence.getByText("Candidate implementations (2)").waitFor();
    await evidence.getByText("main.ts:1:17").waitFor();
    await evidence.getByText("main.ts:2:17").waitFor();
    await evidence.getByText("Yes", { exact: true }).waitFor();
    await resolution.selectOption("=unknown");
    await evidence.getByText("Candidate implementations (0)").waitFor();
    await evidence.getByText(/unknown-caller/u).waitFor();
    await resolution.selectOption("=resolved");
    await coverage.getByRole("button", { name: /main.ts:13:1–/u }).click();
    await evidence.getByText("function:main.ts#b").waitFor();
    assert.equal(await evidence.getByText("function:main.ts#a").count(), 0);
    await page.setViewportSize({ width: 360, height: 800 });
    await coverage.getByRole("button", { name: /^Global constructor aliases/u }).click();
    await evidence.getByText("variable:main.ts#Decoder").waitFor();
    await evidence.getByText("global-binding").waitFor();
    await evidence.getByText("TextDecoder").waitFor();
    await evidence.getByText("Standard library").waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);
    await page.getByRole("button", { name: /Back/u }).click();
    await evidence.getByText("function:main.ts#b").waitFor();
    assert.equal(await resolution.inputValue(), "=resolved");
  });

  test("calls / paginates evidence and preserves competing declarations on narrow screens", async t => {
    const file = "src/" + "nested/".repeat(12) + "factory.ts";
    const from = "function:" + file + "#factory::run";
    const candidate = {
      origin: "external-dependency", file: "types.d.ts", kind: "MethodSignature", name: "run",
      column: 8, module: "pkg/api", package: "pkg",
    };
    const unresolvedCalls = Array.from({ length: 16 }, (_, index) => ({
      kind: "CALLS", destination: "dynamic", reason: "no-local-target",
      file, from, line: index + 1, column: 1, endLine: index + 1, endColumn: 7,
      evidence: {
        basis: "ambiguous-receiver",
        signatureCandidates: [{ ...candidate, line: 12 }, { ...candidate, line: 29 }],
      },
    }));
    const page = await open(t, async page => {
      await page.setViewportSize({ width: 360, height: 800 });
      await page.route("**/api/project", route => route.fulfill({
        json: { name: "fixture", nodes: [], edges: [], unresolvedCalls, diagnostics: [] },
      }));
      await page.route("**/api/comparison", route => route.fulfill({ json: { unavailable: "No Git" } }));
    });
    await page.getByRole("button", { name: "Calls", exact: true }).click();
    const coverage = page.getByRole("region", { name: "Call coverage" });
    const inspector = page.getByRole("complementary", { name: "Call evidence" });
    await coverage.getByRole("button", { name: "Next" }).click();
    await inspector.getByText(file + ":16:1–16:7").waitFor();
    await inspector.getByText("Candidate signatures (2)").waitFor();
    await inspector.getByText("types.d.ts:12:8").waitFor();
    await inspector.getByText("types.d.ts:29:8").waitFor();
    assert.equal(await inspector.getByText("pkg/api", { exact: true }).count(), 2);
    assert.equal(await inspector.getByText("Selected signature").count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);
    await coverage.getByRole("combobox", { name: "Source file" }).selectOption({ label: file });
    await inspector.getByText(file + ":1:1–1:7").waitFor();
    await coverage.getByRole("combobox", { name: "Enclosing symbol" }).selectOption({ label: from });
    await coverage.getByText("1–15 of 16").waitFor();
  });

  test("explorer / projects outside Git retain the tree and graph", async t => {
    const metadata = join(repository, ".git");
    const backup = join(temp.path, "metadata");
    renameSync(metadata, backup);
    t.after(() => renameSync(backup, metadata));
    const page = await openRepository(t);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByText(/Git changes require/u).waitFor();
    assert.ok(await page.getByRole("button", { name: "Changes" }).isDisabled());
    const files = page.getByRole("complementary", { name: "Project files" });
    await files.getByRole("searchbox").fill("dispatch");
    await files.getByRole("button", { name: /dispatch.*route.ts/u }).click();
    await page.getByRole("region", { name: "Project graph" }).getByRole("button", { name: "freightFee Dependency" }).click();
    await inspector(page).getByText("route.ts:3", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  });

  test("dashboard / warns about incomplete analysis and separates diagnostics by snapshot", async t => {
    // Keep the configured path and server, but isolate errors from the clean repository cases.
    const clean = join(temp.path, "clean");
    renameSync(repository, clean);
    mkdirSync(repository);
    t.after(() => {
      renameSync(repository, join(temp.path, "broken"));
      renameSync(clean, repository);
    });
    project(repository, { "check.ts": "missingBefore();" });
    commitBaseline(repository);
    writeFileSync(join(repository, "check.ts"), "missingAfter();");
    const page = await openChanges(t);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByText("No changed declarations in this project.").waitFor();
    const diagnostics = page.getByRole("region", { name: "Analysis diagnostics" });
    assert.match(await diagnostics.getByRole("alert").innerText(), /may be incomplete/u);
    const groups = diagnostics.locator("details");
    assert.deepEqual(await diagnostics.locator("summary").allInnerTexts(), ["HEAD (1)", "Working tree (1)"]);
    for (const [index, name] of ["missingBefore", "missingAfter"].entries()) {
      const group = groups.nth(index);
      await group.locator("summary").click();
      const issue = await group.getByRole("listitem").innerText();
      assert.match(issue, /error TS2304\s+check\.ts:1:1/u);
      assert.ok(issue.includes(name));
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  });
});
