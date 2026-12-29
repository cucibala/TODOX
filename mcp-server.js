const http = require('http');
const crypto = require('crypto');

const DEFAULT_MCP_HOST = '127.0.0.1';
const DEFAULT_MCP_PORT = 18924;
const MCP_MAX_BODY_BYTES = 4 * 1024 * 1024;
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-03-26', '2024-11-05'];

function negotiateProtocolVersion(requestedVersion) {
  const normalized = String(requestedVersion || '').trim();
  if (SUPPORTED_PROTOCOL_VERSIONS.includes(normalized)) {
    return normalized;
  }
  if (normalized >= '2025-03-26') {
    return '2025-03-26';
  }
  return '2024-11-05';
}

function buildToolDefinitions() {
  return [
    {
      name: 'ssh_list_connections',
      description: '获取 TodoX 中已保存的 SSH 服务器连接列表、分组信息以及当前已打开的 SSH 终端会话。返回结果已对密码脱敏。',
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '可选：按连接名称、主机地址或用户名模糊筛选'
          },
          groupName: {
            type: 'string',
            description: '可选：按分组名称筛选'
          },
          focusUi: {
            type: 'boolean',
            description: '可选：是否同时将 TodoX 界面切换到 SSH 页面（默认 true）'
          }
        }
      }
    },
    {
      name: 'ssh_save_connection',
      description: '在 TodoX 中新建或更新一个 SSH 服务器连接配置（保存后左侧列表会实时刷新高亮，可选立即建立连接打开终端 Tab）。',
      inputSchema: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: '可选：已有连接 ID。传入则更新已有连接，不传则新建连接'
          },
          name: {
            type: 'string',
            description: '连接显示名称，例如 "生产应用服-01"'
          },
          host: {
            type: 'string',
            description: '服务器 IP 或域名'
          },
          port: {
            type: 'integer',
            description: 'SSH 端口，默认 22'
          },
          username: {
            type: 'string',
            description: '登录用户名，例如 "root" 或 "ubuntu"'
          },
          password: {
            type: 'string',
            description: '可选：登录密码（将以加密形式保存在本地 TodoX 数据库）'
          },
          privateKeyPath: {
            type: 'string',
            description: '可选：本地 SSH 私钥文件的绝对路径'
          },
          groupName: {
            type: 'string',
            description: '可选：所属分组名称（若分组不存在会自动创建）'
          },
          proxyType: {
            type: 'string',
            enum: ['none', 'socks5'],
            description: '可选：代理类型，默认 none'
          },
          proxyHost: {
            type: 'string',
            description: '可选：SOCKS5 代理主机'
          },
          proxyPort: {
            type: 'integer',
            description: '可选：SOCKS5 代理端口，默认 1080'
          },
          proxyUsername: {
            type: 'string',
            description: '可选：SOCKS5 代理用户名'
          },
          remoteCommand: {
            type: 'string',
            description: '可选：连接建立后自动在交互终端执行的初始命令'
          },
          note: {
            type: 'string',
            description: '可选：备注说明'
          },
          connectionType: {
            type: 'string',
            enum: ['direct', 'bastion', 'bastion-asset'],
            description: '可选：连接类型（direct=直连服务器，bastion=交互式堡垒机，bastion-asset=堡垒机下属资产）'
          },
          bastionType: {
            type: 'string',
            enum: ['gateshell'],
            description: '可选：堡垒机协议类型，默认 gateshell'
          },
          bastionId: {
            type: 'string',
            description: '可选：当 connectionType 为 bastion-asset 时，所属堡垒机的连接 ID'
          },
          assetName: {
            type: 'string',
            description: '可选：堡垒机资产在 GateShell 列表中的完整资产名（如 V_CU_JF_SQZC_CA_I_ZETA_OTH_1）'
          },
          totpSecret: {
            type: 'string',
            description: '可选：堡垒机 TOTP 密钥（支持 Base32/Base64/Raw 或 otpauth:// URI，加密存储）'
          },
          assetUsername: {
            type: 'string',
            description: '可选：堡垒机目标服务器默认登录用户名（如 root / admin，所有下属机器统一复用）'
          },
          assetPassword: {
            type: 'string',
            description: '可选：堡垒机默认目标资产密码（加密存储）'
          },
          connectNow: {
            type: 'boolean',
            description: '可选：保存后是否立即连接并打开终端 Tab（默认 false）'
          }
        },
        required: ['name', 'host']
      }
    },
    {
      name: 'ssh_delete_connection',
      description: '删除 TodoX 中已保存的指定 SSH 连接配置。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: {
            type: 'string',
            description: '要删除的连接 ID（与 query 二选一）'
          },
          query: {
            type: 'string',
            description: '按连接名称或主机地址精确匹配要删除的连接'
          }
        }
      }
    },
    {
      name: 'ssh_connect',
      description: '在 TodoX 中连接目标 SSH 服务器并打开（或复用并激活）可视化终端 Tab，返回已就绪的 sessionId。支持按已保存的 connectionId/名称/IP 连接，也支持直接传主机和凭据临时连接。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: {
            type: 'string',
            description: '可选：已保存的 SSH 连接 ID'
          },
          query: {
            type: 'string',
            description: '可选：按名称、主机 IP 或 username@host 匹配已保存的 SSH 连接'
          },
          host: {
            type: 'string',
            description: '可选：临时连接或覆盖连接的主机地址'
          },
          port: {
            type: 'integer',
            description: '可选：SSH 端口，默认 22'
          },
          username: {
            type: 'string',
            description: '可选：登录用户名'
          },
          password: {
            type: 'string',
            description: '可选：登录密码'
          },
          privateKeyPath: {
            type: 'string',
            description: '可选：本地私钥文件路径'
          },
          name: {
            type: 'string',
            description: '可选：终端 Tab 标题或保存连接时的名称'
          },
          save: {
            type: 'boolean',
            description: '可选：当使用临时 host 连接时，是否同时保存到连接列表（默认 false）'
          },
          reuseExisting: {
            type: 'boolean',
            description: '可选：若该服务器已有处于已连接状态的会话，是否直接复用（默认 true）'
          }
        }
      }
    },
    {
      name: 'ssh_list_sessions',
      description: '列出当前 TodoX 中已打开的所有 SSH 终端会话（包含 SSH2、原生 SSH 及堡垒机会话，含用户在界面手动打开的会话与 MCP 打开的会话）。',
      inputSchema: {
        type: 'object',
        properties: {}
      }
    },
    {
      name: 'ssh_bastion_switch_asset',
      description: '在已认证登录的堡垒机（GateShell）会话中复用当前连接切换目标资产或返回 GateShell 菜单，避免重新认证消耗短信验证码。',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: {
            type: 'string',
            description: '可选：目标堡垒机会话 ID（若当前仅有一个已连接堡垒机会话可省略）'
          },
          connectionId: {
            type: 'string',
            description: '可选：已保存的堡垒机资产连接 ID'
          },
          query: {
            type: 'string',
            description: '可选：按资产别名、完整资产名或 IP 匹配已保存的堡垒机资产'
          },
          assetName: {
            type: 'string',
            description: '可选：直接指定 GateShell 中的完整资产名进行搜索进入'
          },
          returnToMenu: {
            type: 'boolean',
            description: '可选：为 true 时从当前资产退出并返回 GateShell 菜单'
          },
          autoExitCurrent: {
            type: 'boolean',
            description: '可选：若当前正处于另一台资产内，是否自动发送 exit 退回菜单后再切换（默认 true）'
          },
          waitMs: {
            type: 'integer',
            description: '可选：发起切换后等待的状态同步时间（毫秒），默认 1800'
          }
        }
      }
    },
    {
      name: 'ssh_disconnect',
      description: '断开指定的 SSH 终端会话。',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: {
            type: 'string',
            description: '要断开的 SSH 会话 ID'
          }
        },
        required: ['sessionId']
      }
    },
    {
      name: 'ssh_exec_command',
      description: '在目标 SSH 服务器上自动执行命令，实时将命令和输出流显示在 TodoX 右侧独立的 MCP 命令与结果侧边窗（不干扰主交互终端），并返回准确的 stdout、stderr 和 exitCode。适合部署升级、备份替换、服务重启、状态与日志检查等自动化操作。',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: {
            type: 'string',
            description: '目标 SSH 会话 ID（若未传，可通过 connectionId 或 query 自动查找/建立连接）'
          },
          connectionId: {
            type: 'string',
            description: '可选：已保存的连接 ID（未传 sessionId 时使用）'
          },
          query: {
            type: 'string',
            description: '可选：服务器名称或主机 IP（未传 sessionId 时自动匹配或连接）'
          },
          command: {
            type: 'string',
            description: '要执行的远程 Shell 命令'
          },
          cwd: {
            type: 'string',
            description: '可选：执行命令的工作目录，例如 "/opt/myapp"'
          },
          timeoutMs: {
            type: 'integer',
            description: '可选：超时时间（毫秒），默认 60000，最大 600000'
          }
        },
        required: ['command']
      }
    },
    {
      name: 'ssh_terminal_input',
      description: '直接向 TodoX 当前打开的交互式 SSH 终端 Shell 发送输入或按键（与操作者共享同一个有状态 Shell 上下文），等待片刻后返回最新终端屏幕输出。',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: {
            type: 'string',
            description: '目标 SSH 会话 ID（或通过 connectionId / query 指定）'
          },
          connectionId: {
            type: 'string',
            description: '可选：已保存的连接 ID'
          },
          query: {
            type: 'string',
            description: '可选：服务器名称或主机 IP'
          },
          input: {
            type: 'string',
            description: '要写入交互终端的文本或命令'
          },
          appendNewline: {
            type: 'boolean',
            description: '可选：是否在末尾自动追加回车换行执行（默认 true）'
          },
          waitMs: {
            type: 'integer',
            description: '可选：写入后等待采集终端输出的时间（毫秒），默认 1000'
          }
        },
        required: ['input']
      }
    },
    {
      name: 'ssh_terminal_read',
      description: '读取指定 SSH 终端会话最近屏幕缓冲区中的输出内容，便于查看交互式命令结果或用户在终端中的操作上下文。',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: {
            type: 'string',
            description: '目标 SSH 会话 ID（或通过 connectionId / query 指定）'
          },
          connectionId: {
            type: 'string',
            description: '可选：已保存的连接 ID'
          },
          query: {
            type: 'string',
            description: '可选：服务器名称或主机 IP'
          },
          maxLines: {
            type: 'integer',
            description: '可选：最多返回末尾多少行，默认 80'
          }
        }
      }
    },
    {
      name: 'ssh_upload_file',
      description: '通过 SFTP 将本地文件定向上传到目标 SSH 服务器指定目录或指定文件路径，TodoX 界面会实时显示上传进度条。支持自动创建远程父目录、直接覆盖同名文件，或上传前自动将远程旧文件重命名备份（非常适合传包替换升级）。',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: {
            type: 'string',
            description: '目标 SSH 会话 ID（若未传，可通过 connectionId 或 query 自动查找/建立连接）'
          },
          connectionId: {
            type: 'string',
            description: '可选：已保存的连接 ID'
          },
          query: {
            type: 'string',
            description: '可选：服务器名称或主机 IP'
          },
          localPath: {
            type: 'string',
            description: '要上传的本地文件绝对路径'
          },
          remotePath: {
            type: 'string',
            description: '可选：服务器目标路径（可传目录如 "/opt/app/" 或完整文件路径如 "/opt/app/server.jar"；不传则上传到当前会话目录）'
          },
          overwrite: {
            type: 'boolean',
            description: '可选：遇到同名文件是否直接覆盖（默认 true；若为 false 则自动追加序号防冲突）'
          },
          backupExisting: {
            type: 'boolean',
            description: '可选：若远程目标文件已存在，上传前是否自动将其重命名备份为 .bak-时间戳（默认 false，替换升级时推荐设为 true）'
          },
          createDirs: {
            type: 'boolean',
            description: '可选：若远程父目录不存在是否自动递归创建（默认 true）'
          },
          mode: {
            type: 'string',
            description: '可选：上传后设置的八进制文件权限，例如脚本可传 "0755"'
          }
        },
        required: ['localPath']
      }
    },
    {
      name: 'ssh_list_files',
      description: '通过 SFTP 列出远程服务器指定目录下的文件与子目录信息（名称、路径、大小、修改时间）。',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: {
            type: 'string',
            description: '目标 SSH 会话 ID（或通过 connectionId / query 指定）'
          },
          connectionId: {
            type: 'string',
            description: '可选：已保存的连接 ID'
          },
          query: {
            type: 'string',
            description: '可选：服务器名称或主机 IP'
          },
          remotePath: {
            type: 'string',
            description: '可选：远程目录路径（默认当前会话目录或主目录）'
          }
        }
      }
    },
    {
      name: 'ssh_download_file',
      description: '通过 SFTP 将远程服务器上的指定文件下载到本地路径，并在 TodoX 界面实时显示下载进度。',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: {
            type: 'string',
            description: '目标 SSH 会话 ID（或通过 connectionId / query 指定）'
          },
          connectionId: {
            type: 'string',
            description: '可选：已保存的连接 ID'
          },
          query: {
            type: 'string',
            description: '可选：服务器名称或主机 IP'
          },
          remotePath: {
            type: 'string',
            description: '远程服务器上的文件路径'
          },
          localPath: {
            type: 'string',
            description: '保存到本地的目标文件绝对路径'
          }
        },
        required: ['remotePath', 'localPath']
      }
    }
  ];
}

