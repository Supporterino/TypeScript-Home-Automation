import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

const HTTP_SERVER = "../src/http/http-server.ts";
const EVENT_STREAM = "../src/http/event-stream.ts";
const SOURCE_FILES = [HTTP_SERVER, EVENT_STREAM] as const;

function source(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

function methodBlock(text: string, signature: string): string {
  const start = text.indexOf(signature);
  if (start < 0) throw new Error(`Missing method signature: ${signature}`);
  const openBrace = text.indexOf("{", start);
  if (openBrace < 0) throw new Error(`Missing opening brace for: ${signature}`);
  let depth = 0;
  for (let index = openBrace; index < text.length; index += 1) {
    const character = text.charAt(index);
    if (character === "{") depth += 1;
    else if (character === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  throw new Error(`Unterminated method: ${signature}`);
}

describe("HTTP server and event-stream comment cleanup", () => {
  it("Comment Cleanup Scope: removes banners and keeps comment blocks within four lines", () => {
    for (const file of SOURCE_FILES) {
      const contents = source(file);
      expect(contents, `${file} section banner`).not.toMatch(/\/\/\s*[-─=]{3,}/);

      const blocks = contents.match(/^[ \t]*\/\*[\s\S]*?\*\//gm) ?? [];
      for (const block of blocks) {
        expect(block.split("\n").length, `${file} comment block`).toBeLessThanOrEqual(4);
      }

      let inlineRun = 0;
      for (const [index, line] of contents.split("\n").entries()) {
        if (line.trim().startsWith("//")) {
          inlineRun += 1;
          expect(inlineRun, `${file}:${index + 1} inline comment run`).toBeLessThanOrEqual(1);
        } else {
          inlineRun = 0;
        }
      }
    }
  });

  it("Comment Cleanup Scope: compresses exported JSDoc and interface field comments", () => {
    const server = source(HTTP_SERVER);
    expect(server).not.toContain(
      "HTTP server for health probes, readiness checks, webhook triggers",
    );
    expect(server).not.toContain("Default location and forecast horizon `GET /api/weather` uses");
    expect(server).not.toContain("App builder");

    const stream = source(EVENT_STREAM);
    expect(stream).not.toContain("Manages every open SSE connection for the realtime event stream");
    expect(stream).not.toContain("Delivery (deliveryLogger only");
    expect(stream).not.toContain("Lifecycle (primary/lifecycleLogger only");

    for (const file of SOURCE_FILES) {
      const contents = source(file);
      const interfaces = contents.match(/interface \w+ \{[\s\S]*?\n\}/g) ?? [];
      for (const declaration of interfaces) {
        const comments = declaration.match(/\/\*\*[\s\S]*?\*\//g) ?? [];
        for (const comment of comments) {
          expect(comment.includes("\n"), `${file} interface field comment`).toBe(false);
        }
      }
    }
  });

  it("Comment-Only Change: keeps exports, runtime tokens, and constants intact", () => {
    const server = source(HTTP_SERVER);
    expect(server.match(/^export\s+/gm) ?? []).toHaveLength(3);
    for (const expected of [
      "export class HttpServer",
      "export type WebhookHandler",
      "export interface WeatherEndpointDefaults",
      "private buildApp(): Hono {",
      "private async readJsonBody",
      "private readinessResponse",
    ]) {
      expect(server).toContain(expected);
    }

    const stream = source(EVENT_STREAM);
    expect(stream).toContain("export const DEFAULT_CONNECTION_BUFFER_CAPACITY = 100;");
    expect(stream).toContain("export const DEFAULT_KEEPALIVE_MS = 15_000;");
    expect(stream).toContain("export class EventStreamHub");
    for (const expected of [
      "setDeviceSupplier(supplier: () => DeviceDescriptor[]): void",
      "open(): Response",
      "stop(): void",
    ]) {
      expect(stream).toContain(expected);
    }
  });

  it("Preserved Invariants and Markers: keeps security, ordering, delivery-logging, and directive notes", () => {
    const server = source(HTTP_SERVER);
    expect(server.startsWith('/// <reference types="bun" />\n')).toBe(true);
    expect(server).toMatch(
      /biome-ignore lint\/suspicious\/noExplicitAny[^\n]*\n\s*const isAuthorized = \(c: Context<any>\)/,
    );
    expect(server).toMatch(/\/\*\*[^\n]*@internal \*\/\nexport type WebhookHandler/);
    expect(server).toMatch(/\/\*\*[\s\S]*?@internal[\s\S]*?\*\/\nexport class HttpServer/);
    expect(server).toContain(
      "Health and webhook stay unauthenticated; every API registrar runs after auth.",
    );
    expect(server).toContain(
      "`deliveryLogger` must be the stdout-only logger from `engine.ts`, never `this.logger`",
    );

    const health = server.indexOf("this.registerHealthRoutes(app);");
    const webhook = server.indexOf("this.registerWebhookRoutes(app);");
    const auth = server.indexOf('app.use("/api/*"');
    const status = server.indexOf("this.registerStatusRoutes(app);");
    expect(health).toBeGreaterThan(-1);
    expect(webhook).toBeGreaterThan(health);
    expect(auth).toBeGreaterThan(webhook);
    expect(status).toBeGreaterThan(auth);

    const stream = source(EVENT_STREAM);
    expect(stream).toContain("delivery path logs only through stdout-only");
    expect(stream).toContain("`deliveryLogger`");
    expect(stream).toContain("never the log buffer");
    expect(stream).toContain("never `lifecycleLogger`");
    expect(stream).toContain("One-time device snapshot flushed ahead of the bounded outbox");
    expect(stream).toContain("never dropped or counted against the buffer");
    expect(stream).toMatch(
      /^\s*\/\/ Preserve order: once anything is buffered, keep buffering until drain empties both\.$/m,
    );
    expect(stream).toMatch(
      /^\s*\/\/ Flush the snapshot in full first, then one fell_behind signal, then the outbox\.$/m,
    );
  });

  it("Comment-Sensitive Source Tests Stay Green: preserves structure counts and introduces no banned identifier", () => {
    const server = source(HTTP_SERVER);
    const buildApp = methodBlock(server, "private buildApp(): Hono {");
    expect(buildApp.split("\n").length).toBeLessThan(100);
    expect(buildApp).not.toMatch(/app\.(get|post|put|delete|all)\(/);

    expect(server.match(/await\s+this\.readJsonBody\(c\)/g) ?? []).toHaveLength(10);
    expect(server.match(/c\.req\.json\(\)/g) ?? []).toHaveLength(2);
    expect(server.match(/["']Invalid JSON body["']/g) ?? []).toHaveLength(1);
    expect(server.match(/process\.env\.TZ\s*\?\?\s*null/g) ?? []).toHaveLength(1);
    expect(server.match(/this\.readinessResponse\(c\)/g) ?? []).toHaveLength(2);

    for (const file of SOURCE_FILES) {
      const contents = source(file);
      for (const banned of [
        "flushTimer",
        "saveChain",
        "scheduleFlush",
        "performSave",
        "readJsonWithBackup",
        "writeJsonAtomically",
      ]) {
        expect(contents, `${file} banned identifier ${banned}`).not.toContain(banned);
      }
    }
  });

  it("Verification Gates Pass: keeps files LF-only and free of suppression comments", () => {
    for (const file of SOURCE_FILES) {
      const contents = source(file);
      expect(contents, `${file} CRLF`).not.toContain("\r\n");
      expect(contents, `${file} ts-ignore`).not.toContain("@ts-ignore");
      expect(contents, `${file} ts-nocheck`).not.toContain("@ts-nocheck");
    }
  });
});
