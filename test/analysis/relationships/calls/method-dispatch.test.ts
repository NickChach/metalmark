import { expect, test } from "vitest";
import { resolveTypeScriptCalls } from "../../../../src/analysis/relationships/calls/typescript-calls.ts";
import { createTempDirectory } from "../../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../../fixtures/write-typescript-project.ts";
import { checkoutConfig } from "./checkout-config.ts";

test("traces class method calls to their declared targets and through their bodies", () => {
  using fixture = createTempDirectory("method-calls");
  const configPath = writeTypeScriptProject(fixture.path, checkoutConfig, {
    "service.ts": [
      "export function helper() {}",
      'const dynamic = "dynamic";',
      "export class Service {",
      "  run(value: number): void;",
      "  run(value: string): void;",
      "  run(value: number | string) { helper(); this.#log(); }",
      "  stop() {}",
      "  static run() {}",
      "  static create() { return new Service(); }",
      "  #log() {}",
      '  ["named"]() { this["run"](0); }',
      "  [7]() {}",
      "  [dynamic]() {}",
      "}",
      "export class Child extends Service {",
      "  override run(value: number | string) { super.run(0); }",
      "}",
      "export class Other { run(value: number) {} }",
      "export interface Contract { run(value: number): void }",
    ].join("\n"),
    "checkout.ts": [
      'import { Child, Service, Other, type Contract } from "./service";',
      "export function checkout(service: Service) {",
      "  service.run(0);",
      "  Service.run();",
      "  Service.create();",
      "  service[7]();",
      '  service[("named")]();',
      "  service?.[((7))]();",
      "}",
      "export function checkChild(child: Child) { child.run(0); }",
      "export function checkContract(service: Contract) { service.run(0); }",
      'export function checkUnion(service: Service | Other) { service.run(0); service[("run")](0); }',
      'export function checkComputed(service: Service, key: "named") { service[key](); }',
    ].join("\n"),
  });

  const checkout = "function:checkout.ts#checkout";
  const checkChild = "function:checkout.ts#checkChild";
  const helper = "function:service.ts#helper";
  const run = "method:service.ts#Service%23run";
  const childRun = "method:service.ts#Child%23run";
  const named = "method:service.ts#Service%23named";
  const staticRun = "method:service.ts#Service.run";
  expect(resolveTypeScriptCalls(configPath).calls.map(({ callerId, calleeId, line }) => [callerId, calleeId, line]))
    .toEqual([
      [checkout, run, 3],
      [checkout, staticRun, 4],
      [checkout, "method:service.ts#Service.create", 5],
      [checkout, "method:service.ts#Service%237", 6],
      [checkout, named, 7],
      [checkout, "method:service.ts#Service%237", 8],
      [checkChild, childRun, 10],
      ["function:checkout.ts#checkContract", "method:service.ts#Contract%23run", 11],
      ["function:checkout.ts#checkComputed", named, 13],
      [run, helper, 6],
      [run, "method:service.ts#Service%23%23log", 6],
      ["method:service.ts#Service.create", "class:service.ts#Service", 9],
      [named, run, 11],
      [childRun, run, 16],
    ]);
});
