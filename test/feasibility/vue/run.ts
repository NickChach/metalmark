import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempDisposableSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { createFileSystemLayer } from "typescript/fs";
import { API, type Program, type Snapshot } from "typescript/sync";
import { gitSnapshots } from "../../../src/analysis/git/git-snapshot.ts";
import { runGit } from "../../../src/analysis/git/git-repository.ts";
import { collectGraphInputs } from "../../../src/analysis/graph/graph-inputs.ts";
import { projectMdx } from "../../../src/analysis/mdx/mdx-projection.ts";
import { projectFiles } from "../../../src/project/project-files.ts";
import { inspectTypeScriptProject } from "../../../src/project/project-inspection.ts";
import { writeFixtureFiles } from "../../fixtures/write-fixture-files.ts";
import { checkDisposal, descendants, mappedFile } from "./evidence.ts";
import { config, fixture, malformed } from "./fixture.ts";

const [permission, directory] = process.argv.slice(2);
assert.ok(permission === "--run-external-code" && directory, "Expected --run-external-code <trusted temporary dependency directory>");
const modules = join(realpathSync(directory), "node_modules");
const version = (pkg: string): string => JSON.parse(readFileSync(join(modules, pkg, "package.json"), "utf8")).version;
const versions = {
  node: process.version, typescript: version("typescript"), vue: version("vue"), mapper: version("@vue/content-mapper"),
  compilerDom: version("@vue/compiler-dom"), compilerSfc: version("@vue/compiler-sfc"),
};
assert.equal(versions.mapper, "4.0.0-alpha.14");
assert.equal(versions.vue, "3.5.48");
assert.equal(versions.typescript, "7.1.2");
assert.equal(realpathSync(join(modules, "typescript")), realpathSync(join(import.meta.dirname, "../../../node_modules/typescript")));

using temp = mkdtempDisposableSync(join(directory, "fixture-"));
const root = realpathSync(temp.path);
const path = (file: string) => join(root, file);
const configPath = path("tsconfig.json");
const card = "src/ProductCard.vue";
const invalid = "src/Invalid.vue";
const money = "src/money.ts";
const vueFiles = Object.keys(fixture).filter(file => file.endsWith(".vue"));
writeFixtureFiles(root, fixture);
copyFileSync(join(import.meta.dirname, "template.mjs"), path("template.mjs"));
const node = (...args: string[]) => execFileSync(process.execPath, args, { cwd: root, encoding: "utf8", timeout: 15000 });
const unitTests = node("--test", "--test-isolation=none", "money.test.mjs");
interface Expression { text: string; offset: number }
const { templates, parserErrors }: {
  templates: Record<string, {
    elements: { tag: string; tagType: number; offset: number; events: Expression[] }[];
    expressions: Expression[];
  }>;
  parserErrors: string[];
} = JSON.parse(node("template.mjs", malformed, ...vueFiles));
assert.ok(parserErrors.some(message => message.includes("missing end tag")));

function configured(snapshot: Snapshot) {
  const project = snapshot.getConfiguredProject(configPath);
  assert.ok(project);
  return project;
}

function diagnostics(program: Program) {
  return [
    ...program.getConfigFileParsingDiagnostics(), ...program.getProgramDiagnostics(), ...program.getGlobalDiagnostics(),
    ...program.getSyntacticDiagnostics(), ...program.getSemanticDiagnostics(),
  ].map(d => ({
    file: d.fileName && relative(root, d.fileName), code: (d.source || "TS") + d.code,
    line: (d.startPosition?.line ?? -1) + 1, column: (d.startPosition?.character ?? -1) + 1, text: d.text,
  }));
}

function sites(program: Program) {
  return diagnostics(program).map(d => `${d.file}:${d.line}:${d.column} ${d.code}`).sort();
}

const baseline = ["src/Invalid.vue:5:27 TS2345"];
const disabled = inspectTypeScriptProject(configPath);
assert.ok(disabled.diagnostics?.some(d => d.code === "TS18068"));
await checkDisposal(descendants());

