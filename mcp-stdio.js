#!/usr/bin/env node
/**
 * TodoX 本地 MCP Stdio 桥接脚本
 * 将标准输入/输出 (stdio) 的 JSON-RPC 2.0 消息转发至运行中的 TodoX 桌面端本地 HTTP MCP 服务。
 *
 * 用法:
 *   node mcp-stdio.js [--port 18924] [--host 127.0.0.1]
 */
const http = require('http');
const readline = require('readline');

function parseCliOptions(argv) {
  let host = process.env.TODOX_MCP_HOST || '127.0.0.1';
  let port = Number.parseInt(process.env.TODOX_MCP_PORT || '18924', 10) || 18924;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1]) {
      port = Number.parseInt(argv[i + 1], 10) || port;
      i += 1;
    } else if (arg.startsWith('--port=')) {
      port = Number.parseInt(arg.slice('--port='.length), 10) || port;
    } else if (arg === '--host' && argv[i + 1]) {
      host = String(argv[i + 1]).trim() || host;
      i += 1;
    } else if (arg.startsWith('--host=')) {
      host = String(arg.slice('--host='.length)).trim() || host;
    }
  }

  return { host, port };
}

const { host, port } = parseCliOptions(process.argv.slice(2));
let sessionId = '';

function forwardToTodoX(rawLine) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = JSON.parse(rawLine);
    } catch (error) {
      process.stdout.write(`${JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' }
      })}\n`);
      resolve();
      return;
    }

    const hasId = !Array.isArray(parsed)
      ? (parsed && Object.prototype.hasOwnProperty.call(parsed, 'id') && parsed.id !== undefined)
      : parsed.some(item => item && Object.prototype.hasOwnProperty.call(item, 'id') && item.id !== undefined);

    const bodyBuffer = Buffer.from(rawLine, 'utf8');
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      Accept: 'application/json',
      'Content-Length': bodyBuffer.length
    };
    if (sessionId) {
      headers['Mcp-Session-Id'] = sessionId;
    }

    const req = http.request(
      {
        hostname: host,
        port,
        path: '/mcp',
        method: 'POST',
        headers,
        timeout: 620000
      },
      (res) => {
        const returnedSession = res.headers['mcp-session-id'];
        if (returnedSession) {
          sessionId = String(returnedSession);
        }

        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          if (res.statusCode === 202 || chunks.length === 0) {
            resolve();
            return;
          }
          const responseText = Buffer.concat(chunks).toString('utf8').trim();
          if (responseText) {
            try {
              const compact = JSON.stringify(JSON.parse(responseText));
              process.stdout.write(`${compact}\n`);
            } catch (e) {
              process.stdout.write(`${responseText.replace(/\r?\n/g, ' ')}\n`);
            }
          }
          resolve();
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('请求 TodoX 本地 MCP 服务超时'));
    });

    req.on('error', (error) => {
      if (hasId) {
        const id = Array.isArray(parsed) ? null : parsed.id;
        process.stdout.write(`${JSON.stringify({
          jsonrpc: '2.0',
          id,
          error: {
            code: -32000,
            message: `无法连接到 TodoX 本地 MCP 服务 (${host}:${port}): ${error.message}。请确认 TodoX 桌面端已启动且 MCP 服务处于开启状态。`
          }
        })}\n`);
      }
      resolve();
    });

    req.write(bodyBuffer);
    req.end();
  });
}

let queue = Promise.resolve();
const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
  terminal: false
});

rl.on('line', (line) => {
  const trimmed = String(line || '').trim();
  if (!trimmed) return;
  queue = queue.then(() => forwardToTodoX(trimmed)).catch(() => {});
});

rl.on('close', () => {
  queue.finally(() => process.exit(0));
});