function formatJsonResult(data) {
  return {
    content: [
      {
        type: 'text',
        text: typeof data === 'string' ? data : JSON.stringify(data, null, 2)
      }
    ],
    isError: false
  };
}

function formatErrorResult(error) {
  const message = error instanceof Error ? error.message : String(error || '未知错误');
  return {
    content: [
      {
        type: 'text',
        text: `错误: ${message}`
      }
    ],
    isError: true
  };
}

function createTodoXMcpServer(deps) {
  let server = null;
  let host = DEFAULT_MCP_HOST;
  let port = DEFAULT_MCP_PORT;
  let running = false;
  let lastError = '';
  let lastActivity = null;
  let totalCalls = 0;
  const sseClients = new Map();
  const streamableSseClients = new Set();
  const tools = buildToolDefinitions();

  function getStatus() {
    const stdioScriptPath = typeof deps.getStdioScriptPath === 'function'
      ? deps.getStdioScriptPath()
      : '';
    return {
      running,
      host,
      port,
      httpUrl: `http://${host}:${port}/mcp`,
      sseUrl: `http://${host}:${port}/sse`,
      stdioScriptPath,
      lastError,
      lastActivity,
      totalCalls,
      toolCount: tools.length
    };
  }

  function emitStatusChange() {
    if (typeof deps.onStatusChange === 'function') {
      deps.onStatusChange(getStatus());
    }
  }

  function recordActivity(toolName, summary) {
    totalCalls += 1;
    lastActivity = {
      toolName,
      summary,
      timestamp: new Date().toISOString()
    };
    emitStatusChange();
  }

  async function executeToolCall(toolName, rawArgs) {
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

    switch (toolName) {
      case 'ssh_list_connections': {
        recordActivity(toolName, '查询 SSH 连接列表');
        const result = await deps.listConnections(args);
        return formatJsonResult(result);
      }
      case 'ssh_save_connection': {
        recordActivity(toolName, `保存 SSH 连接: ${args.name || args.host || ''}`);
        const result = await deps.saveConnection(args);
        return formatJsonResult(result);
      }
      case 'ssh_delete_connection': {
        recordActivity(toolName, `删除 SSH 连接: ${args.connectionId || args.query || ''}`);
        const result = await deps.deleteConnection(args);
        return formatJsonResult(result);
      }
      case 'ssh_connect': {
        recordActivity(toolName, `连接 SSH 服务器: ${args.query || args.host || args.connectionId || ''}`);
        const result = await deps.connectSession(args);
        return formatJsonResult(result);
      }
      case 'ssh_list_sessions': {
        recordActivity(toolName, '查询活动 SSH 会话');
        const result = await deps.listSessions(args);
        return formatJsonResult(result);
      }
      case 'ssh_disconnect': {
        recordActivity(toolName, `断开 SSH 会话: ${args.sessionId || ''}`);
        const result = await deps.disconnectSession(args);
        return formatJsonResult(result);
      }
      case 'ssh_exec_command': {
        const shortCmd = String(args.command || '').trim().slice(0, 60);
        recordActivity(toolName, `执行命令: ${shortCmd}`);
        const result = await deps.execCommand(args);
        return formatJsonResult(result);
      }
      case 'ssh_terminal_input': {
        const shortInput = String(args.input || '').trim().slice(0, 50);
        recordActivity(toolName, `终端写入: ${shortInput}`);
        const result = await deps.terminalInput(args);
        return formatJsonResult(result);
      }
      case 'ssh_terminal_read': {
        recordActivity(toolName, `读取终端输出: ${args.sessionId || args.query || ''}`);
        const result = await deps.terminalRead(args);
        return formatJsonResult(result);
      }
      case 'ssh_bastion_switch_asset': {
        recordActivity(toolName, args.returnToMenu
          ? '堡垒机返回 GateShell 菜单'
          : `堡垒机切换资产: ${args.query || args.assetName || args.connectionId || ''}`);
        const result = await deps.switchBastionAsset(args);
        return formatJsonResult(result);
      }
      case 'ssh_upload_file': {
        recordActivity(toolName, `上传文件: ${args.localPath || ''} -> ${args.remotePath || '当前目录'}`);
        const result = await deps.uploadFile(args);
        return formatJsonResult(result);
      }
      case 'ssh_list_files': {
        recordActivity(toolName, `浏览远程目录: ${args.remotePath || '当前目录'}`);
        const result = await deps.listFiles(args);
        return formatJsonResult(result);
      }
      case 'ssh_download_file': {
        recordActivity(toolName, `下载远程文件: ${args.remotePath || ''}`);
        const result = await deps.downloadFile(args);
        return formatJsonResult(result);
      }
      default:
        throw new Error(`未知的 MCP 工具: ${toolName}`);
    }
  }

  async function handleJsonRpcMessage(message) {
    if (!message || typeof message !== 'object') {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request' }
      };
    }

    const hasId = Object.prototype.hasOwnProperty.call(message, 'id') && message.id !== undefined;
    const method = String(message.method || '');
    const params = message.params && typeof message.params === 'object' ? message.params : {};

    if (!method) {
      if (!hasId) return null;
      return {
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32600, message: 'Missing method' }
      };
    }

    // Notifications do not expect a JSON-RPC response
    if (!hasId || method.startsWith('notifications/')) {
      return null;
    }

    try {
      if (method === 'initialize') {
        const protocolVersion = negotiateProtocolVersion(params.protocolVersion);
        const version = typeof deps.getAppVersion === 'function' ? deps.getAppVersion() : '1.0.0';
        return {
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion,
            capabilities: {
              tools: {
                listChanged: false
              }
            },
            serverInfo: {
              name: 'todox-mcp',
              version
            },
            instructions: 'TodoX 本地桌面端 MCP 服务（SSH 模块）。调用 SSH 工具时，TodoX 会自动切换到 SSH 页面，实时展示服务器连接、命令终端输出和 SFTP 文件上传下载进度。'
          }
        };
      }

      if (method === 'ping') {
        return {
          jsonrpc: '2.0',
          id: message.id,
          result: {}
        };
      }

      if (method === 'tools/list') {
        return {
          jsonrpc: '2.0',
          id: message.id,
          result: {
            tools
          }
        };
      }

      if (method === 'tools/call') {
        const toolName = String(params.name || '').trim();
        if (!toolName) {
          return {
            jsonrpc: '2.0',
            id: message.id,
            error: { code: -32602, message: 'Missing tool name' }
          };
        }

        try {
          const callResult = await executeToolCall(toolName, params.arguments);
          return {
            jsonrpc: '2.0',
            id: message.id,
            result: callResult
          };
        } catch (toolError) {
          return {
            jsonrpc: '2.0',
            id: message.id,
            result: formatErrorResult(toolError)
          };
        }
      }

      if (method === 'resources/list') {
        return {
          jsonrpc: '2.0',
          id: message.id,
          result: { resources: [] }
        };
      }

      if (method === 'resources/templates/list') {
        return {
          jsonrpc: '2.0',
          id: message.id,
          result: { resourceTemplates: [] }
        };
      }

      if (method === 'prompts/list') {
        return {
          jsonrpc: '2.0',
          id: message.id,
          result: { prompts: [] }
        };
      }

      return {
        jsonrpc: '2.0',
        id: message.id,
        error: {
          code: -32601,
          message: `Method not found: ${method}`
        }
      };
    } catch (error) {
      return {
        jsonrpc: '2.0',
        id: message.id,
        error: {
          code: -32603,
          message: error instanceof Error ? error.message : String(error)
        }
      };
    }
  }

  async function processJsonRpcPayload(parsedPayload) {
    if (Array.isArray(parsedPayload)) {
      if (parsedPayload.length === 0) {
        return {
          hasResponse: true,
          responseBody: {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Empty batch' }
          }
        };
      }
      const responses = [];
      for (const item of parsedPayload) {
        const res = await handleJsonRpcMessage(item);
        if (res) responses.push(res);
      }
      return {
        hasResponse: responses.length > 0,
        responseBody: responses
      };
    }

    const singleResponse = await handleJsonRpcMessage(parsedPayload);
    return {
      hasResponse: Boolean(singleResponse),
      responseBody: singleResponse
    };
  }

  function readRequestBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total > MCP_MAX_BODY_BYTES) {
          reject(new Error('Payload too large'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        resolve(Buffer.concat(chunks).toString('utf8'));
      });
      req.on('error', reject);
    });
  }

  function setCorsHeaders(res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Mcp-Session-Id');
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
  }

  function start(options = {}) {
    const nextPort = Number.parseInt(options.port, 10) || port || DEFAULT_MCP_PORT;
    const nextHost = String(options.host || host || DEFAULT_MCP_HOST).trim() || DEFAULT_MCP_HOST;

    if (server && running && nextPort === port && nextHost === host) {
      return Promise.resolve({ success: true, ...getStatus() });
    }

    return stop().then(() => new Promise((resolve) => {
      host = nextHost;
      port = nextPort;
      lastError = '';

      const httpServer = http.createServer(async (req, res) => {
        setCorsHeaders(res);

        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return;
        }

        const parsedUrl = new URL(req.url || '/', `http://${host}:${port}`);
        const pathname = parsedUrl.pathname;

        if (req.method === 'GET' && (pathname === '/health' || pathname === '/status')) {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: true, ...getStatus() }));
          return;
        }

        // Streamable HTTP transport: /mcp
        if (pathname === '/mcp') {
          if (req.method === 'DELETE') {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: true }));
            return;
          }

          if (req.method === 'GET') {
            const accept = String(req.headers.accept || '').toLowerCase();
            if (accept.includes('text/event-stream')) {
              res.writeHead(200, {
                'Content-Type': 'text/event-stream; charset=utf-8',
                'Cache-Control': 'no-cache, no-transform',
                Connection: 'keep-alive'
              });
              res.write(': connected\n\n');
              streamableSseClients.add(res);
              const timer = setInterval(() => {
                try {
                  res.write(': keepalive\n\n');
                } catch (e) {}
              }, 20000);
              req.on('close', () => {
                clearInterval(timer);
                streamableSseClients.delete(res);
              });
              return;
            }

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({
              ok: true,
              name: 'todox-mcp',
              transport: 'streamable-http',
              ...getStatus()
            }));
            return;
          }

          if (req.method === 'POST') {
            let rawBody = '';
            try {
              rawBody = await readRequestBody(req);
            } catch (readErr) {
              res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
              res.end(JSON.stringify({
                jsonrpc: '2.0',
                id: null,
                error: { code: -32700, message: readErr.message }
              }));
              return;
            }

            let parsed;
            try {
              parsed = JSON.parse(rawBody);
            } catch (parseErr) {
              res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
              res.end(JSON.stringify({
                jsonrpc: '2.0',
                id: null,
                error: { code: -32700, message: 'Parse error' }
              }));
              return;
            }

            const incomingSessionId = req.headers['mcp-session-id'];
            const isInitialize = !Array.isArray(parsed) && parsed && parsed.method === 'initialize';
            const sessionIdHeader = incomingSessionId || (isInitialize ? crypto.randomUUID() : '');
            if (sessionIdHeader) {
              res.setHeader('Mcp-Session-Id', String(sessionIdHeader));
            }

            const { hasResponse, responseBody } = await processJsonRpcPayload(parsed);
            if (!hasResponse) {
              res.writeHead(202);
              res.end();
              return;
            }

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(responseBody));
            return;
          }
        }

        // Legacy HTTP+SSE transport: GET /sse & POST /messages
        if (pathname === '/sse' && req.method === 'GET') {
          const clientId = crypto.randomUUID();
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive'
          });
          sseClients.set(clientId, res);
          res.write(`event: endpoint\ndata: /messages?sessionId=${clientId}\n\n`);

          const keepaliveTimer = setInterval(() => {
            try {
              res.write(': keepalive\n\n');
            } catch (e) {}
          }, 20000);

          req.on('close', () => {
            clearInterval(keepaliveTimer);
            sseClients.delete(clientId);
          });
          return;
        }

        if (pathname === '/messages' && req.method === 'POST') {
          const clientId = parsedUrl.searchParams.get('sessionId') || '';
          const sseRes = sseClients.get(clientId);

          let rawBody = '';
          try {
            rawBody = await readRequestBody(req);
          } catch (readErr) {
            res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: readErr.message }));
            return;
          }

          let parsed;
          try {
            parsed = JSON.parse(rawBody);
          } catch (parseErr) {
            res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: 'Parse error' }));
            return;
          }

          const { hasResponse, responseBody } = await processJsonRpcPayload(parsed);
          if (sseRes && !sseRes.writableEnded) {
            if (hasResponse) {
              const messages = Array.isArray(responseBody) ? responseBody : [responseBody];
              for (const msg of messages) {
                sseRes.write(`event: message\ndata: ${JSON.stringify(msg)}\n\n`);
              }
            }
            res.writeHead(202);
            res.end('Accepted');
            return;
          }

          if (!hasResponse) {
            res.writeHead(202);
            res.end();
            return;
          }

          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify(responseBody));
          return;
        }

        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Not found', endpoints: ['/mcp', '/sse', '/health'] }));
      });

      let settled = false;
      httpServer.on('error', (error) => {
        running = false;
        lastError = error.message;
        server = null;
        emitStatusChange();
        if (!settled) {
          settled = true;
          resolve({ success: false, error: error.message, ...getStatus() });
        }
      });

      httpServer.listen(port, host, () => {
        server = httpServer;
        running = true;
        lastError = '';
        emitStatusChange();
        if (!settled) {
          settled = true;
          resolve({ success: true, ...getStatus() });
        }
      });
    }));
  }

  function stop() {
    return new Promise((resolve) => {
      for (const res of sseClients.values()) {
        try { res.end(); } catch (e) {}
      }
      sseClients.clear();

      for (const res of streamableSseClients.values()) {
        try { res.end(); } catch (e) {}
      }
      streamableSseClients.clear();

      if (!server) {
        running = false;
        emitStatusChange();
        resolve({ success: true, ...getStatus() });
        return;
      }

      const closingServer = server;
      server = null;
      running = false;
      closingServer.close(() => {
        emitStatusChange();
        resolve({ success: true, ...getStatus() });
      });
    });
  }

  return {
    start,
    stop,
    getStatus,
    handleJsonRpcMessage
  };
}

module.exports = {
  createTodoXMcpServer,
  DEFAULT_MCP_HOST,
  DEFAULT_MCP_PORT
};