function inspect(api: API, snapshot: Snapshot) {
  const project = configured(snapshot);
  const { program } = project;
  assert.deepEqual(sites(program), baseline);
  const sources = vueFiles.map(file => {
    const source = program.getSourceFile(path(file));
    assert.ok(source);
    const mapped = mappedFile(root, project, source);
    assert.equal(mapped.contentMapper, "@vue/content-mapper@" + versions.mapper);
    assert.equal(mapped.originalText, fixture[file as keyof typeof fixture]);
    assert.equal(mapped.file, file);
    return mapped;
  });
  // The same original offset also names generated helper identifiers. Check the authored token and target.
  const bindingAt = (file: string, offset: number) => sources.find(s => s.file === file)!.bindings
    .filter(b => b.offset === offset && b.fidelity === "Exact" && b.token === b.original);
  const rendered = Object.entries(templates).flatMap(([file, template]) => template.elements
    .filter(element => element.tagType === 1)
    .map(({ tag, offset }) => {
      const candidates = sources.find(s => s.file === file)!.bindings.filter(b => b.offset === offset && b.original === tag);
      const targets = candidates.filter(b => b.target === "default" && b.declarations?.some(name => name.endsWith(".vue")));
      assert.equal(targets.length, 1);
      return { file, tag, candidates, target: targets[0] };
    }));
  assert.deepEqual(rendered.map(r => [r.tag, r.target.declarations]), [
    ["Card", [card]], ["price-label", ["src/PriceLabel.vue"]],
  ]);
  const [call, shadow] = templates[card].expressions;
  const [callee] = bindingAt(card, call.offset);
  assert.equal(call.text, "money(props.product.price)");
  assert.deepEqual([callee.target, callee.declarations, callee.line, callee.column], ["formatPrice", [money], 14, 31]);
  assert.deepEqual(bindingAt(card, shadow.offset)[0].declarations, [card]);
  const handlers = templates[card].elements.flatMap(element => element.events);
  assert.deepEqual(handlers.map(event => [event.text, bindingAt(card, event.offset)[0].target]), [["save", "save"], ["save()", "save"]]);
  const prop = bindingAt(card, call.offset + call.text.indexOf("price"))[0];
  assert.deepEqual(prop.declarations, ["src/model.ts"]);
  const typedProp = bindingAt(card, fixture[card].indexOf("Product }>()"))[0];
  assert.deepEqual(typedProp.declarations, ["src/model.ts"]);

  // Observe unmodified Metalmark collectors. Keep their virtual coordinates for comparison with the bindings above.
  using resolver = api.createModuleResolver(program.getCompilerOptions());
  const inputs = collectGraphInputs({
    configPath, project, files: projectFiles(root, undefined), reportMetadata: { configPath },
    sourceFiles: program.getSourceFileNames().filter(file => file.startsWith(root + "/src/")),
    resolveModule: (name, dir, mode) => resolver.resolveModuleName(name, dir, mode, { snapshot }).resolvedModule,
    createSourceFile: (name, text) => api.createSourceFile(name, text),
    resolveMapperIdentity() { throw new Error("The graph probe does not inspect mapper registrations"); },
    withAdditionalSources() { throw new Error("MDX is probed separately"); },
  }, {});
  const { symbols, relationships } = inputs;
  const imports = relationships.filter(r => r.kind === "IMPORTS" && r.evidence.import?.resolution === "typescript");
  assert.ok(imports.some(r => r.from === "file:src/main.ts" && r.to === "file:src/App.vue"));
  assert.ok(imports.some(r => r.from === "file:" + card && r.to === "file:" + money));
  assert.ok(relationships.some(r => r.kind === "CALLS" && r.to === "function:src/money.ts#formatPrice" && r.evidence.file === card));
  assert.ok(!relationships.some(r => r.to === "function:src/money.ts#unused"));
  return { sources, rendered, symbols, relationships, diagnostics: diagnostics(program) };
}

