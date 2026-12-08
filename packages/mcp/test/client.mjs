#!/usr/bin/env node
/**
 * A hand-rolled MCP stdio client.
 *
 * This exists so the MCP server is proven to work over the real wire protocol —
 * JSON-RPC over stdin/stdout with newline framing — rather than by importing its
 * functions in-process. If the server fails to start, or writes anything
 * non-JSON to stdout, this test fails.
 */

import { spawn } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SERVER = resolve(here, "../dist/server.js");

export function startServer() {
  const child = spawn(process.execPath, [SERVER], { stdio: ["pipe", "pipe", "pipe"] });
  let buffer = "";
  const pending = new Map();
  const notifications = [];
  let stderr = "";

  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });

  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString();
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        throw new Error(`server wrote non-JSON to stdout: ${line.slice(0, 200)}`);
      }
      if (message.id !== undefined && pending.has(message.id)) {
        const { resolve: done, reject } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) reject(new Error(JSON.stringify(message.error)));
        else done(message.result);
      } else {
        notifications.push(message);
      }
    }
  });

  let nextId = 1;

  const send = (payload) => {
    child.stdin.write(JSON.stringify(payload) + "\n");
  };

  const request = (method, params) =>
    new Promise((done, reject) => {
      const id = nextId++;
      pending.set(id, { resolve: done, reject });
      send({ jsonrpc: "2.0", id, method, params });
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error(`timeout waiting for ${method}; stderr so far:\n${stderr}`));
        }
      }, 20000);
    });

  const notify = (method, params) => send({ jsonrpc: "2.0", method, params });

  const initialize = async () => {
    const result = await request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "voxel-buildkit-test-client", version: "0.0.0" },
    });
    notify("notifications/initialized", {});
    return result;
  };

  const callTool = async (name, args) => {
    const result = await request("tools/call", { name, arguments: args });
    const text = result?.content?.[0]?.text;
    if (typeof text !== "string") return { raw: result };
    try {
      return { json: JSON.parse(text), isError: result.isError === true };
    } catch {
      return { text, isError: result.isError === true };
    }
  };

  const close = () => {
    child.stdin.end();
    child.kill();
  };

  return { request, notify, initialize, callTool, close, stderr: () => stderr, notifications };
}