function overlays(snapshot: Snapshot) {
  const { program, parsedCommandLine } = configured(snapshot);
  const update = (file: string, text: string) => snapshot.update({
    fileSystem: createFileSystemLayer([[path(file), text]]), fileNotifications: { changed: [path(file)] }, ensurePrograms: true,
  });
  using unrelated = update("src/main.ts", fixture["src/main.ts"] + "// unrelated\n");
  const stable = configured(unrelated).program.getSourceFile(path(card))!;
  assert.equal(stable.text, program.getSourceFile(path(card))!.text);
  assert.deepEqual(stable.spanMap?.segments, program.getSourceFile(path(card))!.spanMap?.segments);
  using changed = update(money, fixture[money].replace("value: Price", "value: string"));
  const edited = configured(changed).program;
  assert.deepEqual(sites(edited), ["9:21", "10:32", "14:37"].map(site => card + ":" + site + " TS2345").sort());
  assert.equal(edited.getSourceFile(path(card))!.originalText, fixture[card]);
  using fixed = update(invalid, fixture[invalid].replace('"bad"', "42"));
  assert.deepEqual(sites(configured(fixed).program), []);
  using unclosed = update(invalid, malformed);
  const broken = configured(unclosed).program;
  assert.equal(broken.getSourceFile(path(invalid))?.originalText, malformed);
  const malformedDiagnostics = diagnostics(broken);
  const added = path("src/Added.vue");
  using creation = snapshot.update({
    fileSystem: createFileSystemLayer([[added, fixture[invalid]]]), fileNotifications: { created: [added] }, ensurePrograms: true,
  });
  assert.deepEqual(sites(configured(creation).program), ["src/Added.vue:5:27 TS2345", ...baseline]);
  using removal = snapshot.update({
    fileSystem: createFileSystemLayer([], { removedPaths: [path(invalid)] }),
    fileNotifications: { deleted: [path(invalid)] }, ensurePrograms: true,
  });
  assert.ok(!configured(removal).program.getSourceFile(path(invalid)));
  assert.deepEqual(sites(configured(removal).program), []);
  assert.deepEqual(sites(program), baseline);
  assert.equal(readFileSync(path(money), "utf8"), fixture[money]);
  using narrow = update("tsconfig.json", JSON.stringify({ ...config, contentMappers: [], include: [money] }));
  const nativeOnly = configured(narrow).program;
  assert.ok(nativeOnly.getSourceFile(path(money)));
  assert.ok(!nativeOnly.getSourceFile(path(card)));
  assert.deepEqual(sites(nativeOnly), []);

  const extra = path("guide.mdx.tsx");
  const projection = projectMdx(fixture["guide.mdx"]).text;
  using synthetic = snapshot.update({
    fileSystem: createFileSystemLayer([[extra, projection]]),
    createPrograms: [{ rootFiles: [...parsedCommandLine.fileNames, extra], compilerOptions: program.getCompilerOptions(),
      options: { projectReferences: parsedCommandLine.projectReferences } }],
  });
  const syntheticProgram = synthetic.operation.createdPrograms?.[0];
  assert.ok(syntheticProgram);
  using mixed = snapshot.update({
    fileSystem: createFileSystemLayer([[extra, projection], [configPath, JSON.stringify({ ...config, files: [extra] })]]),
    fileNotifications: { changed: [configPath], created: [extra] }, ensurePrograms: true,
  });
  const mixedProgram = configured(mixed).program;
  assert.equal(mixedProgram.getSourceFile(extra)?.text, projection);
  for (const file of vueFiles) assert.ok(mixedProgram.getSourceFile(path(file))?.spanMap);
  assert.deepEqual(sites(mixedProgram), baseline);
  return {
    changedContract: diagnostics(edited), mixed: sites(mixedProgram), malformedDiagnostics,
    syntheticCodes: syntheticProgram.getProgramDiagnostics().map(d => d.code),
    syntheticMapped: vueFiles.filter(file => syntheticProgram.getSourceFile(path(file))?.contentMapper),
  };
}

function session(full: boolean) {
  const started = performance.now();
  using api = new API({ runExternalCode: true });
  using snapshot = api.createSnapshot({ openProjects: [configPath], ensurePrograms: true });
  assert.deepEqual(sites(configured(snapshot).program), baseline);
  const loadedMs = Math.round(performance.now() - started);
  const processes = descendants();
  assert.ok(processes.some(child => child.depth === 2), "Expected a child of the TypeScript compiler");
  const results = full ? { analysis: inspect(api, snapshot), overlays: overlays(snapshot) } : undefined;
  return { loadedMs, processes, results };
}

const runs = [];
for (let i = 0; i < 3; i++) {
  const { processes, loadedMs, results } = session(i === 0);
  runs.push({ loadedMs, processes, disposed: await checkDisposal(processes), results });
}

function references() {
  using api = new API({ runExternalCode: true });
  const solution = path("solution.json");
  using snapshot = api.createSnapshot({ openProjects: [solution], ensurePrograms: true });
  const refs = snapshot.getConfiguredProject(solution)?.parsedCommandLine.projectReferences;
  assert.equal(refs?.[0]?.path, configPath);
  const automatic = !!snapshot.getConfiguredProject(configPath)?.program.getSourceFile(path(card))?.spanMap;
  using opened = snapshot.update({ openProjects: [configPath], ensurePrograms: true });
  assert.deepEqual(sites(configured(opened).program), baseline);
  assert.ok(configured(opened).program.getSourceFile(path(card))?.spanMap);
  return { automatic, explicit: true };
}

function gitViews() {
  runGit(root, ["init", "--quiet"]);
  runGit(root, ["add", "--", ...Object.keys(fixture)]);
  const tree = runGit(root, ["write-tree"]).trim();
  writeFileSync(path(invalid), fixture[invalid].replace('"bad"', "42"));
  runGit(root, ["add", "--", invalid]);
  writeFileSync(path(invalid), "\n" + fixture[invalid]);

  const git = gitSnapshots(root);
  function analyse(view: ReturnType<typeof git.revision>) {
    using api = new API({ runExternalCode: true, fs: view.host });
    using snapshot = api.createSnapshot({ openProjects: [configPath], ensurePrograms: true, fileSystem: createFileSystemLayer([]) });
    const { program } = configured(snapshot);
    assert.equal(program.getSourceFile(path(invalid))?.originalText, view.read(path(invalid)));
    return sites(program);
  }
  const result = { tree: analyse(git.revision(tree)), index: analyse(git.index()), worktree: analyse(git.worktree()) };
  assert.deepEqual(result, { tree: baseline, index: [], worktree: ["src/Invalid.vue:6:27 TS2345"] });
  return result;
}

console.log(JSON.stringify({ versions, unitTests, disabled, templates, parserErrors, runs, references: references(), git: gitViews() }, null, 2));
