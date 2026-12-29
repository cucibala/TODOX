const { app, BrowserWindow, clipboard, ipcMain, dialog, Tray, Menu, nativeImage, protocol, shell, globalShortcut, screen, powerMonitor } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const zlib = require('zlib');
const http = require('http');
const os = require('os');
const { spawn } = require('child_process');
const { Client: SshClient } = require('ssh2');
const { SocksClient } = require('socks');
const pty = require('node-pty');
const TodoXDatabase = require('./database');
const { createTodoXMcpServer, DEFAULT_MCP_HOST, DEFAULT_MCP_PORT } = require('./mcp-server');
const {
  normalizeTotpConfig,
  generateTotpAt,
  generateVerifiedTotp,
  parseHostsTsv,
  parseGateShellMenuAssets,
  classifyInteractivePrompt,
  GateShellAutomator
} = require('./ssh-bastion');
const isDev = process.argv.includes('--dev');
// 统一使用更通用的终端类型，避免部分旧服务器 terminfo 不完整时
// 出现 vi/vim 按键异常。
const APP_TERMINAL_TERM = 'xterm';

// 单实例锁定 - 只允许运行一个应用实例
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  // 如果已经有实例在运行，退出当前实例
  app.quit();
} else {
  // 当尝试打开第二个实例时，聚焦到第一个实例的窗口
  app.on('second-instance', (event, commandLine, workingDirectory) => {
    if (mainWindow) {
      hideQuickWindow();
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// 全局设置文件路径（固定在 userData 目录）
const globalSettingsPath = path.join(app.getPath('userData'), 'settings.json');

// 当前数据存储路径（可自定义）
let currentDataPath = app.getPath('userData');

// 数据库实例
let db = null;

// 动态获取数据文件路径（用于数据迁移和向后兼容）
function getDataPath() {
  return path.join(currentDataPath, 'todos.json');
}

function getProjectsPath() {
  return path.join(currentDataPath, 'projects.json');
}

function getChatHistoryPath() {
  return path.join(currentDataPath, 'chat-history.json');
}

function getConversationsPath() {
  return path.join(currentDataPath, 'conversations.json');
}

function getImagesPath() {
  return path.join(currentDataPath, 'images');
}

function getDatabasePath() {
  return path.join(currentDataPath, 'todox.db');
}

// 初始化数据目录
function initDataDirectory(dataDir) {
  try {
    // 确保数据目录存在
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    
    // 确保图片目录存在
    const imgPath = path.join(dataDir, 'images');
    if (!fs.existsSync(imgPath)) {
      fs.mkdirSync(imgPath, { recursive: true });
    }
    
    return true;
  } catch (error) {
    console.error('初始化数据目录失败:', error);
    return false;
  }
}

// 初始化数据库
function initDatabase() {
  try {
    const dbPath = getDatabasePath();
    console.log('Default database path:', dbPath);
    db = new TodoXDatabase(dbPath);
    const success = db.init();
    
    if (success) {
      // 检查是否需要从 JSON 迁移数据
      migrateFromJSONIfNeeded();
    }
    
    return success;
  } catch (error) {
    console.error('初始化数据库失败:', error);
    return false;
  }
}

// 从 JSON 迁移数据（如果需要）
function migrateFromJSONIfNeeded() {
  try {
    const todosPath = getDataPath();
    const projectsPath = getProjectsPath();
    const conversationsPath = getConversationsPath();
    
    // 检查是否有旧的 JSON 文件
    const hasOldData = fs.existsSync(todosPath) || 
                       fs.existsSync(projectsPath) || 
                       fs.existsSync(conversationsPath);
    
    if (!hasOldData) {
      console.log('未发现旧数据文件，跳过迁移');
      return;
    }
    
    // 检查数据库是否已有数据
    const todos = db.getTodos();
    const projects = db.getProjects();
    
    if (todos.length > 0 || projects.length > 0) {
      console.log('数据库已有数据，跳过迁移');
      return;
    }
    
    console.log('发现旧数据文件，开始迁移...');
    const jsonData = {};
    
    // 读取项目数据
    if (fs.existsSync(projectsPath)) {
      try {
        const projectData = JSON.parse(fs.readFileSync(projectsPath, 'utf-8'));
        jsonData.projects = projectData.projects || [];
        jsonData.currentProjectId = projectData.currentProjectId;
        console.log(`读取到 ${jsonData.projects.length} 个项目`);
      } catch (error) {
        console.error('读取项目 JSON 失败:', error);
      }
    }
    
    // 读取任务数据
    if (fs.existsSync(todosPath)) {
      try {
        jsonData.todos = JSON.parse(fs.readFileSync(todosPath, 'utf-8'));
        console.log(`读取到 ${jsonData.todos.length} 个任务`);
      } catch (error) {
        console.error('读取任务 JSON 失败:', error);
      }
    }
    
    // 读取会话数据
    if (fs.existsSync(conversationsPath)) {
      try {
        jsonData.conversations = JSON.parse(fs.readFileSync(conversationsPath, 'utf-8'));
        const convCount = jsonData.conversations.conversations ? jsonData.conversations.conversations.length : 0;
        console.log(`读取到 ${convCount} 个会话`);
      } catch (error) {
        console.error('读取会话 JSON 失败:', error);
      }
    }
    
    // 执行迁移
    if (Object.keys(jsonData).length > 0) {
      const result = db.migrateFromJSON(jsonData);
      
      if (result.success) {
        console.log('数据迁移成功:', result.migratedCount);
        
        // 清理孤立任务（project_id 为空的任务）
        const cleanedCount = db.cleanOrphanedTasks();
        if (cleanedCount > 0) {
          console.log(`清理了 ${cleanedCount} 个孤立任务`);
        }
        
        // 创建备份目录
        const backupDir = path.join(currentDataPath, 'json-backup');
        if (!fs.existsSync(backupDir)) {
          fs.mkdirSync(backupDir, { recursive: true });
        }
        
        // 移动（而不是复制）旧文件到备份目录
        const movedFiles = [];
        if (fs.existsSync(todosPath)) {
          fs.renameSync(todosPath, path.join(backupDir, 'todos.json'));
          movedFiles.push('todos.json');
        }
        if (fs.existsSync(projectsPath)) {
          fs.renameSync(projectsPath, path.join(backupDir, 'projects.json'));
          movedFiles.push('projects.json');
        }
        if (fs.existsSync(conversationsPath)) {
          fs.renameSync(conversationsPath, path.join(backupDir, 'conversations.json'));
          movedFiles.push('conversations.json');
        }
        
        // 移动旧的chat-history.json（如果存在）
        const chatHistoryPath = getChatHistoryPath();
        if (fs.existsSync(chatHistoryPath)) {
          fs.renameSync(chatHistoryPath, path.join(backupDir, 'chat-history.json'));
          movedFiles.push('chat-history.json');
        }
        
        console.log(`旧数据文件已移动到备份目录: ${movedFiles.join(', ')}`);
      } else {
        console.error('数据迁移失败:', result.error);
      }
    }
  } catch (error) {
    console.error('数据迁移检查失败:', error);
  }
}

let mainWindow;
let tray = null;
let isAlwaysOnTop = false;
let quickWindow = null;
let quickInputHasMessages = false;
let quickWindowManualSize = false;
let isQuickProgrammaticResize = false;
let quickWindowReadyToShow = false;
let lastQuickWindowBounds = null;
const QUICK_INPUT_SIZE = { width: 560, height: 96 };
const QUICK_INPUT_EXPANDED_HEIGHT = 460;
const TOOLBOX_HTTP_PORT = 17890;
const TOOLBOX_HTTP_HOST = '0.0.0.0';
const TOOLBOX_HTTP_MAX_BYTES = 15 * 1024 * 1024;
let toolboxHttpServer = null;
let toolboxHttpStatus = {
  running: false,
  host: TOOLBOX_HTTP_HOST,
  port: TOOLBOX_HTTP_PORT,
  lastError: ''
};
const sshSessions = new Map();
const cmdSessions = new Map();
const pendingMfaChallenges = new Map();

function broadcastTodosChanged() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('todos-changed');
  }
  if (quickWindow && !quickWindow.isDestroyed()) {
    quickWindow.webContents.send('todos-changed');
  }
}

function broadcastToolboxHttpStatus() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('toolbox-http-status', { ...toolboxHttpStatus });
  }
}

function broadcastSystemScreenLocked() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('system-screen-locked');
  }
}

function broadcastSshSessionEvent(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('ssh-session-event', payload);
  }
}

let mcpServer = null;

function getMcpServerSettings() {
  const defaults = {
    enabled: true,
    host: DEFAULT_MCP_HOST,
    port: DEFAULT_MCP_PORT
  };
  try {
    if (!db) return defaults;
    const raw = db.getSetting('mcp_server_settings');
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    const port = Number.parseInt(parsed?.port, 10);
    return {
      enabled: parsed?.enabled !== false,
      host: String(parsed?.host || DEFAULT_MCP_HOST).trim() || DEFAULT_MCP_HOST,
      port: Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : DEFAULT_MCP_PORT
    };
  } catch (error) {
    return defaults;
  }
}

function saveMcpServerSettings(nextSettings = {}) {
  const current = getMcpServerSettings();
  const port = Number.parseInt(nextSettings.port ?? current.port, 10);
  const merged = {
    enabled: nextSettings.enabled !== undefined ? Boolean(nextSettings.enabled) : current.enabled,
    host: String(nextSettings.host || current.host || DEFAULT_MCP_HOST).trim() || DEFAULT_MCP_HOST,
    port: Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : current.port
  };
  if (db) {
    db.setSetting('mcp_server_settings', JSON.stringify(merged));
  }
  return merged;
}

function ensureAccessibleMcpStdioScript() {
  const bundledPath = path.join(__dirname, 'mcp-stdio.js');
  if (!app.isPackaged && !__dirname.includes('.asar')) {
    return bundledPath;
  }

  try {
    const targetPath = path.join(app.getPath('userData'), 'mcp-stdio.js');
    const content = fs.readFileSync(bundledPath, 'utf8');
    const existing = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf8') : '';
    if (existing !== content) {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, content, 'utf8');
    }
    return targetPath;
  } catch (error) {
    console.error('同步 mcp-stdio.js 失败:', error);
    return bundledPath;
  }
}

function broadcastMcpStatus(statusPayload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    const settings = getMcpServerSettings();
    mainWindow.webContents.send('mcp-status-changed', {
      enabled: settings.enabled,
      ...(statusPayload || (mcpServer ? mcpServer.getStatus() : {}))
    });
  }
}

function notifyMcpUiAction(payload = {}) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('mcp-ui-event', {
      timestamp: Date.now(),
      page: 'ssh',
      ...payload
    });
  }
}

const MCP_MAX_EXEC_LOGS = 100;
const MCP_MAX_SINGLE_LOG_CHARS = 65536;
const mcpExecutionLogs = [];

function broadcastMcpExecEvent(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('mcp-exec-event', payload);
  }
}

function createMcpExecLog(init = {}) {
  const entry = {
    id: `mcp_exec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    toolName: String(init.toolName || ''),
    kind: String(init.kind || 'command'),
    title: String(init.title || ''),
    command: String(init.command || ''),
    cwd: String(init.cwd || ''),
    target: String(init.target || ''),
    sessionId: String(init.sessionId || ''),
    status: init.status || 'running',
    exitCode: init.exitCode !== undefined ? init.exitCode : null,
    durationMs: init.durationMs !== undefined ? init.durationMs : null,
    output: String(init.output || ''),
    startedAt: new Date().toISOString()
  };

  mcpExecutionLogs.push(entry);
  if (mcpExecutionLogs.length > MCP_MAX_EXEC_LOGS) {
    mcpExecutionLogs.splice(0, mcpExecutionLogs.length - MCP_MAX_EXEC_LOGS);
  }

  broadcastMcpExecEvent({
    type: 'start',
    entry: { ...entry }
  });
  return entry;
}

function appendMcpExecLogOutput(logId, chunk) {
  const text = String(chunk || '');
  if (!logId || !text) return;
  const entry = mcpExecutionLogs.find(item => item.id === logId);
  if (!entry) return;

  if (entry.output.length < MCP_MAX_SINGLE_LOG_CHARS) {
    const remaining = MCP_MAX_SINGLE_LOG_CHARS - entry.output.length;
    const slice = text.slice(0, remaining);
    entry.output += slice;
    broadcastMcpExecEvent({
      type: 'output',
      id: logId,
      chunk: slice
    });
  }
}

function finishMcpExecLog(logId, patch = {}) {
  if (!logId) return;
  const entry = mcpExecutionLogs.find(item => item.id === logId);
  if (!entry) return;

  if (patch.status) entry.status = patch.status;
  if (patch.exitCode !== undefined) entry.exitCode = patch.exitCode;
  if (patch.durationMs !== undefined) entry.durationMs = patch.durationMs;
  if (patch.target) entry.target = patch.target;
  if (patch.cwd) entry.cwd = patch.cwd;
  if (patch.output !== undefined) entry.output = String(patch.output);

  broadcastMcpExecEvent({
    type: 'finish',
    id: logId,
    patch: {
      status: entry.status,
      exitCode: entry.exitCode,
      durationMs: entry.durationMs,
      target: entry.target,
      cwd: entry.cwd,
      output: patch.output !== undefined ? entry.output : undefined
    }
  });
}

function clearMcpExecLogs() {
  mcpExecutionLogs.length = 0;
  broadcastMcpExecEvent({ type: 'clear' });
}

function sanitizeSshConnectionForMcp(connection, groupName = '') {
  if (!connection) return null;
  return {
    id: connection.id,
    name: connection.name,
    groupName: groupName || '',
    connectionType: connection.connectionType || 'direct',
    bastionType: connection.bastionType || 'gateshell',
    bastionId: connection.bastionId || '',
    assetName: connection.assetName || '',
    host: connection.host,
    port: connection.port,
    username: connection.username,
    hasPassword: Boolean(connection.password),
    hasTotpSecret: Boolean(connection.totpSecret),
    assetUsername: connection.assetUsername || '',
    hasAssetPassword: Boolean(connection.assetPassword),
    hasPrivateKey: Boolean(connection.privateKeyPath),
    privateKeyPath: connection.privateKeyPath || '',
    proxyType: connection.proxyType || 'none',
    proxyHost: connection.proxyHost || '',
    proxyPort: connection.proxyPort || 1080,
    proxyUsername: connection.proxyUsername || '',
    remoteCommand: connection.remoteCommand || '',
    note: connection.note || '',
    lastConnectedAt: connection.last_connected_at || connection.lastConnectedAt || '',
    createdAt: connection.created_at || connection.createdAt || '',
    updatedAt: connection.updated_at || connection.updatedAt || ''
  };
}

function findSavedSshConnectionForMcp(criteria = {}) {
  if (!db) {
    throw new Error('数据库未初始化');
  }

  const allConnections = db.getSshConnections().map(normalizeSshConnectionForRenderer).filter(Boolean);
  const connectionId = String(criteria.connectionId || criteria.id || '').trim();
  if (connectionId) {
    return allConnections.find(item => String(item.id) === connectionId) || null;
  }

  const query = String(criteria.query || criteria.assetName || '').trim().toLowerCase();
  if (!query) {
    return null;
  }

  const exactMatch = allConnections.find((item) => {
    const name = String(item.name || '').trim().toLowerCase();
    const assetName = String(item.assetName || '').trim().toLowerCase();
    const host = String(item.host || '').trim().toLowerCase();
    const userHost = item.username ? `${String(item.username).toLowerCase()}@${host}` : host;
    const userHostPort = `${userHost}:${item.port || 22}`;
    return String(item.id).toLowerCase() === query ||
      name === query ||
      (assetName && assetName === query) ||
      host === query ||
      userHost === query ||
      userHostPort === query;
  });
  if (exactMatch) {
    return exactMatch;
  }

  return allConnections.find((item) => {
    const name = String(item.name || '').trim().toLowerCase();
    const assetName = String(item.assetName || '').trim().toLowerCase();
    const host = String(item.host || '').trim().toLowerCase();
    const userHost = item.username ? `${String(item.username).toLowerCase()}@${host}` : host;
    return name.includes(query) ||
      (assetName && assetName.includes(query)) ||
      host.includes(query) ||
      userHost.includes(query);
  }) || null;
}

function findOrCreateSshGroupByName(groupName) {
  const trimmed = String(groupName || '').trim();
  if (!trimmed) return null;

  const groups = getSshGroups();
  const existing = groups.find(item => item.name.toLowerCase() === trimmed.toLowerCase());
  if (existing) {
    return existing;
  }

  const created = {
    id: `grp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: trimmed,
    order: groups.length
  };
  saveSshGroups([...groups, created]);
  return created;
}

async function mcpListSshConnections(args = {}) {
  if (!db) {
    throw new Error('数据库未初始化');
  }

  if (args.focusUi !== false) {
    notifyMcpUiAction({
      action: 'focus',
      toolName: 'ssh_list_connections',
      summary: 'MCP 正在查看 SSH 连接列表'
    });
  }

  const groups = getSshGroups();
  const groupNameById = {};
  groups.forEach((group) => {
    groupNameById[group.id] = group.name;
  });
  const groupMap = getSshConnectionGroupMap();
  const query = String(args.query || '').trim().toLowerCase();
  const filterGroup = String(args.groupName || '').trim().toLowerCase();

  const connections = db.getSshConnections()
    .map(normalizeSshConnectionForRenderer)
    .filter(Boolean)
    .map((conn) => sanitizeSshConnectionForMcp(conn, groupNameById[groupMap[conn.id]] || ''))
    .filter((conn) => {
      if (filterGroup && conn.groupName.toLowerCase() !== filterGroup) {
        return false;
      }
      if (!query) return true;
      return conn.name.toLowerCase().includes(query) ||
        conn.assetName.toLowerCase().includes(query) ||
        conn.host.toLowerCase().includes(query) ||
        conn.username.toLowerCase().includes(query) ||
        conn.groupName.toLowerCase().includes(query);
    });

  return {
    total: connections.length,
    groups: groups.map(g => ({ id: g.id, name: g.name })),
    connections,
    activeSessions: getActiveSshSessionsForRenderer()
  };
}

async function mcpSaveSshConnection(args = {}) {
  if (!db) {
    throw new Error('数据库未初始化');
  }

  const targetId = String(args.id || '').trim();
  const existing = targetId
    ? normalizeSshConnectionForRenderer(db.getSshConnection(targetId))
    : null;
  const isUpdate = Boolean(existing);
  const now = new Date().toISOString();

  const mergedPayload = normalizeSshConnectionPayload({
    ...(existing || {}),
    ...args,
    id: existing ? existing.id : (targetId || `ssh_conn_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
    password: args.password !== undefined ? args.password : (existing?.password || ''),
    totpSecret: args.totpSecret !== undefined ? args.totpSecret : (existing?.totpSecret || ''),
    assetUsername: args.assetUsername !== undefined ? args.assetUsername : (existing?.assetUsername || ''),
    assetPassword: args.assetPassword !== undefined ? args.assetPassword : (existing?.assetPassword || '')
  });

  const connectionId = mergedPayload.id;
  if (isUpdate) {
    db.updateSshConnection(connectionId, normalizeSshConnectionForStorage({
      ...mergedPayload,
      updated_at: now
    }));
  } else {
    db.addSshConnection(normalizeSshConnectionForStorage({
      ...mergedPayload,
      id: connectionId,
      created_at: now,
      updated_at: now
    }));
  }

  let assignedGroupName = '';
  if (args.groupName !== undefined) {
    const groupMap = getSshConnectionGroupMap();
    const trimmedGroup = String(args.groupName || '').trim();
    if (trimmedGroup) {
      const group = findOrCreateSshGroupByName(trimmedGroup);
      if (group) {
        groupMap[connectionId] = group.id;
        assignedGroupName = group.name;
      }
    } else {
      delete groupMap[connectionId];
    }
    saveSshConnectionGroupMap(groupMap);
  } else {
    const groupMap = getSshConnectionGroupMap();
    const groupId = groupMap[connectionId];
    if (groupId) {
      const group = getSshGroups().find(g => g.id === groupId);
      assignedGroupName = group ? group.name : '';
    }
  }

  const savedRecord = normalizeSshConnectionForRenderer(db.getSshConnection(connectionId));
  notifyMcpUiAction({
    action: 'connections-changed',
    toolName: 'ssh_save_connection',
    selectedConnectionId: connectionId,
    summary: `MCP 已${isUpdate ? '更新' : '新建'} SSH 连接：${mergedPayload.name}`
  });

  let sessionResult = null;
  if (args.connectNow) {
    sessionResult = await mcpConnectSshSession({
      connectionId,
      reuseExisting: true
    });
  }

  return {
    updated: isUpdate,
    connection: sanitizeSshConnectionForMcp(savedRecord || mergedPayload, assignedGroupName),
    session: sessionResult
  };
}

async function mcpDeleteSshConnection(args = {}) {
  if (!db) {
    throw new Error('数据库未初始化');
  }

  const target = findSavedSshConnectionForMcp(args);
  if (!target) {
    throw new Error('未找到要删除的 SSH 连接，请提供有效的 connectionId 或 query');
  }

  for (const [sessionId, session] of sshSessions.entries()) {
    if (session && !session.closed && session.connectionId === target.id) {
      try { session.stream?.end('exit\n'); } catch (e) {}
      try { session.client?.end(); } catch (e) {}
      finalizeSshSession(sessionId, { reason: 'connection-deleted' });
    }
  }

  db.deleteSshConnection(target.id);
  const groupMap = getSshConnectionGroupMap();
  if (groupMap[target.id]) {
    delete groupMap[target.id];
    saveSshConnectionGroupMap(groupMap);
  }

  notifyMcpUiAction({
    action: 'connections-changed',
    toolName: 'ssh_delete_connection',
    deletedConnectionId: target.id,
    summary: `MCP 已删除 SSH 连接：${target.name}`
  });

  return {
    deleted: true,
    id: target.id,
    name: target.name,
    host: target.host
  };
}

async function mcpConnectSshSession(args = {}) {
  let baseConnection = null;

  if (args.connectionId || args.query) {
    baseConnection = findSavedSshConnectionForMcp(args);
    if (!baseConnection && !args.host) {
      throw new Error(`未找到匹配的已保存 SSH 连接 (${args.connectionId || args.query})，可先调用 ssh_list_connections 查看或传入 host 直接连接`);
    }
  }

  let connectionPayload = null;
  if (baseConnection) {
    connectionPayload = {
      ...baseConnection,
      host: args.host || baseConnection.host,
      port: args.port || baseConnection.port || 22,
      username: args.username || baseConnection.username,
      password: args.password !== undefined ? args.password : baseConnection.password,
      privateKeyPath: args.privateKeyPath || baseConnection.privateKeyPath,
      name: args.name || baseConnection.name
    };
  } else if (args.host) {
    connectionPayload = {
      id: '',
      name: String(args.name || args.host).trim(),
      host: String(args.host).trim(),
      port: Number.parseInt(args.port, 10) || 22,
      username: String(args.username || os.userInfo().username).trim(),
      password: args.password || '',
      privateKeyPath: args.privateKeyPath || '',
      proxyType: 'none'
    };

    if (args.save) {
      const saveResult = await mcpSaveSshConnection({
        ...connectionPayload,
        connectNow: false
      });
      connectionPayload.id = saveResult.connection?.id || '';
    }
  } else {
    throw new Error('请提供 connectionId、query（名称/主机匹配）或直接传入 host 建立连接');
  }

  const reuseExisting = args.reuseExisting !== false;
  const resolvedBastion = resolveBastionConnectionProfile(connectionPayload);

  if (resolvedBastion.isBastion && reuseExisting && resolvedBastion.bastion?.id) {
    const reusableBastion = findReusableBastionSession(resolvedBastion.bastion.id);
    if (reusableBastion) {
      let switched = null;
      if (resolvedBastion.initialAsset) {
        switched = switchBastionSessionAsset(reusableBastion.id, resolvedBastion.initialAsset);
      }

      notifyMcpUiAction({
        page: 'bastion',
        action: 'session-activated',
        toolName: 'ssh_connect',
        sessionId: reusableBastion.id,
        selectedConnectionId: connectionPayload.id || reusableBastion.connectionId || '',
        summary: resolvedBastion.initialAsset
          ? `MCP 复用堡垒机会话并切换资产：${resolvedBastion.initialAsset.name || resolvedBastion.initialAsset.assetName}`
          : `MCP 复用堡垒机会话：${reusableBastion.title}`
      });

      return {
        reused: true,
        isBastion: true,
        sessionId: reusableBastion.id,
        connectionId: reusableBastion.connectionId || '',
        bastionConnectionId: reusableBastion.bastionConnectionId || '',
        bastionState: reusableBastion.bastionState || '',
        currentAsset: reusableBastion.currentAsset || null,
        switched,
        title: reusableBastion.title,
        target: reusableBastion.target
      };
    }
  }

  if (reuseExisting && !resolvedBastion.isBastion) {
    for (const session of sshSessions.values()) {
      if (!session || session.closed) continue;
      if (session.status !== 'connected' && session.status !== 'connecting') continue;

      const matchedById = connectionPayload.id && session.connectionId === connectionPayload.id;
      const matchedByEndpoint = !connectionPayload.id &&
        session.profile?.host === connectionPayload.host &&
        Number(session.profile?.port || 22) === Number(connectionPayload.port || 22) &&
        String(session.profile?.username || '') === String(connectionPayload.username || '');

      if (matchedById || matchedByEndpoint) {
        notifyMcpUiAction({
          action: 'session-activated',
          toolName: 'ssh_connect',
          sessionId: session.id,
          selectedConnectionId: session.connectionId || connectionPayload.id || '',
          summary: `MCP 切换到 SSH 会话：${session.title}`
        });

        if (session.status === 'connecting' && session.readyPromise) {
          await session.readyPromise;
        }

        return {
          reused: true,
          sessionId: session.id,
          connectionId: session.connectionId || '',
          title: session.title,
          target: session.target,
          homeDir: session.homeDir || '',
          currentDir: session.remoteUploadDir || session.terminalCwd || session.homeDir || ''
        };
      }
    }
  }

  const created = await createEmbeddedSshSession(connectionPayload, {
    waitForReady: false,
    forceNew: !reuseExisting
  });
  const liveSession = sshSessions.get(created.sessionId);

  notifyMcpUiAction({
    page: resolvedBastion.isBastion ? 'bastion' : 'ssh',
    action: 'session-opened',
    toolName: 'ssh_connect',
    sessionId: created.sessionId,
    selectedConnectionId: created.connectionId || '',
    summary: `MCP 正在连接服务器：${created.title} (${created.target})`
  });

  if (liveSession?.readyPromise) {
    if (resolvedBastion.isBastion && liveSession.waitingSmsPromise) {
      const outcome = await Promise.race([
        liveSession.readyPromise.then(() => ({ ready: true })),
        liveSession.waitingSmsPromise.then(() => ({ waitingSms: true }))
      ]);
      if (outcome?.waitingSms) {
        return {
          reused: false,
          isBastion: true,
          waitingSms: true,
          sessionId: created.sessionId,
          connectionId: created.connectionId || '',
          bastionConnectionId: created.bastionConnectionId || '',
          bastionState: 'waiting-sms',
          title: created.title,
          target: created.target,
          message: '堡垒机已完成密码与 TOTP 认证，正在等待短信验证码 (SMS)。TodoX 界面已弹出输入框，请提示用户输入收到的短信验证码；验证通过进入 GateShell 后可继续复用此 sessionId。'
        };
      }
    } else {
      await liveSession.readyPromise;
    }
  }

  const readySession = sshSessions.get(created.sessionId);
  return {
    reused: Boolean(created.reused),
    isBastion: Boolean(readySession?.isBastion),
    bastionConnectionId: readySession?.bastionConnectionId || '',
    bastionState: readySession?.bastionState || '',
    currentAsset: readySession?.currentAsset || null,
    sessionId: created.sessionId,
    connectionId: created.connectionId || '',
    title: created.title,
    target: created.target,
    homeDir: readySession?.homeDir || '',
    currentDir: readySession?.remoteUploadDir || readySession?.terminalCwd || readySession?.homeDir || ''
  };
}

async function resolveMcpTargetSshSession(args = {}) {
  const explicitSessionId = String(args.sessionId || '').trim();
  if (explicitSessionId) {
    const session = findLiveSessionById(explicitSessionId);
    if (!session || session.closed) {
      throw new Error(`SSH 会话 ${explicitSessionId} 不存在或已断开，请调用 ssh_list_sessions 或 ssh_connect`);
    }
    if (session.status === 'connecting' && session.readyPromise) {
      if (session.bastionState === 'waiting-sms') {
        throw new Error(`堡垒机会话 ${explicitSessionId} 正在等待用户在 TodoX 中输入短信验证码 (SMS)`);
      }
      await session.readyPromise;
    }
    return session;
  }

  if (args.connectionId || args.query) {
    const connected = await mcpConnectSshSession({
      connectionId: args.connectionId,
      query: args.query,
      reuseExisting: true
    });
    if (connected.waitingSms) {
      throw new Error(connected.message || '堡垒机正在等待用户输入短信验证码 (SMS)');
    }
    const session = findLiveSessionById(connected.sessionId);
    if (!session || session.closed) {
      throw new Error('建立 SSH 会话失败');
    }
    return session;
  }

  const activeList = [
    ...Array.from(sshSessions.values()).filter(s => s && !s.closed && s.status === 'connected'),
    ...Array.from(cmdSessions.values()).filter(s => s && !s.closed && s.kind === 'native-ssh')
  ];
  if (activeList.length === 1) {
    return activeList[0];
  }
  if (activeList.length > 1) {
    const summary = activeList.map(s => `${s.id} (${s.title}: ${s.target})`).join(', ');
    throw new Error(`当前存在多个已连接的 SSH 会话，请明确传入 sessionId 或 query: ${summary}`);
  }

  throw new Error('当前没有已连接的 SSH 会话，请先调用 ssh_connect 或传入 query / connectionId');
}

async function mcpListSshSessions() {
  notifyMcpUiAction({
    action: 'focus',
    toolName: 'ssh_list_sessions',
    summary: 'MCP 正在查看已打开的 SSH 终端会话'
  });
  return {
    sessions: getActiveSshSessionsForRenderer()
  };
}

async function mcpDisconnectSshSession(args = {}) {
  const sessionId = String(args.sessionId || '').trim();
  if (!sessionId) {
    throw new Error('请提供要断开的 sessionId');
  }

  const session = findLiveSessionById(sessionId);
  if (!session || session.closed) {
    return { disconnected: true, sessionId, message: '会话已处于关闭状态' };
  }

  if (session.kind === 'native-ssh') {
    try { session.pty?.kill(); } catch (e) {}
    finalizeCmdSession(sessionId, { reason: 'mcp-disconnect' });
  } else {
    try { session.stream?.end('exit\n'); } catch (e) {}
    try { session.client?.end(); } catch (e) {}
    finalizeSshSession(sessionId, { reason: 'mcp-disconnect' });
  }

  notifyMcpUiAction({
    action: 'session-closed',
    toolName: 'ssh_disconnect',
    sessionId,
    summary: `MCP 已断开 SSH 会话：${session.title}`
  });

  return {
    disconnected: true,
    sessionId,
    title: session.title,
    target: session.target
  };
}

async function mcpExecSshCommand(args = {}) {
  const session = await resolveMcpTargetSshSession(args);
  if (session.isBastion || !session.client) {
    throw new Error('当前会话为交互式堡垒机或原生终端会话，不支持独立 SSH exec 通道；请使用 ssh_terminal_input 与 ssh_terminal_read 在终端中交互执行（切换目标资产请调用 ssh_bastion_switch_asset）');
  }
  const command = String(args.command || '').trim();
  if (!command) {
    throw new Error('command 不能为空');
  }

  const effectiveCwd = String(args.cwd || '').trim() || session.terminalCwd || session.homeDir || '';

  notifyMcpUiAction({
    action: 'session-activated',
    toolName: 'ssh_exec_command',
    sessionId: session.id,
    selectedConnectionId: session.connectionId || '',
    summary: `MCP 执行命令：${command.slice(0, 60)}`
  });

  const logEntry = createMcpExecLog({
    toolName: 'ssh_exec_command',
    kind: 'command',
    title: command,
    command,
    cwd: effectiveCwd,
    target: session.target,
    sessionId: session.id
  });

  try {
    const execResult = await execSshSessionCommand(session.id, {
      command,
      cwd: args.cwd || '',
      timeoutMs: args.timeoutMs,
      echoToTerminal: false,
      onOutputChunk: (text) => {
        appendMcpExecLogOutput(logEntry.id, text);
      }
    });

    finishMcpExecLog(logEntry.id, {
      status: execResult.exitCode === 0 && !execResult.timedOut ? 'success' : 'error',
      exitCode: execResult.exitCode,
      durationMs: execResult.durationMs
    });

    return {
      sessionId: session.id,
      title: session.title,
      target: session.target,
      cwd: effectiveCwd,
      command,
      ...execResult
    };
  } catch (error) {
    finishMcpExecLog(logEntry.id, {
      status: 'error',
      exitCode: -1,
      output: `${logEntry.output ? `${logEntry.output}\n` : ''}执行失败: ${error.message}`
    });
    throw error;
  }
}

async function mcpTerminalInput(args = {}) {
  const session = await resolveMcpTargetSshSession(args);
  const isNative = session.kind === 'native-ssh';
  if (!isNative && !session.stream) {
    throw new Error('当前 SSH 会话的交互式终端流尚未就绪');
  }
  if (isNative && !session.pty) {
    throw new Error('当前原生 SSH 终端尚未就绪');
  }

  const rawInput = String(args.input ?? '');
  if (!rawInput) {
    throw new Error('input 不能为空');
  }

  const appendNewline = args.appendNewline !== false;
  const waitMs = Math.min(Math.max(Number(args.waitMs) || 1000, 100), 15000);

  notifyMcpUiAction({
    page: session.isBastion ? 'bastion' : 'ssh',
    action: 'session-activated',
    toolName: 'ssh_terminal_input',
    sessionId: session.id,
    selectedConnectionId: session.connectionId || '',
    summary: `MCP 向终端输入：${rawInput.trim().slice(0, 48)}`
  });

  let captured = '';
  const payload = appendNewline ? `${rawInput}\r` : rawInput;
  if (isNative) {
    const startOffset = String(session.recentOutput || '').length;
    session.pty.write(payload);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    const current = String(session.recentOutput || '');
    captured = current.length >= startOffset ? current.slice(startOffset) : current;
  } else {
    const onData = (chunk) => {
      captured += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
    };
    session.stream.on('data', onData);
    try {
      session.stream.write(payload);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    } finally {
      session.stream.removeListener('data', onData);
    }
  }




  return {
    sessionId: session.id,
    title: session.title,
    target: session.target,
    isBastion: Boolean(session.isBastion),
    bastionState: session.bastionState || '',
    currentAsset: session.currentAsset || null,
    terminalCwd: session.terminalCwd || session.homeDir || '',
    output: stripAnsiCodes(captured)
  };
}

async function mcpSwitchBastionAsset(args = {}) {
  const session = await resolveMcpTargetSshSession({
    sessionId: args.sessionId
  });
  if (!session.isBastion || !session.bastionAutomator) {
    throw new Error(`会话 ${session.id} 不是堡垒机会话`);
  }

  if (args.returnToMenu) {
    const result = returnBastionSessionToMenu(session.id);
    notifyMcpUiAction({
      page: 'bastion',
      action: 'session-activated',
      toolName: 'ssh_bastion_switch_asset',
      sessionId: session.id,
      selectedConnectionId: session.bastionConnectionId || '',
      summary: 'MCP 正在退回 GateShell 菜单'
    });
    return {
      ...result,
      returnedToMenu: true
    };
  }

  let assetConnection = null;
  if (args.connectionId || args.query) {
    assetConnection = findSavedSshConnectionForMcp({
      connectionId: args.connectionId,
      query: args.query
    });
  }
  if (!assetConnection && args.assetName) {
    assetConnection = findSavedSshConnectionForMcp({ assetName: args.assetName }) || {
      name: String(args.assetName).trim(),
      assetName: String(args.assetName).trim(),
      host: String(args.host || args.assetName).trim(),
      port: Number.parseInt(args.port, 10) || 22,
      username: String(args.username || 'root').trim(),
      connectionType: 'bastion-asset',
      bastionId: session.bastionConnectionId || ''
    };
  }
  if (!assetConnection || !assetConnection.assetName) {
    throw new Error('请提供已保存的资产 connectionId / query，或直接传入 assetName');
  }

  const switched = switchBastionSessionAsset(session.id, assetConnection, {
    autoExitCurrent: args.autoExitCurrent !== false
  });
  notifyMcpUiAction({
    page: 'bastion',
    action: 'session-activated',
    toolName: 'ssh_bastion_switch_asset',
    sessionId: session.id,
    selectedConnectionId: assetConnection.id || session.bastionConnectionId || '',
    summary: `MCP 切换堡垒机资产：${assetConnection.name || assetConnection.assetName}`
  });

  const waitMs = Math.min(Math.max(Number(args.waitMs) || 1800, 0), 10000);
  if (waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }

  return {
    ...switched,
    bastionState: session.bastionState || '',
    currentAsset: session.currentAsset || null
  };
}

async function mcpTerminalRead(args = {}) {
  const session = await resolveMcpTargetSshSession(args);
  const maxLines = Math.min(Math.max(Number.parseInt(args.maxLines, 10) || 80, 5), 500);

  notifyMcpUiAction({
    page: session.isBastion ? 'bastion' : 'ssh',
    action: 'session-activated',
    toolName: 'ssh_terminal_read',
    sessionId: session.id,
    selectedConnectionId: session.connectionId || '',
    summary: `MCP 读取终端输出：${session.title}`
  });

  const cleanText = stripAnsiCodes(session.recentOutput || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = cleanText.split('\n');
  const tailLines = lines.slice(Math.max(0, lines.length - maxLines)).join('\n');

  return {
    sessionId: session.id,
    title: session.title,
    target: session.target,
    isBastion: Boolean(session.isBastion),
    bastionState: session.bastionState || '',
    currentAsset: session.currentAsset || null,
    terminalCwd: session.terminalCwd || session.homeDir || '',
    lineCount: Math.min(lines.length, maxLines),
    content: tailLines
  };
}

async function mcpUploadSshFile(args = {}) {
  const session = await resolveMcpTargetSshSession(args);
  const localPath = String(args.localPath || '').trim();
  if (!localPath) {
    throw new Error('localPath 不能为空');
  }

  const remotePath = String(args.remotePath || '').trim();
  const overwrite = args.overwrite !== false;
  const backupExisting = Boolean(args.backupExisting);
  const createDirs = args.createDirs !== false;
  const startedAt = Date.now();

  notifyMcpUiAction({
    action: 'session-activated',
    toolName: 'ssh_upload_file',
    sessionId: session.id,
    selectedConnectionId: session.connectionId || '',
    summary: `MCP 上传文件：${path.basename(localPath)} -> ${remotePath || '当前目录'}`,
    page: session.isBastion ? 'bastion' : 'ssh'
  });

  const logEntry = createMcpExecLog({
    toolName: 'ssh_upload_file',
    kind: 'upload',
    title: `上传 ${path.basename(localPath)} -> ${remotePath || session.remoteUploadDir || session.terminalCwd || session.homeDir || '~'}`,
    command: `SFTP PUT ${localPath} -> ${remotePath || '当前目录'}`,
    cwd: session.remoteUploadDir || session.terminalCwd || session.homeDir || '',
    target: session.target,
    sessionId: session.id,
    output: `正在上传本地文件: ${localPath}\n`
  });

  try {
    const uploadBatch = await (session.isBastion ? queueBastionSessionUploads : queueSshSessionUploads)(session.id, [localPath], {
      remotePath,
      overwrite,
      backupExisting,
      createDirs,
      mode: args.mode,
      source: 'mcp',
      waitForCompletion: true
    });

    const itemResult = uploadBatch?.results?.[0];
    if (!itemResult || !itemResult.success) {
      throw new Error(itemResult?.error || '文件上传失败');
    }

    const summaryLines = [
      `本地文件: ${itemResult.localPath}`,
      `远程路径: ${itemResult.remotePath}`,
      `文件大小: ${itemResult.totalBytes} bytes`
    ];
    if (itemResult.backupPath) {
      summaryLines.push(`旧文件已备份至: ${itemResult.backupPath}`);
    }

    finishMcpExecLog(logEntry.id, {
      status: 'success',
      exitCode: 0,
      durationMs: Date.now() - startedAt,
      output: summaryLines.join('\n')
    });

    return {
      sessionId: session.id,
      title: session.title,
      target: session.target,
      ...itemResult
    };
  } catch (error) {
    finishMcpExecLog(logEntry.id, {
      status: 'error',
      exitCode: 1,
      durationMs: Date.now() - startedAt,
      output: `上传失败: ${error.message}`
    });
    throw error;
  }
}

async function mcpListSshFiles(args = {}) {
  const session = await resolveMcpTargetSshSession(args);
  const remotePath = String(args.remotePath || '').trim();

  notifyMcpUiAction({
    action: 'session-activated',
    toolName: 'ssh_list_files',
    sessionId: session.id,
    selectedConnectionId: session.connectionId || '',
    summary: `MCP 浏览远程目录：${remotePath || '当前目录'}`
  });

  const result = await listSshSessionFiles(session.id, remotePath);
  return {
    sessionId: session.id,
    title: session.title,
    target: session.target,
    ...result
  };
}

async function mcpDownloadSshFile(args = {}) {
  const session = await resolveMcpTargetSshSession(args);
  const remotePath = String(args.remotePath || '').trim();
  const localPath = String(args.localPath || '').trim();
  if (!remotePath || !localPath) {
    throw new Error('remotePath 和 localPath 均不能为空');
  }

  const startedAt = Date.now();
  notifyMcpUiAction({
    action: 'session-activated',
    toolName: 'ssh_download_file',
    sessionId: session.id,
    selectedConnectionId: session.connectionId || '',
    summary: `MCP 下载文件：${remotePath}`
  });

  const logEntry = createMcpExecLog({
    toolName: 'ssh_download_file',
    kind: 'download',
    title: `下载 ${path.posix.basename(remotePath)} -> ${localPath}`,
    command: `SFTP GET ${remotePath} -> ${localPath}`,
    target: session.target,
    sessionId: session.id,
    output: `正在下载远程文件: ${remotePath}\n`
  });

  try {
    const resolved = await resolveSshDownloadRequest(session.id, remotePath);
    const downloadResult = await queueSshSessionDownload(
      session.id,
      {
        downloadId: generateSshDownloadId(),
        remotePath: resolved.remotePath,
        localPath,
        fileName: resolved.fileName,
        source: 'mcp'
      },
      { waitForCompletion: true }
    );

    if (!downloadResult || !downloadResult.success) {
      throw new Error(downloadResult?.error || '下载文件失败');
    }

    finishMcpExecLog(logEntry.id, {
      status: 'success',
      exitCode: 0,
      durationMs: Date.now() - startedAt,
      output: `远程文件: ${downloadResult.remotePath}\n保存位置: ${downloadResult.localPath}\n文件大小: ${downloadResult.totalBytes} bytes`
    });

    return {
      sessionId: session.id,
      title: session.title,
      target: session.target,
      ...downloadResult
    };
  } catch (error) {
    finishMcpExecLog(logEntry.id, {
      status: 'error',
      exitCode: 1,
      durationMs: Date.now() - startedAt,
      output: `下载失败: ${error.message}`
    });
    throw error;
  }
}

function getOrCreateMcpServerInstance() {
  if (mcpServer) return mcpServer;

  mcpServer = createTodoXMcpServer({
    getAppVersion: () => app.getVersion(),
    getStdioScriptPath: () => ensureAccessibleMcpStdioScript(),
    onStatusChange: (status) => broadcastMcpStatus(status),
    listConnections: mcpListSshConnections,
    saveConnection: mcpSaveSshConnection,
    deleteConnection: mcpDeleteSshConnection,
    connectSession: mcpConnectSshSession,
    listSessions: mcpListSshSessions,
    disconnectSession: mcpDisconnectSshSession,
    execCommand: mcpExecSshCommand,
    terminalInput: mcpTerminalInput,
    terminalRead: mcpTerminalRead,
    switchBastionAsset: mcpSwitchBastionAsset,
    uploadFile: mcpUploadSshFile,
    listFiles: mcpListSshFiles,
    downloadFile: mcpDownloadSshFile
  });

  return mcpServer;
}

async function initMcpServerOnStartup() {
  try {
    ensureAccessibleMcpStdioScript();
    const settings = getMcpServerSettings();
    const instance = getOrCreateMcpServerInstance();
    if (settings.enabled) {
      const result = await instance.start({
        host: settings.host,
        port: settings.port
      });
      if (result.success) {
        console.log(`TodoX 本地 MCP 服务已启动: ${result.httpUrl}`);
      } else {
        console.warn(`TodoX 本地 MCP 服务启动失败: ${result.error}`);
      }
    }
  } catch (error) {
    console.error('初始化 TodoX MCP 服务失败:', error);
  }
}

function generateSshSessionId() {
  return `ssh_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function generateSshUploadId() {
  return `upload_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function generateSshDownloadId() {
  return `download_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function parseMimeFromDataUrl(dataUrl) {
  const match = /^data:([^;]+);base64,/.exec(dataUrl);
  return match ? match[1] : 'image/png';
}

function buildDataUrl(base64, mime = 'image/png') {
  return `data:${mime};base64,${base64}`;
}

function extractDataUrlFromBody(body, contentType) {
  if (!body) return '';
  if (contentType.includes('application/json')) {
    try {
      const payload = JSON.parse(body);
      if (payload && typeof payload.dataUrl === 'string' && payload.dataUrl.startsWith('data:')) {
        return payload.dataUrl;
      }
      if (payload && typeof payload.base64 === 'string') {
        if (payload.base64.startsWith('data:')) {
          return payload.base64;
        }
        return buildDataUrl(payload.base64, payload.mime || 'image/png');
      }
    } catch (error) {
      return '';
    }
    return '';
  }

  const trimmed = body.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:')) {
    return trimmed;
  }
  return buildDataUrl(trimmed, 'image/png');
}

function normalizeSshConnectionPayload(connection = {}, options = {}) {
  const rawType = String(connection.connectionType || connection.connection_type || 'direct').trim().toLowerCase();
  const connectionType = ['direct', 'bastion', 'bastion-asset'].includes(rawType) ? rawType : 'direct';
  const bastionType = String(connection.bastionType || connection.bastion_type || 'gateshell').trim().toLowerCase() || 'gateshell';
  const bastionId = String(connection.bastionId || connection.bastion_id || '').trim();
  const assetName = String(connection.assetName || connection.asset_name || '').trim();
  const totpSecret = connection.totpSecret !== undefined
    ? String(connection.totpSecret ?? '').trim()
    : String(connection.totp_secret ?? '').trim();
  const totpConfig = normalizeTotpConfig(
    connection.totpConfig !== undefined ? connection.totpConfig : connection.totp_config
  );
  const assetUsername = connection.assetUsername !== undefined && connection.assetUsername !== null
    ? String(connection.assetUsername).trim()
    : String(connection.asset_username ?? '').trim();
  const assetPassword = connection.assetPassword !== undefined && connection.assetPassword !== null
    ? String(connection.assetPassword)
    : (connection.asset_password !== undefined && connection.asset_password !== null ? String(connection.asset_password) : '');

  const rawHost = String(connection.host || '').trim();
  const host = rawHost || (connectionType === 'bastion-asset' ? assetName : '');

  const normalized = {
    id: connection.id ? String(connection.id).trim() : '',
    name: String(connection.name || '').trim(),
    host,
    port: Number.parseInt(connection.port, 10) || 22,
    username: String(connection.username || '').trim(),
    proxyType: String(connection.proxyType || connection.proxy_type || 'none').trim() || 'none',
    proxyHost: String(connection.proxyHost || connection.proxy_host || '').trim(),
    proxyPort: Number.parseInt(connection.proxyPort ?? connection.proxy_port, 10) || 1080,
    proxyUsername: String(connection.proxyUsername || connection.proxy_username || '').trim(),
    privateKeyPath: String(connection.privateKeyPath || connection.private_key_path || '').trim(),
    password: connection.password === undefined || connection.password === null ? '' : String(connection.password),
    remoteCommand: String(connection.remoteCommand || connection.remote_command || '').trim(),
    note: String(connection.note || '').trim(),
    connectionType,
    bastionType,
    bastionId,
    assetName,
    totpSecret,
    totpConfig,
    assetUsername,
    assetPassword
  };

  if (options.requireName !== false && !normalized.name) {
    throw new Error('连接名称不能为空');
  }
  if (normalized.connectionType === 'bastion-asset') {
    if (!normalized.bastionId) {
      throw new Error('堡垒机资产必须选择所属堡垒机');
    }
    if (!normalized.assetName) {
      throw new Error('堡垒机资产名 (asset_name) 不能为空');
    }
  } else if (!normalized.host) {
    throw new Error('主机地址不能为空');
  }
  if (!Number.isInteger(normalized.port) || normalized.port < 1 || normalized.port > 65535) {
    throw new Error('端口必须在 1-65535 之间');
  }
  if (normalized.proxyType !== 'none' && normalized.proxyType !== 'socks5') {
    throw new Error('当前仅支持 SOCKS5 代理');
  }
  if (normalized.proxyType === 'socks5') {
    if (!normalized.proxyHost) {
      throw new Error('代理主机不能为空');
    }
    if (!Number.isInteger(normalized.proxyPort) || normalized.proxyPort < 1 || normalized.proxyPort > 65535) {
      throw new Error('代理端口必须在 1-65535 之间');
    }
  }
  if (options.validateKeyPath && normalized.privateKeyPath && !fs.existsSync(normalized.privateKeyPath)) {
    throw new Error('私钥文件不存在');
  }

  return normalized;
}

function buildSshArgs(connection) {
  const args = [];

  if (connection.port && Number(connection.port) !== 22) {
    args.push('-p', String(connection.port));
  }
  if (connection.privateKeyPath) {
    args.push('-i', connection.privateKeyPath);
  }
  if (connection.remoteCommand) {
    args.push('-t');
  }

  args.push(connection.username ? `${connection.username}@${connection.host}` : connection.host);

  if (connection.remoteCommand) {
    args.push(connection.remoteCommand);
  }

  return args;
}

function buildNativeSshArgs(connection) {
  const args = ['-tt'];

  if (connection.connectionType === 'bastion') {
    args.push(
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'PreferredAuthentications=password,keyboard-interactive',
      '-o', 'PubkeyAuthentication=no',
      '-o', 'TCPKeepAlive=yes'
    );
  } else {
    args.push(
      '-o', 'ServerAliveInterval=30',
      '-o', 'ServerAliveCountMax=3'
    );
  }

  if (connection.port && Number(connection.port) !== 22) {
    args.push('-p', String(connection.port));
  }
  if (connection.privateKeyPath && connection.connectionType !== 'bastion') {
    args.push('-i', connection.privateKeyPath);
  }

  args.push(connection.username ? `${connection.username}@${connection.host}` : connection.host);

  if (connection.remoteCommand && connection.connectionType !== 'bastion') {
    args.push(connection.remoteCommand);
  }

  return args;
}

function buildSshExternalUrl(connection) {
  const safeHost = connection.host.includes(':') && !connection.host.startsWith('[')
    ? `[${connection.host}]`
    : connection.host;
  const auth = connection.username ? `${encodeURIComponent(connection.username)}@` : '';
  const port = connection.port ? `:${connection.port}` : '';
  return `ssh://${auth}${safeHost}${port}`;
}

function quotePosixShellArg(value) {
  const stringValue = String(value ?? '');
  if (!stringValue) return "''";
  return "'" + stringValue.replace(/'/g, "'\"'\"'") + "'";
}

function buildSshShellCommand(connection) {
  return ['ssh', ...buildSshArgs(connection)].map(quotePosixShellArg).join(' ');
}

function escapePowerShellSingleQuotedString(value) {
  return String(value ?? '').replace(/'/g, "''");
}

function encodePowerShellCommand(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

function spawnDetachedProcess(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      ...options
    });

    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

async function launchWindowsSshTerminal(connection) {
  const sshArgs = buildSshArgs(connection);
  const title = connection.name || (connection.username ? `${connection.username}@${connection.host}` : connection.host);
  const psArgsLiteral = sshArgs.map(arg => `'${escapePowerShellSingleQuotedString(arg)}'`).join(', ');
  const script = [
    `$Host.UI.RawUI.WindowTitle = '${escapePowerShellSingleQuotedString(`TodoX SSH - ${title}`)}'`,
    `$env:TERM = '${escapePowerShellSingleQuotedString(APP_TERMINAL_TERM)}'`,
    `$sshArgs = @(${psArgsLiteral})`,
    '& ssh.exe @sshArgs'
  ].join('\n');

  await spawnDetachedProcess('powershell.exe', [
    '-NoLogo',
    '-NoProfile',
    '-NoExit',
    '-ExecutionPolicy',
    'Bypass',
    '-EncodedCommand',
    encodePowerShellCommand(script)
  ]);
}

async function launchMacSshTerminal(connection) {
  const shellCommand = `TERM=${quotePosixShellArg(APP_TERMINAL_TERM)} ${buildSshShellCommand(connection)}`;
  const escapedShellCommand = shellCommand
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"');

  await spawnDetachedProcess('osascript', [
    '-e',
    'tell application "Terminal" to activate',
    '-e',
    `tell application "Terminal" to do script "${escapedShellCommand}"`
  ]);
}

async function launchSshSession(connection) {
  if (process.platform === 'win32') {
    await launchWindowsSshTerminal(connection);
    return { method: 'powershell' };
  }

  if (process.platform === 'darwin') {
    await launchMacSshTerminal(connection);
    return { method: 'terminal' };
  }

  const url = buildSshExternalUrl(connection);
  await shell.openExternal(url);
  return { method: 'external-url', url };
}

function generateMfaChallengeId() {
  return `mfa_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function createMfaChallenge(sessionId, payload = {}) {
  const challengeId = generateMfaChallengeId();
  const timeoutMs = Number(payload.timeoutMs) || 180000;
  const kind = payload.kind || 'sms';
  const prompt = String(payload.prompt || '请输入验证码');
  const title = String(payload.title || 'SSH 身份验证');

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const entry = pendingMfaChallenges.get(challengeId);
      if (!entry) return;
      pendingMfaChallenges.delete(challengeId);
      broadcastSshSessionEvent({
        type: 'mfa-dismiss',
        sessionId,
        challengeId,
        reason: 'timeout'
      });
      reject(new Error('验证码输入超时'));
    }, timeoutMs);

    pendingMfaChallenges.set(challengeId, {
      challengeId,
      sessionId,
      kind,
      prompt,
      title,
      mode: payload.mode || 'ssh2',
      createdAt: Date.now(),
      expiresAt: Date.now() + timeoutMs,
      timer,
      resolve,
      reject
    });

    broadcastSshSessionEvent({
      type: 'mfa-prompt',
      sessionId,
      challengeId,
      kind,
      prompt,
      title,
      timeoutMs,
      isRetry: Boolean(payload.isRetry),
      createdAt: Date.now()
    });
  });
}

function submitMfaChallenge(challengeId, code = '', options = {}) {
  const entry = pendingMfaChallenges.get(String(challengeId || ''));
  if (!entry) {
    return { success: false, error: '验证请求已过期或已完成' };
  }

  clearTimeout(entry.timer);
  pendingMfaChallenges.delete(entry.challengeId);

  broadcastSshSessionEvent({
    type: 'mfa-dismiss',
    sessionId: entry.sessionId,
    challengeId: entry.challengeId,
    reason: options.canceled ? 'canceled' : 'submitted'
  });

  if (options.canceled) {
    entry.reject(new Error('已取消输入验证码'));
    return { success: true, canceled: true };
  }

  const normalizedCode = String(code ?? '').trim();
  if (entry.mode === 'native') {
    const nativeSession = cmdSessions.get(entry.sessionId);
    if (nativeSession && !nativeSession.closed && nativeSession.pty) {
      nativeSession.pty.write(`${normalizedCode}\r`);
    }
    entry.resolve(normalizedCode);
    return { success: true };
  }

  entry.resolve(normalizedCode);
  return { success: true };
}

function getPendingMfaForSession(sessionId) {
  const id = String(sessionId || '');
  if (!id) return null;
  for (const entry of pendingMfaChallenges.values()) {
    if (entry.sessionId === id) {
      return {
        challengeId: entry.challengeId,
        sessionId: entry.sessionId,
        kind: entry.kind,
        prompt: entry.prompt,
        title: entry.title,
        expiresAt: entry.expiresAt || (Date.now() + 120000)
      };
    }
  }
  return null;
}

function cancelMfaChallengesForSession(sessionId, reason = 'closed') {
  for (const [challengeId, entry] of pendingMfaChallenges.entries()) {
    if (entry.sessionId !== sessionId) continue;
    clearTimeout(entry.timer);
    pendingMfaChallenges.delete(challengeId);
    broadcastSshSessionEvent({
      type: 'mfa-dismiss',
      sessionId,
      challengeId,
      reason
    });
    try {
      entry.reject(new Error(reason === 'gateshell-ready' ? '已进入 GateShell' : 'SSH 会话已关闭'));
    } catch (error) {
      // ignore
    }
  }
}

const sharedClientChannels = new Map();

function registerClientSessionChannel(client, sessionId) {
  if (!client || !sessionId) return;
  let set = sharedClientChannels.get(client);
  if (!set) {
    set = new Set();
    sharedClientChannels.set(client, set);
  }
  set.add(String(sessionId));
}

function unregisterClientSessionChannel(client, sessionId) {
  if (!client) return 0;
  const set = sharedClientChannels.get(client);
  if (!set) return 0;
  set.delete(String(sessionId));
  const remaining = set.size;
  if (remaining === 0) {
    sharedClientChannels.delete(client);
  }
  return remaining;
}

function hasOtherClientChannels(client, sessionId) {
  if (!client) return false;
  const set = sharedClientChannels.get(client);
  if (!set) return false;
  for (const id of set) {
    if (id !== String(sessionId)) return true;
  }
  return false;
}

function finalizeSshSession(sessionId, payload = {}) {
  const session = sshSessions.get(sessionId);
  if (!session || session.closed) return;

  session.closed = true;
  sshSessions.delete(sessionId);
  stopBastionKeepaliveTimer(session);
  cancelMfaChallengesForSession(sessionId, 'closed');

  try {
    session.bastionAutomator?.dispose?.();
  } catch (error) {
    // ignore
  }

  try {
    session.stream?.removeAllListeners();
  } catch (error) {
    // ignore
  }

  try {
    if (unregisterClientSessionChannel(session.client, sessionId) === 0) {
      session.client?.removeAllListeners();
    }
  } catch (error) {
    // ignore
  }

  broadcastSshSessionEvent({
    type: 'closed',
    sessionId,
    connectionId: session.connectionId || '',
    ...payload
  });
}

function finalizeCmdSession(sessionId, payload = {}) {
  const session = cmdSessions.get(sessionId);
  if (!session || session.closed) return;

  session.closed = true;
  cmdSessions.delete(sessionId);
  stopBastionKeepaliveTimer(session);
  cancelMfaChallengesForSession(sessionId, 'closed');

  try {
    session.bastionAutomator?.dispose?.();
  } catch (error) {
    // ignore
  }

  try {
    session.dataDisposable?.dispose?.();
  } catch (error) {
    // ignore
  }

  try {
    session.exitDisposable?.dispose?.();
  } catch (error) {
    // ignore
  }

  try {
    (session.pathRequests || []).forEach((request) => {
      clearTimeout(request.timer);
      request.reject?.(new Error('CMD 会话已关闭'));
    });
  } catch (error) {
    // ignore
  }

  broadcastSshSessionEvent({
    type: 'closed',
    sessionId,
    connectionId: session.connectionId || '',
    ...payload
  });
}

function openSftpChannel(client) {
  return new Promise((resolve, reject) => {
    client.sftp((error, sftp) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(sftp);
    });
  });
}

function sftpRealPath(sftp, inputPath = '.') {
  return new Promise((resolve, reject) => {
    if (!sftp || typeof sftp.realpath !== 'function') {
      resolve(inputPath);
      return;
    }

    sftp.realpath(inputPath, (error, resolvedPath) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(String(resolvedPath || inputPath || '.'));
    });
  });
}

function sftpStat(sftp, remotePath) {
  return new Promise((resolve, reject) => {
    sftp.stat(remotePath, (error, stats) => {
      if (error) {
        const message = String(error.message || '');
        if (error.code === 2 || /no such file/i.test(message)) {
          resolve(null);
          return;
        }
        reject(error);
        return;
      }
      resolve(stats || null);
    });
  });
}

function sftpMkdir(sftp, remotePath) {
  return new Promise((resolve, reject) => {
    sftp.mkdir(remotePath, (error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

function sftpRename(sftp, sourcePath, targetPath) {
  return new Promise((resolve, reject) => {
    sftp.rename(sourcePath, targetPath, (error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

function sftpUnlink(sftp, remotePath) {
  return new Promise((resolve, reject) => {
    sftp.unlink(remotePath, (error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

function sftpChmod(sftp, remotePath, mode) {
  return new Promise((resolve, reject) => {
    if (typeof sftp.chmod !== 'function') {
      resolve();
      return;
    }
    sftp.chmod(remotePath, mode, (error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

async function sftpMkdirRecursive(sftp, directoryPath) {
  const normalized = path.posix.normalize(String(directoryPath || '').trim());
  if (!normalized || normalized === '.' || normalized === '/') {
    return;
  }

  const isAbsolute = normalized.startsWith('/');
  const segments = normalized.split('/').filter(Boolean);
  let current = isAbsolute ? '' : '.';

  for (const segment of segments) {
    current = isAbsolute
      ? `${current}/${segment}`
      : (current === '.' ? segment : `${current}/${segment}`);

    const existing = await sftpStat(sftp, current);
    if (!existing) {
      try {
        await sftpMkdir(sftp, current);
      } catch (error) {
        const retryStat = await sftpStat(sftp, current);
        if (!retryStat || !isSftpDirectory(retryStat)) {
          throw error;
        }
      }
    } else if (!isSftpDirectory(existing)) {
      throw new Error(`远程路径不是目录: ${current}`);
    }
  }
}

function closeSftpChannel(sftp) {
  try {
    sftp?.end?.();
  } catch (error) {
    // ignore
  }
}

async function resolveSshHomeDirectory(session, sftp) {
  if (session.homeDir) {
    return session.homeDir;
  }

  try {
    session.homeDir = await sftpRealPath(sftp, '.');
  } catch (error) {
    session.homeDir = '.';
  }

  return session.homeDir || '.';
}

async function resolveSshUploadDirectory(session, sftp, preferredDirectory = '') {
  const homeDirectory = await resolveSshHomeDirectory(session, sftp);
  const candidate = String(
    preferredDirectory ||
    session.remoteUploadDir ||
    session.terminalCwd ||
    homeDirectory ||
    '.'
  ).trim();

  if (!candidate || candidate === '~') {
    return homeDirectory;
  }
  if (candidate.startsWith('~/')) {
    return path.posix.join(homeDirectory, candidate.slice(2));
  }
  if (!candidate.startsWith('/')) {
    return path.posix.join(homeDirectory, candidate);
  }
  return path.posix.normalize(candidate);
}

async function normalizeRemoteSftpPath(session, sftp, inputPath, baseDirectory = '') {
  const normalizedInput = String(inputPath || '').trim();
  if (!normalizedInput) {
    throw new Error('远程文件路径不能为空');
  }

  const homeDirectory = await resolveSshHomeDirectory(session, sftp);
  if (normalizedInput === '~') {
    return homeDirectory;
  }
  if (normalizedInput.startsWith('~/')) {
    return path.posix.join(homeDirectory, normalizedInput.slice(2));
  }
  if (!normalizedInput.startsWith('/')) {
    const anchorDir = baseDirectory
      ? await resolveSshUploadDirectory(session, sftp, baseDirectory)
      : await resolveSshUploadDirectory(session, sftp);
    return path.posix.join(anchorDir, normalizedInput);
  }
  return path.posix.normalize(normalizedInput);
}

async function resolveRemoteDirectoryPath(session, sftp, inputPath = '') {
  const normalizedInput = String(inputPath || '').trim();
  if (!normalizedInput) {
    return resolveSshUploadDirectory(session, sftp);
  }

  const normalizedPath = await normalizeRemoteSftpPath(session, sftp, normalizedInput);
  try {
    return await sftpRealPath(sftp, normalizedPath);
  } catch (error) {
    return normalizedPath;
  }
}

function sftpReadDir(sftp, remotePath) {
  return new Promise((resolve, reject) => {
    sftp.readdir(remotePath, (error, entries) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(Array.isArray(entries) ? entries : []);
    });
  });
}

function isSftpDirectory(attrs) {
  if (!attrs) return false;
  if (typeof attrs.isDirectory === 'function') {
    return attrs.isDirectory();
  }
  const mode = Number(attrs.mode || 0);
  return (mode & 0o170000) === 0o040000;
}

async function resolveAvailableRemotePath(sftp, remoteDirectory, fileName) {
  const parsed = path.posix.parse(String(fileName || 'file'));
  const safeBaseName = parsed.name || 'file';
  const extension = parsed.ext || '';
  let attempt = 0;

  while (attempt < 1000) {
    const candidateName = attempt === 0
      ? `${safeBaseName}${extension}`
      : `${safeBaseName}-${attempt}${extension}`;
    const candidatePath = path.posix.join(remoteDirectory || '.', candidateName);
    const existing = await sftpStat(sftp, candidatePath);
    if (!existing) {
      return candidatePath;
    }
    attempt += 1;
  }

  throw new Error(`无法为文件 ${fileName} 分配远程路径`);
}

function broadcastSshUploadEvent(sessionId, payload) {
  broadcastSshSessionEvent({
    type: 'upload',
    sessionId,
    ...payload
  });
}

function broadcastSshDownloadEvent(sessionId, payload) {
  broadcastSshSessionEvent({
    type: 'download',
    sessionId,
    ...payload
  });
}

function formatBackupTimestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function parseRemoteFileMode(modeInput) {
  if (modeInput === undefined || modeInput === null || modeInput === '') {
    return null;
  }
  if (typeof modeInput === 'number' && Number.isInteger(modeInput) && modeInput > 0) {
    return modeInput;
  }
  const text = String(modeInput).trim();
  if (/^[0-7]{3,4}$/.test(text)) {
    return Number.parseInt(text, 8);
  }
  return null;
}

async function resolveUploadTargetRemotePath(session, sftp, uploadItem, fileName) {
  const explicitRemotePath = String(uploadItem.remotePath || '').trim();
  const explicitTargetDir = String(uploadItem.targetDirectory || '').trim();
  const createDirs = uploadItem.createDirs !== false;
  const overwrite = Boolean(uploadItem.overwrite);
  const backupExisting = Boolean(uploadItem.backupExisting);

  let targetFilePath = '';
  let targetDir = '';
  let targetBaseName = fileName;

  if (explicitRemotePath) {
    const treatsAsDirHint = explicitRemotePath.endsWith('/') || explicitRemotePath === '~' || explicitRemotePath === '.';
    const normalizedPath = await normalizeRemoteSftpPath(session, sftp, explicitRemotePath);
    const stat = await sftpStat(sftp, normalizedPath);
    if (treatsAsDirHint || (stat && isSftpDirectory(stat))) {
      targetDir = normalizedPath;
      targetBaseName = fileName;
    } else {
      targetDir = path.posix.dirname(normalizedPath);
      targetBaseName = path.posix.basename(normalizedPath) || fileName;
    }
  } else {
    targetDir = await resolveSshUploadDirectory(session, sftp, explicitTargetDir);
    targetBaseName = fileName;
  }

  if (createDirs && targetDir) {
    await sftpMkdirRecursive(sftp, targetDir);
  }

  const directCandidate = path.posix.join(targetDir || '.', targetBaseName);
  const existingStat = await sftpStat(sftp, directCandidate);
  let backupPath = '';

  if (existingStat) {
    if (isSftpDirectory(existingStat)) {
      throw new Error(`目标路径是一个目录，无法作为文件写入: ${directCandidate}`);
    }

    if (backupExisting) {
      backupPath = `${directCandidate}.bak-${formatBackupTimestamp()}`;
      const existingBackup = await sftpStat(sftp, backupPath);
      if (existingBackup) {
        await sftpUnlink(sftp, backupPath);
      }
      await sftpRename(sftp, directCandidate, backupPath);
      targetFilePath = directCandidate;
    } else if (overwrite) {
      targetFilePath = directCandidate;
    } else {
      targetFilePath = await resolveAvailableRemotePath(sftp, targetDir, targetBaseName);
    }
  } else {
    targetFilePath = directCandidate;
  }

  return {
    remotePath: targetFilePath,
    remoteDirectory: targetDir,
    backupPath
  };
}

async function uploadLocalFileToSshSession(sessionId, uploadItem) {
  const session = sshSessions.get(String(sessionId));
  const uploadId = uploadItem.uploadId || generateSshUploadId();
  const localPath = String(uploadItem.localPath || '');
  const fileName = String(uploadItem.fileName || path.basename(localPath) || 'file');

  if (!session || session.closed || !session.client) {
    const message = 'SSH 会话不可用，无法上传文件';
    broadcastSshUploadEvent(sessionId, {
      uploadId,
      fileName,
      status: 'error',
      progress: 0,
      message
    });
    return { success: false, uploadId, fileName, localPath, error: message };
  }

  let localStat = null;
  try {
    localStat = await fs.promises.stat(localPath);
  } catch (error) {
    const message = `读取本地文件失败: ${error.message}`;
    broadcastSshUploadEvent(sessionId, {
      uploadId,
      fileName,
      status: 'error',
      progress: 0,
      message
    });
    return { success: false, uploadId, fileName, localPath, error: message };
  }

  if (!localStat.isFile()) {
    const message = `仅支持上传文件: ${fileName}`;
    broadcastSshUploadEvent(sessionId, {
      uploadId,
      fileName,
      status: 'error',
      progress: 0,
      message
    });
    return { success: false, uploadId, fileName, localPath, error: message };
  }

  let sftp = null;
  let remotePath = '';
  let backupPath = '';
  try {
    sftp = await openSftpChannel(session.client);
    const resolvedTarget = await resolveUploadTargetRemotePath(session, sftp, uploadItem, fileName);
    remotePath = resolvedTarget.remotePath;
    backupPath = resolvedTarget.backupPath;

    broadcastSshUploadEvent(sessionId, {
      uploadId,
      fileName,
      localPath,
      remotePath,
      backupPath,
      totalBytes: localStat.size,
      transferredBytes: 0,
      progress: 0,
      status: 'uploading',
      message: backupPath
        ? `已备份旧文件为 ${path.posix.basename(backupPath)}，正在上传 ${fileName}`
        : `开始上传 ${fileName} -> ${remotePath}`
    });

    const parsedMode = parseRemoteFileMode(uploadItem.mode);

    await new Promise((resolve, reject) => {
      let transferredBytes = 0;
      let completed = false;
      let lastReportedAt = 0;
      let lastReportedBytes = 0;

      const readStream = fs.createReadStream(localPath);
      const writeOptions = { flags: 'w' };
      if (parsedMode !== null) {
        writeOptions.mode = parsedMode;
      }
      const writeStream = sftp.createWriteStream(remotePath, writeOptions);

      const finish = () => {
        if (completed) return;
        completed = true;
        transferredBytes = localStat.size;
        resolve();
      };

      const fail = (error) => {
        if (completed) return;
        completed = true;
        try { readStream.destroy(); } catch (e) {}
        try { writeStream.destroy(); } catch (e) {}
        reject(error);
      };

      const reportProgress = (force = false) => {
        const now = Date.now();
        if (!force && now - lastReportedAt < 80 && transferredBytes - lastReportedBytes < 256 * 1024) {
          return;
        }
        lastReportedAt = now;
        lastReportedBytes = transferredBytes;
        const progress = localStat.size > 0
          ? Math.min(100, Number(((transferredBytes / localStat.size) * 100).toFixed(1)))
          : 100;
        broadcastSshUploadEvent(sessionId, {
          uploadId,
          fileName,
          localPath,
          remotePath,
          backupPath,
          totalBytes: localStat.size,
          transferredBytes,
          progress,
          status: 'uploading'
        });
      };

      readStream.on('data', (chunk) => {
        transferredBytes += chunk.length;
        reportProgress();
      });
      readStream.on('error', fail);
      writeStream.on('error', fail);
      writeStream.on('close', finish);
      writeStream.on('finish', finish);

      readStream.pipe(writeStream);
    });

    if (parsedMode !== null) {
      try {
        await sftpChmod(sftp, remotePath, parsedMode);
      } catch (chmodError) {
        // ignore chmod failure on filesystems that don't support it
      }
    }

    const doneMessage = backupPath
      ? `已上传 ${fileName} 到 ${remotePath}（旧文件已备份至 ${backupPath}）`
      : `已上传 ${fileName} 到 ${remotePath}`;

    broadcastSshUploadEvent(sessionId, {
      uploadId,
      source: uploadItem.source || 'ui',
      fileName,
      localPath,
      remotePath,
      backupPath,
      totalBytes: localStat.size,
      transferredBytes: localStat.size,
      progress: 100,
      status: 'completed',
      message: doneMessage
    });

    return {
      success: true,
      uploadId,
      fileName,
      localPath,
      remotePath,
      backupPath,
      totalBytes: localStat.size
    };
  } catch (error) {
    const errorMessage = `上传 ${fileName} 失败: ${error.message}`;
    broadcastSshUploadEvent(sessionId, {
      uploadId,
      source: uploadItem.source || 'ui',
      fileName,
      localPath,
      remotePath,
      backupPath,
      totalBytes: localStat?.size || 0,
      progress: 0,
      status: 'error',
      message: errorMessage
    });
    return {
      success: false,
      uploadId,
      fileName,
      localPath,
      remotePath,
      backupPath,
      error: error.message
    };
  } finally {
    closeSftpChannel(sftp);
  }
}

function queueSshSessionUploads(sessionId, localPaths, options = {}) {
  const session = sshSessions.get(String(sessionId));
  if (!session || session.closed || !session.client) {
    throw new Error('SSH 会话不可用');
  }

  const targetDirectory = String(options.targetDirectory || '').trim();
  const remotePath = String(options.remotePath || '').trim();
  const overwrite = Boolean(options.overwrite);
  const backupExisting = Boolean(options.backupExisting);
  const createDirs = options.createDirs !== false;
  const mode = options.mode;
  const source = String(options.source || 'ui');

  const uploadItems = localPaths.map((localPath) => ({
    uploadId: generateSshUploadId(),
    localPath,
    fileName: path.basename(localPath),
    targetDirectory,
    remotePath: localPaths.length === 1 ? remotePath : '',
    overwrite,
    backupExisting,
    createDirs,
    mode,
    source
  }));

  uploadItems.forEach((item) => {
    broadcastSshUploadEvent(sessionId, {
      uploadId: item.uploadId,
      fileName: item.fileName,
      localPath: item.localPath,
      remotePath: item.remotePath || item.targetDirectory || '',
      progress: 0,
      status: 'queued',
      message: `等待上传 ${item.fileName}`
    });
  });

  const runUploads = async () => {
    const results = [];
    for (const item of uploadItems) {
      const res = await uploadLocalFileToSshSession(sessionId, item);
      results.push(res);
    }
    return results;
  };

  const previousQueue = session.uploadQueue || Promise.resolve();
  const currentTaskPromise = previousQueue
    .catch(() => {})
    .then(runUploads);

  session.uploadQueue = currentTaskPromise.catch(() => {});

  if (options.waitForCompletion) {
    return currentTaskPromise.then((results) => ({
      acceptedCount: uploadItems.length,
      results
    }));
  }

  return uploadItems.length;
}

async function listSshSessionFiles(sessionId, remoteDirectoryInput = '') {
  const session = sshSessions.get(String(sessionId));
  if (!session || session.closed || !session.client) {
    throw new Error('SSH 会话不可用');
  }

  let sftp = null;
  try {
    sftp = await openSftpChannel(session.client);
    const currentPath = await resolveRemoteDirectoryPath(session, sftp, remoteDirectoryInput);
    const currentStat = await sftpStat(sftp, currentPath);
    if (!currentStat) {
      throw new Error('远程目录不存在');
    }
    if (!isSftpDirectory(currentStat)) {
      throw new Error('目标路径不是目录');
    }

    const entries = await sftpReadDir(sftp, currentPath);
    const normalizedEntries = entries
      .filter((entry) => entry && entry.filename && entry.filename !== '.' && entry.filename !== '..')
      .map((entry) => {
        const attrs = entry.attrs || {};
        const isDirectory = isSftpDirectory(attrs);
        return {
          name: String(entry.filename || ''),
          path: path.posix.join(currentPath, String(entry.filename || '')),
          isDirectory,
          size: Number(attrs.size || 0),
          mtime: attrs.mtime ? new Date(Number(attrs.mtime) * 1000).toISOString() : ''
        };
      })
      .sort((a, b) => {
        if (a.isDirectory !== b.isDirectory) {
          return a.isDirectory ? -1 : 1;
        }
        return a.name.localeCompare(b.name, 'zh-CN');
      });

    const parentPath = currentPath === '/' ? '' : path.posix.dirname(currentPath);
    return {
      currentPath,
      parentPath: parentPath && parentPath !== currentPath ? parentPath : '',
      entries: normalizedEntries
    };
  } finally {
    closeSftpChannel(sftp);
  }
}

async function resolveSshDownloadRequest(sessionId, remotePathInput) {
  const session = sshSessions.get(String(sessionId));
  if (!session || session.closed || !session.client) {
    throw new Error('SSH 会话不可用');
  }

  let sftp = null;
  try {
    sftp = await openSftpChannel(session.client);
    const remotePath = await normalizeRemoteSftpPath(session, sftp, remotePathInput);
    const remoteStat = await sftpStat(sftp, remotePath);
    if (!remoteStat) {
      throw new Error('远程文件不存在');
    }
    if (typeof remoteStat.isDirectory === 'function' && remoteStat.isDirectory()) {
      throw new Error('暂不支持下载目录，请填写文件路径');
    }

    return {
      remotePath,
      fileName: path.posix.basename(remotePath) || 'download',
      totalBytes: Number(remoteStat.size || 0)
    };
  } finally {
    closeSftpChannel(sftp);
  }
}

async function downloadRemoteFileFromSshSession(sessionId, downloadItem) {
  const session = sshSessions.get(String(sessionId));
  const downloadId = downloadItem.downloadId;
  const remotePath = String(downloadItem.remotePath || '').trim();
  const localPath = String(downloadItem.localPath || '').trim();
  const fileName = String(downloadItem.fileName || path.posix.basename(remotePath) || path.basename(localPath) || 'download');
  const tempLocalPath = localPath ? `${localPath}.todox-${downloadId}.part` : '';

  if (!session || session.closed || !session.client) {
    const message = 'SSH 会话不可用，无法下载文件';
    broadcastSshDownloadEvent(sessionId, {
      downloadId,
      source: downloadItem.source || 'ui',
      fileName,
      remotePath,
      localPath,
      progress: 0,
      status: 'error',
      message
    });
    return { success: false, downloadId, fileName, remotePath, localPath, error: message };
  }

  if (!remotePath || !localPath) {
    const message = '下载参数不完整';
    broadcastSshDownloadEvent(sessionId, {
      downloadId,
      source: downloadItem.source || 'ui',
      fileName,
      remotePath,
      localPath,
      progress: 0,
      status: 'error',
      message
    });
    return { success: false, downloadId, fileName, remotePath, localPath, error: message };
  }

  let sftp = null;
  let remoteStat = null;
  try {
    await fs.promises.mkdir(path.dirname(localPath), { recursive: true });
    try {
      if (tempLocalPath && fs.existsSync(tempLocalPath)) {
        fs.unlinkSync(tempLocalPath);
      }
    } catch (cleanupError) {
      // ignore
    }

    sftp = await openSftpChannel(session.client);
    remoteStat = await sftpStat(sftp, remotePath);
    if (!remoteStat) {
      throw new Error('远程文件不存在');
    }
    if (typeof remoteStat.isDirectory === 'function' && remoteStat.isDirectory()) {
      throw new Error('暂不支持下载目录，请填写文件路径');
    }

    broadcastSshDownloadEvent(sessionId, {
      downloadId,
      source: downloadItem.source || 'ui',
      fileName,
      remotePath,
      localPath,
      totalBytes: Number(remoteStat.size || 0),
      transferredBytes: 0,
      progress: 0,
      status: 'downloading',
      message: `开始下载 ${fileName}`
    });

    await new Promise((resolve, reject) => {
      let transferredBytes = 0;
      let completed = false;
      let lastReportedAt = 0;
      let lastReportedBytes = 0;
      const totalBytes = Number(remoteStat.size || 0);

      const readStream = sftp.createReadStream(remotePath);
      const writeStream = fs.createWriteStream(tempLocalPath);

      const finish = () => {
        if (completed) return;
        completed = true;
        transferredBytes = totalBytes;
        (async () => {
          try {
            await fs.promises.rm(localPath, { force: true });
          } catch (removeError) {
            // ignore
          }
          await fs.promises.rename(tempLocalPath, localPath);
          broadcastSshDownloadEvent(sessionId, {
            downloadId,
            source: downloadItem.source || 'ui',
            fileName,
            remotePath,
            localPath,
            totalBytes,
            transferredBytes,
            progress: 100,
            status: 'completed',
            message: `已下载 ${fileName} 到 ${localPath}`
          });
          resolve();
        })().catch(reject);
      };

      const fail = (error) => {
        if (completed) return;
        completed = true;
        try {
          readStream.destroy();
        } catch (streamError) {
          // ignore
        }
        try {
          writeStream.destroy();
        } catch (streamError) {
          // ignore
        }
        reject(error);
      };

      const reportProgress = (force = false) => {
        const now = Date.now();
        if (!force && now - lastReportedAt < 80 && transferredBytes - lastReportedBytes < 256 * 1024) {
          return;
        }
        lastReportedAt = now;
        lastReportedBytes = transferredBytes;
        const progress = totalBytes > 0
          ? Math.min(100, Number(((transferredBytes / totalBytes) * 100).toFixed(1)))
          : 100;
        broadcastSshDownloadEvent(sessionId, {
          downloadId,
          fileName,
          remotePath,
          localPath,
          totalBytes,
          transferredBytes,
          progress,
          status: 'downloading'
        });
      };

      readStream.on('data', (chunk) => {
        transferredBytes += chunk.length;
        reportProgress();
      });
      readStream.on('error', fail);
      writeStream.on('error', fail);
      writeStream.on('close', finish);
      writeStream.on('finish', finish);

      readStream.pipe(writeStream);
    });

    return {
      success: true,
      downloadId,
      fileName,
      remotePath,
      localPath,
      totalBytes: Number(remoteStat?.size || 0)
    };
  } catch (error) {
    try {
      if (tempLocalPath && fs.existsSync(tempLocalPath)) {
        fs.unlinkSync(tempLocalPath);
      }
    } catch (cleanupError) {
      // ignore
    }

    broadcastSshDownloadEvent(sessionId, {
      downloadId,
      source: downloadItem.source || 'ui',
      fileName,
      remotePath,
      localPath,
      totalBytes: Number(remoteStat?.size || 0),
      progress: 0,
      status: 'error',
      message: `下载 ${fileName} 失败: ${error.message}`
    });
    return {
      success: false,
      downloadId,
      fileName,
      remotePath,
      localPath,
      error: error.message
    };
  } finally {
    closeSftpChannel(sftp);
  }
}

function queueSshSessionDownload(sessionId, downloadItem, options = {}) {
  const session = sshSessions.get(String(sessionId));
  if (!session || session.closed || !session.client) {
    throw new Error('SSH 会话不可用');
  }

  broadcastSshDownloadEvent(sessionId, {
    downloadId: downloadItem.downloadId,
    fileName: downloadItem.fileName,
    remotePath: downloadItem.remotePath,
    localPath: downloadItem.localPath,
    progress: 0,
    status: 'queued',
    message: `等待下载 ${downloadItem.fileName}`
  });

  const previousQueue = session.uploadQueue || Promise.resolve();
  const taskPromise = previousQueue
    .catch(() => {})
    .then(() => downloadRemoteFileFromSshSession(sessionId, downloadItem));

  session.uploadQueue = taskPromise.catch(() => {});

  if (options.waitForCompletion) {
    return taskPromise;
  }

  return true;
}

function normalizeCmdPath(inputPath) {
  const fallbackPath = os.homedir();
  const trimmed = String(inputPath || '').trim();
  if (!trimmed) return fallbackPath;

  try {
    if (fs.existsSync(trimmed)) {
      return trimmed;
    }
  } catch (error) {
    // ignore
  }

  return fallbackPath;
}

function getSavedCmdPaths() {
  try {
    if (!db) return [normalizeCmdPath('')];
    const raw = db.getSetting('ssh_cmd_paths');
    const parsed = raw ? JSON.parse(raw) : [];
    const normalized = Array.isArray(parsed)
      ? parsed.map(item => normalizeCmdPath(item)).filter(Boolean)
      : [];
    return Array.from(new Set([normalizeCmdPath(''), ...normalized]));
  } catch (error) {
    return [normalizeCmdPath('')];
  }
}

function saveCmdPaths(paths) {
  if (!db) return;
  const normalized = Array.from(
    new Set(
      (Array.isArray(paths) ? paths : [])
        .map(item => normalizeCmdPath(item))
        .filter(Boolean)
    )
  ).slice(0, 20);

  db.setSetting('ssh_cmd_paths', JSON.stringify(normalized));
}

function getSshGroups() {
  try {
    if (!db) return [];
    const raw = db.getSetting('ssh_groups');
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];

    return parsed
      .map((group, index) => ({
        id: String(group.id || ''),
        name: String(group.name || '').trim(),
        order: Number.isFinite(Number(group.order)) ? Number(group.order) : index
      }))
      .filter(group => group.id && group.name)
      .sort((a, b) => a.order - b.order);
  } catch (error) {
    return [];
  }
}

function saveSshGroups(groups) {
  if (!db) return;
  const normalized = (Array.isArray(groups) ? groups : [])
    .map((group, index) => ({
      id: String(group.id || ''),
      name: String(group.name || '').trim(),
      order: Number.isFinite(Number(group.order)) ? Number(group.order) : index
    }))
    .filter(group => group.id && group.name)
    .slice(0, 100);

  db.setSetting('ssh_groups', JSON.stringify(normalized));
}

function getSshConnectionGroupMap() {
  try {
    if (!db) return {};
    const raw = db.getSetting('ssh_connection_groups');
    const parsed = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const normalized = {};
    Object.keys(parsed).forEach((key) => {
      const value = String(parsed[key] || '').trim();
      if (value) {
        normalized[String(key)] = value;
      }
    });
    return normalized;
  } catch (error) {
    return {};
  }
}

function saveSshConnectionGroupMap(groupMap) {
  if (!db) return;
  const normalized = {};
  if (groupMap && typeof groupMap === 'object') {
    Object.keys(groupMap).forEach((key) => {
      const value = String(groupMap[key] || '').trim();
      if (value) {
        normalized[String(key)] = value;
      }
    });
  }

  db.setSetting('ssh_connection_groups', JSON.stringify(normalized));
}

function getSshConnectionOrderMap() {
  try {
    if (!db) return {};
    const raw = db.getSetting('ssh_connection_orders');
    const parsed = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const normalized = {};
    Object.keys(parsed).forEach((key) => {
      const order = Number(parsed[key]);
      if (Number.isFinite(order)) {
        normalized[String(key)] = order;
      }
    });
    return normalized;
  } catch (error) {
    return {};
  }
}

function saveSshConnectionOrderMap(orderMap) {
  if (!db) return;
  const normalized = {};
  if (orderMap && typeof orderMap === 'object') {
    Object.keys(orderMap).forEach((key) => {
      const order = Number(orderMap[key]);
      if (Number.isFinite(order)) {
        normalized[String(key)] = order;
      }
    });
  }

  db.setSetting('ssh_connection_orders', JSON.stringify(normalized));
}

function getCmdBookmarks() {
  try {
    if (!db) return [];
    const raw = db.getSetting('ssh_cmd_bookmarks');
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];

    return parsed
      .map((item, index) => ({
        id: String(item.id || ''),
        name: String(item.name || '').trim(),
        path: normalizeCmdPath(item.path),
        order: Number.isFinite(Number(item.order)) ? Number(item.order) : index
      }))
      .filter(item => item.id && item.name && item.path)
      .sort((a, b) => a.order - b.order);
  } catch (error) {
    return [];
  }
}

function saveCmdBookmarks(bookmarks) {
  if (!db) return;
  const normalized = (Array.isArray(bookmarks) ? bookmarks : [])
    .map((item, index) => ({
      id: String(item.id || ''),
      name: String(item.name || '').trim(),
      path: normalizeCmdPath(item.path),
      order: Number.isFinite(Number(item.order)) ? Number(item.order) : index
    }))
    .filter(item => item.id && item.name && item.path)
    .slice(0, 200);

  db.setSetting('ssh_cmd_bookmarks', JSON.stringify(normalized));
}

function createCmdSession(options = {}) {
  const sessionId = generateSshSessionId();
  const cwd = normalizeCmdPath(options.cwd);
  const command = process.platform === 'win32' ? 'cmd.exe' : (process.env.SHELL || '/bin/bash');
  const args = process.platform === 'win32' ? [] : [];

  const terminalProcess = pty.spawn(command, args, {
    name: APP_TERMINAL_TERM,
    cols: 120,
    rows: 32,
    cwd,
    env: {
      ...process.env,
      TERM: APP_TERMINAL_TERM
    }
  });

  const dataDisposable = terminalProcess.onData((data) => {
    const session = cmdSessions.get(sessionId);
    if (session?.pathRequests?.length) {
      session.pathRequests = session.pathRequests.filter((request) => {
        request.buffer += String(data);
        const marker = `${request.markerPrefix}(.*?)__END__`;
        const match = new RegExp(marker, 's').exec(request.buffer);
        if (match) {
          clearTimeout(request.timer);
          request.resolve(String(match[1] || '').trim());
          return false;
        }
        return true;
      });
    }

    broadcastSshSessionEvent({
      type: 'data',
      sessionId,
      connectionId: '',
      data: String(data)
    });
  });

  const exitDisposable = terminalProcess.onExit(({ exitCode }) => {
    finalizeCmdSession(sessionId, { reason: 'process-close', code: exitCode });
  });

  cmdSessions.set(sessionId, {
    id: sessionId,
    pty: terminalProcess,
    cwd,
    dataDisposable,
    exitDisposable,
    pathRequests: [],
    closed: false
  });

  broadcastSshSessionEvent({
    type: 'status',
    status: 'connected',
    sessionId,
    connectionId: '',
    message: process.platform === 'win32' ? `本地 CMD 已启动：${cwd}` : `本地 Shell 已启动：${cwd}`
  });

  return {
    sessionId,
    title: process.platform === 'win32' ? 'CMD' : 'Shell',
    cwd
  };
}

function resolveBastionConnectionProfile(connectionInput = {}) {
  const normalized = normalizeSshConnectionPayload(connectionInput, {
    validateKeyPath: false,
    requireName: false
  });

  if (normalized.connectionType === 'bastion-asset') {
    if (!db) {
      throw new Error('数据库未初始化，无法读取所属堡垒机配置');
    }
    const rawBastion = db.getSshConnection(normalized.bastionId);
    const bastionRecord = normalizeSshConnectionForRenderer(rawBastion);
    if (!bastionRecord) {
      throw new Error('所属堡垒机不存在，请检查资产的堡垒机配置');
    }
    const bastion = normalizeSshConnectionPayload({
      ...bastionRecord,
      connectionType: 'bastion'
    }, {
      validateKeyPath: false,
      requireName: false
    });

    return {
      isBastion: true,
      bastion,
      initialAsset: normalized
    };
  }

  if (normalized.connectionType === 'bastion') {
    return {
      isBastion: true,
      bastion: normalized,
      initialAsset: null
    };
  }

  return {
    isBastion: false,
    direct: normalized,
    bastion: null,
    initialAsset: null
  };
}

function findLiveSessionById(sessionId) {
  const id = String(sessionId || '').trim();
  if (!id) return null;
  const sshSession = sshSessions.get(id);
  if (sshSession && !sshSession.closed) return sshSession;
  const cmdSession = cmdSessions.get(id);
  if (cmdSession && !cmdSession.closed && cmdSession.kind === 'native-ssh') return cmdSession;
  return null;
}

function findReusableBastionSession(bastionId) {
  const targetId = String(bastionId || '').trim();
  if (!targetId) return null;

  for (const session of sshSessions.values()) {
    if (!session || session.closed) continue;
    if (!session.isBastion) continue;
    if (session.status === 'error') continue;
    if (String(session.bastionConnectionId || '') === targetId) {
      return session;
    }
  }

  for (const session of cmdSessions.values()) {
    if (!session || session.closed) continue;
    if (session.kind !== 'native-ssh' || !session.isBastion) continue;
    if (session.bastionState === 'error') continue;
    if (String(session.bastionConnectionId || '') === targetId) {
      return session;
    }
  }

  return null;
}

function switchBastionSessionAsset(sessionId, assetConnection, options = {}) {
  const session = findLiveSessionById(sessionId);
  if (!session || !session.isBastion || !session.bastionAutomator) {
    throw new Error('指定会话不是可用的堡垒机会话');
  }

  let mergedAssetInput = assetConnection;
  if (db && assetConnection?.id) {
    const freshAsset = normalizeSshConnectionForRenderer(db.getSshConnection(assetConnection.id));
    if (freshAsset) {
      mergedAssetInput = {
        ...freshAsset,
        ...assetConnection,
        password: assetConnection.password !== undefined && assetConnection.password !== ''
          ? assetConnection.password
          : freshAsset.password
      };
    }
  }
  if (db && session.bastionConnectionId) {
    const freshBastion = normalizeSshConnectionForRenderer(db.getSshConnection(session.bastionConnectionId));
    if (freshBastion) {
      session.bastionAutomator.bastion = {
        ...session.bastionAutomator.bastion,
        assetUsername: freshBastion.assetUsername || '',
        assetPassword: freshBastion.assetPassword || '',
        totpSecret: freshBastion.totpSecret || session.bastionAutomator.bastion?.totpSecret || '',
        totpConfig: freshBastion.totpConfig || session.bastionAutomator.bastion?.totpConfig || {}
      };
    }
  }

  const normalizedAsset = normalizeSshConnectionPayload(mergedAssetInput, {
    validateKeyPath: false,
    requireName: false
  });
  const result = session.bastionAutomator.requestSwitchAsset(normalizedAsset, options);
  if (db && normalizedAsset.id) {
    db.touchSshConnection(normalizedAsset.id, new Date().toISOString());
  }

  return {
    sessionId: session.id,
    bastionConnectionId: session.bastionConnectionId || '',
    assetId: normalizedAsset.id || '',
    assetName: normalizedAsset.assetName,
    assetTitle: normalizedAsset.name || normalizedAsset.assetName,
    ...result
  };
}

function findAuthenticatedBastionClientSession(bastionId) {
  const targetId = String(bastionId || '').trim();
  if (!targetId) return null;
  for (const session of sshSessions.values()) {
    if (!session || session.closed) continue;
    if (!session.isBastion || !session.client) continue;
    if (session.status !== 'connected') continue;
    if (session.muxUnsupported) continue;
    if (String(session.bastionConnectionId || '') === targetId) {
      return session;
    }
  }
  return null;
}

async function openBastionSessionTab(connection, options = {}) {
  const resolved = resolveBastionConnectionProfile(connection);
  if (!resolved.isBastion || !resolved.bastion) {
    throw new Error('仅堡垒机或其资产支持多窗口打开');
  }

  const bastion = resolved.bastion;
  const initialAsset = resolved.initialAsset || null;

  const parentSession = !options.forceNewConnection && bastion.id
    ? findAuthenticatedBastionClientSession(bastion.id)
    : null;

  if (parentSession && parentSession.client) {
    try {
      const muxStream = await new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(new Error('SSH 通道复用超时'));
        }, 4500);

        parentSession.client.shell(
          {
            term: APP_TERMINAL_TERM,
            cols: 120,
            rows: 32
          },
          (err, stream) => {
            if (settled) {
              try { stream?.end(); } catch (e) {}
              return;
            }
            settled = true;
            clearTimeout(timer);
            if (err) {
              reject(err);
              return;
            }
            resolve(stream);
          }
        );
      });

      const sessionId = generateSshSessionId();
      const target = parentSession.target || formatSshSessionTarget(bastion);
      const title = initialAsset?.name || bastion.name || bastion.host;
      const muxSession = {
        id: sessionId,
        client: parentSession.client,
        stream: muxStream,
        closed: false,
        status: 'connected',
        message: initialAsset
          ? `已复用堡垒机通道，正在进入 ${initialAsset.name}...`
          : '已通过堡垒机通道复用打开新窗口（免二次短信验证）',
        title,
        target,
        connectionId: bastion.id || '',
        isBastion: true,
        isMuxChild: true,
        bastionConnectionId: bastion.id || '',
        bastionType: bastion.bastionType || 'gateshell',
        bastionState: 'authenticating',
        currentAsset: null,
        bastionAutomator: null,
        homeDir: '',
        terminalCwd: '',
        remoteUploadDir: '',
        recentOutput: '',
        profile: {
          ...bastion,
          password: '',
          totpSecret: '',
          assetPassword: ''
        },
        readyPromise: Promise.resolve(),
        uploadQueue: Promise.resolve()
      };

      sshSessions.set(sessionId, muxSession);
      registerClientSessionChannel(parentSession.client, sessionId);
      attachBastionAutomatorToSession(muxSession, bastion, initialAsset, 'ssh2');
      configureBastionKeepalive(muxSession.id, {
        enabled: true,
        intervalSec: 60,
        silent: false
      });

      muxStream.on('data', (chunk) => {
        const text = chunk.toString('utf8');
        appendSshSessionOutput(muxSession, text);
        if (muxSession.bastionAutomator) {
          muxSession.bastionAutomator.handleChunk(text);
        }
        broadcastSshSessionEvent({
          type: 'data',
          sessionId,
          connectionId: bastion.id || '',
          data: text
        });
      });

      if (muxStream.stderr) {
        muxStream.stderr.on('data', (chunk) => {
          const text = chunk.toString('utf8');
          appendSshSessionOutput(muxSession, text);
          broadcastSshSessionEvent({
            type: 'data',
            sessionId,
            connectionId: bastion.id || '',
            data: text
          });
        });
      }

      muxStream.on('close', () => {
        if (!hasOtherClientChannels(parentSession.client, sessionId)) {
          try { parentSession.client.end(); } catch (e) {}
        }
        finalizeSshSession(sessionId, { reason: 'stream-close' });
      });

      broadcastSshSessionEvent({
        type: 'status',
        status: 'connected',
        sessionId,
        connectionId: bastion.id || '',
        message: muxSession.message
      });

      if (db && initialAsset?.id) {
        db.touchSshConnection(initialAsset.id, new Date().toISOString());
      }

      return {
        reused: false,
        mux: true,
        sessionId,
        title,
        target,
        username: bastion.username,
        host: bastion.host,
        port: bastion.port,
        connectionId: bastion.id || '',
        isBastion: true,
        isMuxChild: true,
        bastionConnectionId: bastion.id || '',
        bastionState: muxSession.bastionState || 'authenticating'
      };
    } catch (muxError) {
      parentSession.muxUnsupported = true;
      console.log(`堡垒机不支持 SSH 通道复用 (${muxError.message})，自动降级为独立连接窗口`);
    }
  }

  const fresh = await createEmbeddedSshSession(connection, {
    ...options,
    forceNew: true
  });
  return {
    ...fresh,
    mux: false,
    muxFallback: Boolean(parentSession)
  };
}

function returnBastionSessionToMenu(sessionId) {
  const session = findLiveSessionById(sessionId);
  if (!session || !session.isBastion || !session.bastionAutomator) {
    throw new Error('指定会话不是可用的堡垒机会话');
  }

  session.bastionAutomator.requestReturnToMenu();
  return {
    sessionId: session.id,
    bastionState: session.bastionAutomator.state
  };
}

async function sendManualTotpToSession(sessionId) {
  const session = findLiveSessionById(sessionId);
  if (!session) {
    throw new Error('SSH 会话不可用');
  }

  let totpSecret = session.bastionSecrets?.totpSecret || '';
  let totpConfig = session.bastionSecrets?.totpConfig || {};
  if (!totpSecret && db && (session.bastionConnectionId || session.connectionId)) {
    const record = normalizeSshConnectionForRenderer(
      db.getSshConnection(session.bastionConnectionId || session.connectionId)
    );
    totpSecret = record?.totpSecret || '';
    totpConfig = record?.totpConfig || {};
  }
  if (!totpSecret) {
    throw new Error('该连接未配置 TOTP 密钥');
  }

  const generated = await generateVerifiedTotp(totpSecret, totpConfig, {
    onWait: (waitSec) => {
      broadcastSshSessionEvent({
        type: 'notice',
        sessionId: session.id,
        message: `TOTP 即将刷新，等待 ${waitSec.toFixed(1)} 秒后自动填入...`
      });
    }
  });

  if (session.stream) {
    session.stream.write(`${generated.code}\r`);
  } else if (session.pty) {
    session.pty.write(`${generated.code}\r`);
  } else {
    throw new Error('终端输出流未就绪');
  }

  return {
    success: true,
    remainingSeconds: Math.round(generated.remainingSeconds)
  };
}

function attachBastionAutomatorToSession(session, bastion, initialAsset, mode) {
  const writeFn = (text) => {
    if (session.closed) return;
    if (mode === 'native') {
      session.pty?.write(text);
    } else {
      session.stream?.write(text);
    }
  };

  const automator = new GateShellAutomator({
    mode,
    bastion,
    initialAsset,
    write: writeFn,
    onNotice: (message, level = 'info') => {
      broadcastSshSessionEvent({
        type: 'notice',
        sessionId: session.id,
        connectionId: session.connectionId || '',
        level,
        message
      });
    },
    onMfaPrompt: (promptInfo) => {
      createMfaChallenge(session.id, {
        kind: promptInfo.kind || 'sms',
        prompt: promptInfo.prompt,
        title: session.title || bastion.name || bastion.host,
        mode: 'native'
      }).catch(() => {});
    },
    onStateChange: (snapshot) => {
      session.bastionState = snapshot.state;
      session.currentAsset = snapshot.currentAsset || null;
      session.authFailedAsset = snapshot.authFailedAsset || null;
      if (snapshot.message) {
        session.message = snapshot.message;
      }
      if (snapshot.state === 'gateshell-menu') {
        cancelMfaChallengesForSession(session.id, 'gateshell-ready');
        if (session.keepalive?.enabled && !session.keepalive.timer) {
          configureBastionKeepalive(session.id, {
            enabled: true,
            intervalSec: session.keepalive.intervalSec || 60,
            silent: false
          });
        }
        if (!session.autoAssetSyncAttempted && session.bastionConnectionId && db && !automator.pendingAsset) {
          const allConns = db.getSshConnections() || [];
          const existingCount = allConns.filter(
            c => c && c.connectionType === 'bastion-asset' && String(c.bastionId || '') === String(session.bastionConnectionId)
          ).length;
          if (existingCount === 0) {
            session.autoAssetSyncAttempted = true;
            setTimeout(() => {
              if (!session.closed && session.bastionState === 'gateshell-menu' && !session.syncingAssets) {
                syncBastionAssetsFromGateShell(session.id, { auto: true }).catch((err) => {
                  console.warn('自动从 GateShell 拉取资产失败:', err?.message || err);
                });
              }
            }, 900);
          }
        }
      }
      if (snapshot.state === 'waiting-sms' && typeof session.notifyWaitingSms === 'function') {
        session.notifyWaitingSms();
      }
      broadcastSshSessionEvent({
        type: 'bastion-state',
        sessionId: session.id,
        connectionId: session.connectionId || '',
        bastionConnectionId: session.bastionConnectionId || '',
        bastionState: snapshot.state,
        currentAsset: snapshot.currentAsset || null,
        pendingAsset: snapshot.pendingAsset || null,
        authFailed: Boolean(snapshot.authFailed),
        authFailedAsset: snapshot.authFailedAsset || null,
        message: snapshot.message || ''
      });
    }
  });

  session.isBastion = true;
  session.bastionConnectionId = bastion.id || '';
  session.bastionType = bastion.bastionType || 'gateshell';
  session.bastionState = automator.state;
  session.currentAsset = null;
  session.bastionAutomator = automator;
  session.bastionConnectedAt = Date.now();
  session.lastCols = session.lastCols || 120;
  session.lastRows = session.lastRows || 32;
  session.keepalive = {
    enabled: true,
    intervalSec: 60,
    timer: null,
    count: 0,
    lastAt: '',
    lastStatus: '',
    logs: []
  };
  session.bastionSecrets = {
    totpSecret: bastion.totpSecret || '',
    totpConfig: bastion.totpConfig || {}
  };
  return automator;
}

const BASTION_KEEPALIVE_MAX_LOGS = 120;

function getBastionKeepaliveSnapshot(session) {
  const ka = session?.keepalive;
  if (!ka) {
    return {
      enabled: false,
      intervalSec: 180,
      count: 0,
      lastAt: '',
      lastStatus: '',
      logs: []
    };
  }
  return {
    enabled: Boolean(ka.enabled),
    intervalSec: Number(ka.intervalSec) || 180,
    count: Number(ka.count) || 0,
    lastAt: ka.lastAt || '',
    lastStatus: ka.lastStatus || '',
    logs: Array.isArray(ka.logs) ? ka.logs.slice(-BASTION_KEEPALIVE_MAX_LOGS) : []
  };
}

function appendBastionKeepaliveLog(session, entry = {}) {
  if (!session || !session.keepalive) return null;
  const record = {
    id: `ka_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    sessionId: session.id,
    timestamp: new Date().toISOString(),
    source: entry.source || 'auto',
    status: entry.status || 'ok',
    method: entry.method || '',
    location: entry.location || (session.currentAsset?.name ? `资产: ${session.currentAsset.name}` : (session.bastionState === 'gateshell-menu' ? 'GateShell 菜单' : (session.bastionState || '堡垒机'))),
    detail: entry.detail || ''
  };
  session.keepalive.logs.push(record);
  if (session.keepalive.logs.length > BASTION_KEEPALIVE_MAX_LOGS) {
    session.keepalive.logs = session.keepalive.logs.slice(-BASTION_KEEPALIVE_MAX_LOGS);
  }
  if (record.status === 'ok') {
    session.keepalive.count += 1;
  }
  session.keepalive.lastAt = record.timestamp;
  session.keepalive.lastStatus = record.status;

  broadcastSshSessionEvent({
    type: 'keepalive-log',
    sessionId: session.id,
    connectionId: session.connectionId || '',
    bastionConnectionId: session.bastionConnectionId || '',
    record,
    keepalive: {
      enabled: Boolean(session.keepalive.enabled),
      intervalSec: session.keepalive.intervalSec,
      count: session.keepalive.count,
      lastAt: session.keepalive.lastAt,
      lastStatus: session.keepalive.lastStatus
    }
  });

  return record;
}

function stopBastionKeepaliveTimer(session) {
  if (!session?.keepalive) return;
  if (session.keepalive.timer) {
    clearInterval(session.keepalive.timer);
    session.keepalive.timer = null;
  }
}

function triggerBastionKeepalive(sessionId, source = 'auto') {
  const session = findLiveSessionById(sessionId);
  if (!session || session.closed || !session.isBastion) {
    throw new Error('堡垒机会话不可用');
  }

  if (session.uploading || session.syncingAssets) {
    return appendBastionKeepaliveLog(session, {
      source,
      status: 'skipped',
      method: session.syncingAssets ? '拉取资产中跳过' : '文件上传中跳过',
      detail: session.syncingAssets
        ? '当前正在自动翻页拉取 GateShell 资产清单，已暂缓本次保活'
        : '当前正在通过终端通道上传文件，已暂缓本次保活'
    });
  }

  const state = session.bastionState || '';
  if (state === 'authenticating' || state === 'waiting-sms' || state === 'switching-asset') {
    return appendBastionKeepaliveLog(session, {
      source,
      status: 'skipped',
      method: '等待阶段跳过',
      detail: state === 'waiting-sms'
        ? '当前正在等待输入短信验证码，已跳过本次保活'
        : '当前正在认证或切换资产中，已跳过本次保活'
    });
  }

  const cols = Math.max(20, Number(session.lastCols) || 120);
  const rows = Math.max(8, Number(session.lastRows) || 32);

  try {
    if (session.stream && typeof session.stream.setWindow === 'function') {
      session.stream.setWindow(rows, cols, 0, 0);
    } else if (session.pty && typeof session.pty.resize === 'function') {
      session.pty.resize(cols, rows);
    }

    if (state === 'gateshell-menu') {
      if (session.stream) {
        session.stream.write('\x0c');
      } else if (session.pty) {
        session.pty.write('\x0c');
      }
      return appendBastionKeepaliveLog(session, {
        source,
        status: 'ok',
        method: 'GateShell 菜单刷新',
        location: 'GateShell 菜单',
        detail: '已发送窗口重绘与 Ctrl+L 菜单刷新，重置堡垒机空闲计时'
      });
    }

    const assetLabel = session.currentAsset?.name || session.currentAsset?.assetName || '目标资产';
    return appendBastionKeepaliveLog(session, {
      source,
      status: 'ok',
      method: '无感窗口保活',
      location: `资产: ${assetLabel}`,
      detail: '当前位于目标资产内，已发送无感窗口保活信号（不注入任何字符）'
    });
  } catch (error) {
    return appendBastionKeepaliveLog(session, {
      source,
      status: 'error',
      method: '保活异常',
      detail: error.message || '发送保活信号失败'
    });
  }
}

function configureBastionKeepalive(sessionId, options = {}) {
  const session = findLiveSessionById(sessionId);
  if (!session || session.closed || !session.isBastion || !session.keepalive) {
    throw new Error('堡垒机会话不可用');
  }

  const prevEnabled = Boolean(session.keepalive.enabled);
  const nextEnabled = options.enabled !== undefined ? Boolean(options.enabled) : prevEnabled;
  const nextInterval = options.intervalSec !== undefined
    ? Math.min(Math.max(Number.parseInt(options.intervalSec, 10) || 180, 30), 1800)
    : session.keepalive.intervalSec;

  session.keepalive.enabled = nextEnabled;
  session.keepalive.intervalSec = nextInterval;
  stopBastionKeepaliveTimer(session);

  if (nextEnabled) {
    session.keepalive.timer = setInterval(() => {
      if (session.closed) {
        stopBastionKeepaliveTimer(session);
        return;
      }
      try {
        triggerBastionKeepalive(session.id, 'auto');
      } catch (error) {
        // ignore
      }
    }, nextInterval * 1000);
  }

  if (options.silent !== true) {
    appendBastionKeepaliveLog(session, {
      source: 'config',
      status: 'info',
      method: nextEnabled ? '启用自动保活' : '暂停自动保活',
      detail: nextEnabled
        ? `已开启自动保活，每 ${nextInterval} 秒执行一次`
        : '已手动关闭自动保活'
    });
  }

  return getBastionKeepaliveSnapshot(session);
}

const BASTION_UPLOAD_MAX_BYTES = 100 * 1024 * 1024; // 100 MB

function quotePosixPathAllowTilde(remotePath) {
  const trimmed = String(remotePath || '').trim();
  if (!trimmed) return "''";
  if (trimmed === '~') return '"$HOME"';
  if (trimmed.startsWith('~/')) {
    return `"$HOME/"${quotePosixShellArg(trimmed.slice(2))}`;
  }
  return quotePosixShellArg(trimmed);
}

function resolveBastionRemoteFilePath(uploadItem = {}, fileName = 'file') {
  const safeName = path.posix.basename(String(fileName || 'file')) || 'file';
  const explicitRemotePath = String(uploadItem.remotePath || '').trim();
  if (explicitRemotePath) {
    if (explicitRemotePath === '~') return `~/${safeName}`;
    if (explicitRemotePath === '.') return `./${safeName}`;
    if (explicitRemotePath.endsWith('/')) return `${explicitRemotePath}${safeName}`;
    return explicitRemotePath;
  }

  const rawDir = String(uploadItem.targetDirectory || '/tmp').trim() || '/tmp';
  if (rawDir === '~') return `~/${safeName}`;
  if (rawDir === '.') return `./${safeName}`;
  if (rawDir === '/') return `/${safeName}`;
  const cleanDir = rawDir.replace(/\/+$/, '');
  return `${cleanDir}/${safeName}`;
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForSessionOutputRegex(session, regex, timeoutMs = 15000) {
  if (!session.outputListeners) {
    session.outputListeners = new Set();
  }
  return new Promise((resolve, reject) => {
    let buffer = '';
    let settled = false;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      session.outputListeners?.delete(onChunk);
    };

    const onChunk = (chunk) => {
      if (settled) return;
      buffer += stripAnsiCodes(chunk);
      if (buffer.length > 32768) {
        buffer = buffer.slice(buffer.length - 32768);
      }
      const match = regex.exec(buffer);
      if (match) {
        settled = true;
        cleanup();
        resolve(match);
      }
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('等待目标终端响应超时'));
    }, timeoutMs);

    session.outputListeners.add(onChunk);
  });
}

async function writeToBastionTerminal(session, data) {
  if (!session || session.closed) {
    throw new Error('堡垒机会话已断开');
  }
  if (session.stream) {
    const ok = session.stream.write(data);
    if (!ok && typeof session.stream.once === 'function') {
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 15000);
        session.stream.once('drain', () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    return;
  }
  if (session.pty) {
    session.pty.write(data);
    return;
  }
  throw new Error('堡垒机终端输出流不可用');
}

async function uploadLocalFileToBastionSession(sessionId, uploadItem) {
  const session = findLiveSessionById(sessionId);
  const uploadId = uploadItem.uploadId || generateSshUploadId();
  const localPath = String(uploadItem.localPath || '');
  const fileName = String(uploadItem.fileName || path.basename(localPath) || 'file');

  if (!session || session.closed || !session.isBastion || (!session.stream && !session.pty)) {
    const message = '堡垒机会话不可用，无法上传文件';
    broadcastSshUploadEvent(sessionId, {
      uploadId,
      source: uploadItem.source || 'ui',
      fileName,
      localPath,
      status: 'error',
      progress: 0,
      message
    });
    return { success: false, uploadId, fileName, localPath, error: message };
  }

  const bState = session.bastionState || '';
  if (bState === 'authenticating' || bState === 'waiting-sms' || bState === 'switching-asset') {
    const message = '请先完成堡垒机认证并进入目标机器后再上传文件';
    broadcastSshUploadEvent(sessionId, {
      uploadId,
      source: uploadItem.source || 'ui',
      fileName,
      localPath,
      status: 'error',
      progress: 0,
      message
    });
    return { success: false, uploadId, fileName, localPath, error: message };
  }
  if (bState === 'gateshell-menu') {
    const message = '当前停留在 GateShell 菜单，请先进入一台目标机器后再上传文件';
    broadcastSshUploadEvent(sessionId, {
      uploadId,
      source: uploadItem.source || 'ui',
      fileName,
      localPath,
      status: 'error',
      progress: 0,
      message
    });
    return { success: false, uploadId, fileName, localPath, error: message };
  }

  let localStat = null;
  try {
    localStat = await fs.promises.stat(localPath);
  } catch (error) {
    const message = `读取本地文件失败: ${error.message}`;
    broadcastSshUploadEvent(sessionId, {
      uploadId,
      source: uploadItem.source || 'ui',
      fileName,
      localPath,
      status: 'error',
      progress: 0,
      message
    });
    return { success: false, uploadId, fileName, localPath, error: message };
  }

  if (!localStat.isFile()) {
    const message = `仅支持上传文件: ${fileName}`;
    broadcastSshUploadEvent(sessionId, {
      uploadId,
      source: uploadItem.source || 'ui',
      fileName,
      localPath,
      status: 'error',
      progress: 0,
      message
    });
    return { success: false, uploadId, fileName, localPath, error: message };
  }

  if (localStat.size > BASTION_UPLOAD_MAX_BYTES) {
    const message = `文件 ${fileName} 超过堡垒机终端通道单文件上限 (100MB)`;
    broadcastSshUploadEvent(sessionId, {
      uploadId,
      source: uploadItem.source || 'ui',
      fileName,
      localPath,
      totalBytes: localStat.size,
      status: 'error',
      progress: 0,
      message
    });
    return { success: false, uploadId, fileName, localPath, error: message };
  }

  const remotePath = resolveBastionRemoteFilePath(uploadItem, fileName);
  const backupExisting = Boolean(uploadItem.backupExisting);
  const createDirs = uploadItem.createDirs !== false;
  const overwrite = uploadItem.overwrite !== false;
  const parsedMode = parseRemoteFileMode(uploadItem.mode);
  const token = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const tempB64 = `/tmp/.todox_up_${token}.b64`;
  const eofMarker = `__TODOX_EOF_${token}__`;

  let enteredHeredoc = false;
  let disabledEcho = false;
  session.uploading = true;

  try {
    broadcastSshUploadEvent(sessionId, {
      uploadId,
      source: uploadItem.source || 'ui',
      fileName,
      localPath,
      remotePath,
      totalBytes: localStat.size,
      transferredBytes: 0,
      progress: 1,
      status: 'uploading',
      message: `正在压缩并准备终端通道上传 ${fileName}...`
    });

    const rawBuffer = await fs.promises.readFile(localPath);
    const localSha256 = crypto.createHash('sha256').update(rawBuffer).digest('hex');
    const gzBuffer = zlib.gzipSync(rawBuffer, { level: 6 });
    const base64Text = gzBuffer.toString('base64');

    const b64Lines = [];
    for (let offset = 0; offset < base64Text.length; offset += 76) {
      b64Lines.push(base64Text.slice(offset, offset + 76));
    }

    // 1. 检测目标 Shell 就绪并关闭回显（防止终端被大量 base64 刷屏）
    const readyPromise = waitForSessionOutputRegex(
      session,
      new RegExp(`__TODOX_RDY_${token}__`),
      8000
    );
    await writeToBastionTerminal(
      session,
      `stty -echo 2>/dev/null; printf '%s%s\\n' '__TODOX_RDY_' '${token}__'\r`
    );
    disabledEcho = true;
    try {
      await readyPromise;
    } catch (readyErr) {
      throw new Error('目标终端未响应上传指令，请确认当前处于目标机 Shell 提示符下（而非菜单或 vim/top 等全屏程序）');
    }

    // 2. 启动 heredoc 写入临时 base64 文件
    await writeToBastionTerminal(
      session,
      `cat << '${eofMarker}' > ${quotePosixShellArg(tempB64)}\r`
    );
    enteredHeredoc = true;
    await sleepMs(60);

    // 3. 分片流式写入 base64（每片 24 行 ≈ 1.8KB，避免超过内核 TTY 缓冲区）
    const linesPerChunk = 24;
    const totalLines = Math.max(b64Lines.length, 1);
    let sentLines = 0;
    let lastReportAt = 0;

    for (let i = 0; i < b64Lines.length; i += linesPerChunk) {
      if (session.closed) {
        throw new Error('上传过程中堡垒机会话已断开');
      }
      const slice = b64Lines.slice(i, i + linesPerChunk).join('\n') + '\n';
      await writeToBastionTerminal(session, slice);
      sentLines = Math.min(b64Lines.length, i + linesPerChunk);

      const now = Date.now();
      if (now - lastReportAt >= 120 || sentLines === b64Lines.length) {
        lastReportAt = now;
        const ratio = sentLines / totalLines;
        const progress = Math.min(92, Math.max(2, Number((2 + ratio * 90).toFixed(1))));
        const transferredBytes = Math.round(localStat.size * ratio);
        broadcastSshUploadEvent(sessionId, {
          uploadId,
          source: uploadItem.source || 'ui',
          fileName,
          localPath,
          remotePath,
          totalBytes: localStat.size,
          transferredBytes,
          progress,
          status: 'uploading',
          message: `终端通道传输中 ${fileName} (${progress}%)`
        });
      }

      await sleepMs(25);
    }

    // 4. 结束 heredoc
    await writeToBastionTerminal(session, `\n${eofMarker}\r`);
    enteredHeredoc = false;
    await sleepMs(80);

    broadcastSshUploadEvent(sessionId, {
      uploadId,
      source: uploadItem.source || 'ui',
      fileName,
      localPath,
      remotePath,
      totalBytes: localStat.size,
      transferredBytes: localStat.size,
      progress: 95,
      status: 'uploading',
      message: `正在目标机解压并校验 SHA-256...`
    });

    // 5. 远端解压、可选备份、权限设置、SHA-256 校验并清理临时文件 + 恢复回显
    const quotedTarget = quotePosixPathAllowTilde(remotePath);
    const quotedTemp = quotePosixShellArg(tempB64);
    const backupTs = formatBackupTimestamp();
    const mkdirSnippet = createDirs
      ? `mkdir -p "$_d" || { printf '%s%s:mkdir_failed\\n' '__TODOX_ERR_' '${token}__'; exit 1; }; `
      : '';
    const existsSnippet = backupExisting
      ? `if [ -f "$_t" ]; then _b="$_t.bak-${backupTs}"; cp -p "$_t" "$_b" || { printf '%s%s:backup_failed\\n' '__TODOX_ERR_' '${token}__'; exit 1; }; fi; `
      : (!overwrite
        ? `if [ -e "$_t" ]; then printf '%s%s:target_exists\\n' '__TODOX_ERR_' '${token}__'; exit 1; fi; `
        : '');
    const chmodSnippet = parsedMode !== null
      ? `chmod ${parsedMode.toString(8)} "$_t" 2>/dev/null || true; `
      : '';

    const finishCmd = [
      `( _t=${quotedTarget}; _d=$(dirname "$_t"); _b=""; `,
      mkdirSnippet,
      `if [ -d "$_t" ]; then printf '%s%s:target_is_dir\\n' '__TODOX_ERR_' '${token}__'; exit 1; fi; `,
      existsSnippet,
      `(base64 -d ${quotedTemp} 2>/dev/null || base64 -D ${quotedTemp} 2>/dev/null) | gzip -dc > "$_t.todox.tmp" `,
      `&& mv -f "$_t.todox.tmp" "$_t" `,
      `&& { ${chmodSnippet}true; } `,
      `&& _h=$( (sha256sum "$_t" 2>/dev/null || shasum -a 256 "$_t" 2>/dev/null) | awk '{print $1}' ) `,
      `&& printf '%s%s:%s|%s\\n' '__TODOX_OK_' '${token}__' "$_h" "$_b" `,
      `|| { rm -f "$_t.todox.tmp"; printf '%s%s:decode_failed\\n' '__TODOX_ERR_' '${token}__'; } ); `,
      `rm -f ${quotedTemp}; stty echo 2>/dev/null\r`
    ].join('');

    const resultPromise = waitForSessionOutputRegex(
      session,
      new RegExp(`__TODOX_(OK|ERR)_${token}__:([^\\r\\n]*)`),
      90000
    );
    await writeToBastionTerminal(session, finishCmd);
    disabledEcho = false;

    const match = await resultPromise;
    const outcome = match[1];
    const detail = String(match[2] || '').trim();

    if (outcome === 'ERR') {
      const errMap = {
        mkdir_failed: `无法创建远端目录 (${remotePath})`,
        target_is_dir: `目标路径是一个目录，无法作为文件写入: ${remotePath}`,
        target_exists: `远端文件已存在且未开启覆盖: ${remotePath}`,
        backup_failed: `备份旧文件失败: ${remotePath}`,
        decode_failed: '远端 base64/gzip 解码写入失败（请确认目标机存在 base64 与 gzip 命令且磁盘空间充足）'
      };
      throw new Error(errMap[detail] || `远端写入失败: ${detail || '未知错误'}`);
    }

    const [remoteHashRaw = '', backupPathRaw = ''] = detail.split('|');
    const remoteHash = remoteHashRaw.trim().toLowerCase();
    const backupPath = backupPathRaw.trim();

    if (remoteHash && remoteHash !== localSha256) {
      throw new Error(`SHA-256 校验不一致（本地 ${localSha256.slice(0, 12)} ≠ 远端 ${remoteHash.slice(0, 12)}）`);
    }

    const doneMessage = backupPath
      ? `已上传 ${fileName} -> ${remotePath}（SHA-256 校验通过，旧文件已备份至 ${backupPath}）`
      : `已上传 ${fileName} -> ${remotePath}（SHA-256 校验通过）`;

    broadcastSshUploadEvent(sessionId, {
      uploadId,
      source: uploadItem.source || 'ui',
      fileName,
      localPath,
      remotePath,
      backupPath,
      sha256: localSha256,
      totalBytes: localStat.size,
      transferredBytes: localStat.size,
      progress: 100,
      status: 'completed',
      message: doneMessage
    });

    return {
      success: true,
      uploadId,
      fileName,
      localPath,
      remotePath,
      backupPath,
      sha256: localSha256,
      totalBytes: localStat.size
    };
  } catch (error) {
    if (!session.closed) {
      try {
        if (enteredHeredoc) {
          await writeToBastionTerminal(session, `\x03\rrm -f ${quotePosixShellArg(tempB64)} 2>/dev/null; stty echo 2>/dev/null\r`);
        } else if (disabledEcho) {
          await writeToBastionTerminal(session, `\rstty echo 2>/dev/null\r`);
        }
      } catch (recoverErr) {
        // ignore
      }
    }

    const errorMessage = `上传 ${fileName} 失败: ${error.message}`;
    broadcastSshUploadEvent(sessionId, {
      uploadId,
      source: uploadItem.source || 'ui',
      fileName,
      localPath,
      remotePath,
      totalBytes: localStat?.size || 0,
      progress: 0,
      status: 'error',
      message: errorMessage
    });
    return {
      success: false,
      uploadId,
      fileName,
      localPath,
      remotePath,
      error: error.message
    };
  } finally {
    session.uploading = false;
  }
}

function queueBastionSessionUploads(sessionId, localPaths, options = {}) {
  const session = findLiveSessionById(sessionId);
  if (!session || session.closed || !session.isBastion) {
    throw new Error('堡垒机会话不可用');
  }

  const targetDirectory = String(options.targetDirectory || '/tmp').trim() || '/tmp';
  const remotePath = String(options.remotePath || '').trim();
  const overwrite = options.overwrite !== false;
  const backupExisting = Boolean(options.backupExisting);
  const createDirs = options.createDirs !== false;
  const mode = options.mode;
  const source = String(options.source || 'ui');

  const uploadItems = localPaths.map((localPath) => ({
    uploadId: generateSshUploadId(),
    localPath,
    fileName: path.basename(localPath),
    targetDirectory,
    remotePath: localPaths.length === 1 ? remotePath : '',
    overwrite,
    backupExisting,
    createDirs,
    mode,
    source
  }));

  uploadItems.forEach((item) => {
    broadcastSshUploadEvent(sessionId, {
      uploadId: item.uploadId,
      source,
      fileName: item.fileName,
      localPath: item.localPath,
      remotePath: resolveBastionRemoteFilePath(item, item.fileName),
      progress: 0,
      status: 'queued',
      message: `排队等待上传 ${item.fileName}`
    });
  });

  const runUploads = async () => {
    const results = [];
    for (const item of uploadItems) {
      const res = await uploadLocalFileToBastionSession(sessionId, item);
      results.push(res);
    }
    return results;
  };

  const previousQueue = session.uploadQueue || Promise.resolve();
  const currentTaskPromise = previousQueue
    .catch(() => {})
    .then(runUploads);

  session.uploadQueue = currentTaskPromise.catch(() => {});

  if (options.waitForCompletion) {
    return currentTaskPromise.then((results) => ({
      acceptedCount: uploadItems.length,
      results
    }));
  }

  return uploadItems.length;
}

async function syncBastionAssetsFromGateShell(sessionId, options = {}) {
  const session = findLiveSessionById(sessionId);
  if (!session || session.closed || !session.isBastion) {
    throw new Error('堡垒机会话不可用，请先激活 GateShell');
  }
  if (!session.stream && !session.pty) {
    throw new Error('堡垒机终端通道未就绪');
  }
  if (session.syncingAssets) {
    throw new Error('正在从 GateShell 拉取资产列表，请稍候');
  }
  if (session.bastionState !== 'gateshell-menu') {
    throw new Error(
      session.bastionState === 'in-asset'
        ? '当前位于目标机器内，请先点击「返回菜单」回到 GateShell 列表后再拉取资产'
        : '请先完成 GateShell 认证进入资产菜单后再拉取资产'
    );
  }
  if (!db || !session.bastionConnectionId) {
    throw new Error('当前会话未绑定堡垒机配置，无法保存资产');
  }

  const bastionId = String(session.bastionConnectionId);
  session.syncingAssets = true;

  const collectedMap = new Map();
  let knownTotal = 0;
  let lastChunkAt = Date.now();

  const ingestText = (text) => {
    if (!text) return 0;
    const parsed = parseGateShellMenuAssets(text);
    if (parsed.totalCount > knownTotal) {
      knownTotal = parsed.totalCount;
    }
    let added = 0;
    for (const item of parsed.assets) {
      if (!collectedMap.has(item.assetName)) {
        added += 1;
      }
      collectedMap.set(item.assetName, item);
    }
    return added;
  };

  if (!session.outputListeners) {
    session.outputListeners = new Set();
  }
  let rollingBuffer = '';
  const onChunk = (chunk) => {
    lastChunkAt = Date.now();
    rollingBuffer += String(chunk || '');
    if (rollingBuffer.length > 65536) {
      rollingBuffer = rollingBuffer.slice(rollingBuffer.length - 65536);
    }
    ingestText(rollingBuffer);
  };
  session.outputListeners.add(onChunk);

  try {
    broadcastSshSessionEvent({
      type: 'notice',
      sessionId: session.id,
      connectionId: session.connectionId || '',
      message: '正在从 GateShell 自动扫描并拉取全部资产列表...'
    });

    ingestText(session.recentOutput || '');

    if (collectedMap.size === 0) {
      await writeToBastionTerminal(session, '\x0c');
      await sleepMs(480);
      ingestText(rollingBuffer);
    }

    const waitQuietAfterKey = async (ms = 360) => {
      const start = Date.now();
      await sleepMs(ms);
      while (Date.now() - lastChunkAt < 120 && Date.now() - start < ms + 320) {
        await sleepMs(60);
      }
    };

    const getIndexRange = () => {
      let minIdx = Infinity;
      let maxIdx = 0;
      for (const item of collectedMap.values()) {
        if (item.index < minIdx) minIdx = item.index;
        if (item.index > maxIdx) maxIdx = item.index;
      }
      return { minIdx: minIdx === Infinity ? 0 : minIdx, maxIdx };
    };

    const paginateDirection = async (dir) => {
      const pageKey = dir === 'down' ? '\x1b[6~' : '\x1b[5~';
      const stepKey = dir === 'down' ? '\x1b[B' : '\x1b[A';
      let useArrowFallback = false;
      let stagnantRounds = 0;

      for (let step = 0; step < 26; step += 1) {
        if (session.closed) break;
        if (knownTotal > 0 && collectedMap.size >= knownTotal) break;

        const beforeCount = collectedMap.size;
        const beforeRange = getIndexRange();
        rollingBuffer = '';

        if (!useArrowFallback) {
          await writeToBastionTerminal(session, pageKey);
          await waitQuietAfterKey(380);
        } else {
          await writeToBastionTerminal(session, stepKey.repeat(16));
          await waitQuietAfterKey(420);
        }

        const afterCount = collectedMap.size;
        const afterRange = getIndexRange();
        const madeProgress =
          afterCount > beforeCount ||
          (dir === 'down' && afterRange.maxIdx > beforeRange.maxIdx) ||
          (dir === 'up' && afterRange.minIdx < beforeRange.minIdx);

        if (madeProgress) {
          stagnantRounds = 0;
        } else if (!useArrowFallback && step === 0) {
          useArrowFallback = true;
          stagnantRounds = 0;
        } else {
          stagnantRounds += 1;
          if (stagnantRounds >= 2) break;
        }
      }
    };

    if (knownTotal === 0 || collectedMap.size < knownTotal) {
      await paginateDirection('down');
    }
    if (knownTotal > 0 && collectedMap.size < knownTotal) {
      await paginateDirection('up');
    }

    const discovered = Array.from(collectedMap.values()).sort((a, b) => a.index - b.index);
    if (discovered.length === 0) {
      throw new Error('未在当前 GateShell 界面识别到资产列表，请确认停留在 GateShell 列表菜单后重试');
    }

    const existingAll = db.getSshConnections() || [];
    const existingByAssetName = new Map();
    for (const item of existingAll) {
      if (item && item.connectionType === 'bastion-asset' && String(item.bastionId || '') === bastionId && item.assetName) {
        existingByAssetName.set(String(item.assetName).trim(), item);
      }
    }

    const now = new Date().toISOString();
    let createdCount = 0;
    let updatedCount = 0;
    let unchangedCount = 0;

    for (const asset of discovered) {
      const existing = existingByAssetName.get(asset.assetName);
      if (existing) {
        const nextHost = asset.host || existing.host || asset.assetName;
        const nextNote = existing.note || asset.note || '';
        const needUpdate = nextHost !== existing.host || nextNote !== (existing.note || '');
        if (needUpdate) {
          db.updateSshConnection(existing.id, {
            host: nextHost,
            note: nextNote,
            updatedAt: now
          });
          updatedCount += 1;
        } else {
          unchangedCount += 1;
        }
      } else {
        const newAssetId = `ssh_asset_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const assetPayload = normalizeSshConnectionPayload({
          id: newAssetId,
          name: asset.alias || asset.assetName,
          host: asset.host || asset.assetName,
          port: asset.port || 22,
          username: asset.username || 'root',
          note: asset.note || '',
          connectionType: 'bastion-asset',
          bastionType: 'gateshell',
          bastionId,
          assetName: asset.assetName
        });
        db.addSshConnection({
          ...normalizeSshConnectionForStorage(assetPayload),
          createdAt: now,
          updatedAt: now
        });
        createdCount += 1;
      }
    }

    const summary = `已从 GateShell 拉取 ${discovered.length}${knownTotal ? `/${knownTotal}` : ''} 台机器（新增 ${createdCount}，更新 ${updatedCount}，保留已有 ${unchangedCount}）`;
    broadcastSshSessionEvent({
      type: 'bastion-assets-synced',
      sessionId: session.id,
      connectionId: session.connectionId || '',
      bastionConnectionId: bastionId,
      auto: Boolean(options.auto),
      discoveredCount: discovered.length,
      totalCount: knownTotal || discovered.length,
      createdCount,
      updatedCount,
      unchangedCount,
      message: summary
    });
    broadcastSshSessionEvent({
      type: 'notice',
      sessionId: session.id,
      connectionId: session.connectionId || '',
      message: summary
    });

    return {
      success: true,
      discoveredCount: discovered.length,
      totalCount: knownTotal || discovered.length,
      createdCount,
      updatedCount,
      unchangedCount,
      message: summary
    };
  } finally {
    session.outputListeners?.delete(onChunk);
    session.syncingAssets = false;
  }
}

function createNativeSshSession(connection, options = {}) {
  const resolved = resolveBastionConnectionProfile(connection);
  const effectiveProfile = resolved.isBastion ? resolved.bastion : resolved.direct;

  if (resolved.isBastion && !options.forceNew && effectiveProfile.id) {
    const reusable = findReusableBastionSession(effectiveProfile.id);
    if (reusable) {
      let switched = null;
      if (resolved.initialAsset) {
        switched = switchBastionSessionAsset(reusable.id, resolved.initialAsset);
      }
      return {
        reused: true,
        sessionId: reusable.id,
        title: reusable.title || effectiveProfile.name || effectiveProfile.host,
        target: reusable.target || formatSshSessionTarget(effectiveProfile),
        username: reusable.profile?.username || effectiveProfile.username,
        host: reusable.profile?.host || effectiveProfile.host,
        port: reusable.profile?.port || effectiveProfile.port,
        connectionId: reusable.connectionId || effectiveProfile.id || '',
        isBastion: true,
        bastionConnectionId: reusable.bastionConnectionId || effectiveProfile.id || '',
        bastionState: reusable.bastionState || 'gateshell-menu',
        currentAsset: reusable.currentAsset || null,
        switched
      };
    }
  }

  const normalized = normalizeSshConnectionPayload(effectiveProfile, {
    validateKeyPath: !resolved.isBastion,
    requireName: false
  });

  if (normalized.proxyType === 'socks5') {
    throw new Error('原生 SSH 暂不支持 SOCKS5 代理，请改用应用内 SSH 或系统终端');
  }

  const command = process.platform === 'win32' ? 'ssh.exe' : 'ssh';
  const args = buildNativeSshArgs(normalized);
  const sessionId = generateSshSessionId();
  const target = formatSshSessionTarget(normalized);
  const title = normalized.name || normalized.host;
  const terminalProcess = pty.spawn(command, args, {
    name: APP_TERMINAL_TERM,
    cols: 120,
    rows: 32,
    cwd: process.cwd(),
    env: {
      ...process.env,
      TERM: APP_TERMINAL_TERM
    }
  });

  const sessionRecord = {
    id: sessionId,
    pty: terminalProcess,
    cwd: process.cwd(),
    dataDisposable: null,
    exitDisposable: null,
    pathRequests: [],
    closed: false,
    kind: 'native-ssh',
    title,
    target,
    status: 'connected',
    message: `原生 SSH 已启动：${target}`,
    connectionId: normalized.id || '',
    recentOutput: '',
    isBastion: false,
    bastionConnectionId: '',
    bastionState: '',
    currentAsset: null,
    bastionAutomator: null,
    profile: {
      ...normalized,
      password: '',
      totpSecret: '',
      assetPassword: ''
    }
  };

  if (resolved.isBastion) {
    attachBastionAutomatorToSession(sessionRecord, resolved.bastion, resolved.initialAsset, 'native');
  }

  const dataDisposable = terminalProcess.onData((data) => {
    const text = String(data);
    appendSshSessionOutput(sessionRecord, text);
    if (sessionRecord.bastionAutomator) {
      sessionRecord.bastionAutomator.handleChunk(text);
    }
    broadcastSshSessionEvent({
      type: 'data',
      sessionId,
      connectionId: normalized.id || '',
      data: text
    });
  });

  const exitDisposable = terminalProcess.onExit(({ exitCode }) => {
    finalizeCmdSession(sessionId, { reason: 'process-close', code: exitCode });
  });

  sessionRecord.dataDisposable = dataDisposable;
  sessionRecord.exitDisposable = exitDisposable;
  cmdSessions.set(sessionId, sessionRecord);

  broadcastSshSessionEvent({
    type: 'status',
    status: 'connected',
    sessionId,
    connectionId: normalized.id || '',
    message: sessionRecord.message
  });

  if (db && normalized.id) {
    db.touchSshConnection(normalized.id, new Date().toISOString());
  }
  if (db && resolved.initialAsset?.id) {
    db.touchSshConnection(resolved.initialAsset.id, new Date().toISOString());
  }

  return {
    reused: false,
    sessionId,
    title,
    target,
    username: normalized.username,
    host: normalized.host,
    port: normalized.port,
    connectionId: normalized.id || '',
    isBastion: Boolean(resolved.isBastion),
    bastionConnectionId: resolved.isBastion ? (normalized.id || '') : '',
    bastionState: sessionRecord.bastionState || ''
  };
}

function requestCmdSessionPath(sessionId) {
  const session = cmdSessions.get(String(sessionId));
  if (!session || session.closed || !session.pty) {
    throw new Error('CMD 会话不可用');
  }

  return new Promise((resolve, reject) => {
    const markerPrefix = `__CODEX_CWD__${Date.now()}__`;
    const timer = setTimeout(() => {
      session.pathRequests = (session.pathRequests || []).filter(item => item.markerPrefix !== markerPrefix);
      reject(new Error('读取当前路径超时'));
    }, 3000);

    session.pathRequests = session.pathRequests || [];
    session.pathRequests.push({
      markerPrefix,
      buffer: '',
      timer,
      resolve,
      reject
    });

    if (process.platform === 'win32') {
      session.pty.write(`for %I in (.) do @echo ${markerPrefix}%~fI__END__\r`);
    } else {
      session.pty.write(`printf "${markerPrefix}%s__END__\\n" "$PWD"\r`);
    }
  });
}

function buildEmbeddedSshOptions(connection) {
  const normalized = normalizeSshConnectionPayload(connection, {
    validateKeyPath: false,
    requireName: false
  });

  const isBastion = normalized.connectionType === 'bastion';
  const username = normalized.username || os.userInfo().username;
  const password = normalized.password;
  const passphrase = String(connection.passphrase || '').trim();
  const proxyPassword = String(connection.proxyPassword || connection.proxy_password || '').trim();

  const connectOptions = {
    host: normalized.host,
    port: normalized.port,
    username,
    tryKeyboard: true,
    readyTimeout: isBastion ? 180000 : 25000,
    // 堡垒机 (如 SSHD_0.9.8 / GateShell) 不响应 keepalive@openssh.com 全局请求，
    // 关闭 ssh2 协议层 keepaliveInterval 避免 30 秒超时自杀，改用底层 TCP KeepAlive + 应用层保活。
    keepaliveInterval: isBastion ? 0 : 10000,
    keepaliveCountMax: 3
  };

  const hasPrivateKey = normalized.privateKeyPath && fs.existsSync(normalized.privateKeyPath);

  if (hasPrivateKey && !isBastion) {
    connectOptions.privateKey = fs.readFileSync(normalized.privateKeyPath);
    if (passphrase) {
      connectOptions.passphrase = passphrase;
    }
  } else if (password) {
    connectOptions.password = password;
  } else if (normalized.privateKeyPath && !isBastion) {
    throw new Error('私钥文件不存在');
  } else if (!isBastion) {
    throw new Error('应用内 SSH 连接需要密码或私钥');
  }

  return {
    normalized: {
      ...normalized,
      username
    },
    connectOptions,
    proxyPassword
  };
}

async function createSocksProxySocket(connection, proxyPassword) {
  const result = await SocksClient.createConnection({
    proxy: {
      host: connection.proxyHost,
      port: connection.proxyPort,
      type: 5,
      userId: connection.proxyUsername || undefined,
      password: proxyPassword || undefined
    },
    command: 'connect',
    destination: {
      host: connection.host,
      port: connection.port
    },
    timeout: 20000
  });

  return result.socket;
}

const SSH_RECENT_OUTPUT_MAX_CHARS = 65536;

function stripAnsiCodes(text = '') {
  return String(text || '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '');
}

function formatForXtermDisplay(text = '') {
  return String(text || '').replace(/\r?\n/g, '\r\n');
}

function appendSshSessionOutput(session, text) {
  if (!session || !text) return;
  const chunk = String(text);
  const next = `${session.recentOutput || ''}${chunk}`;
  if (session.outputListeners && session.outputListeners.size > 0) {
    for (const listener of Array.from(session.outputListeners)) {
      try {
        listener(chunk);
      } catch (error) {
        // ignore listener errors
      }
    }
  }
  session.recentOutput = next.length > SSH_RECENT_OUTPUT_MAX_CHARS
    ? next.slice(next.length - SSH_RECENT_OUTPUT_MAX_CHARS)
    : next;
}

function resolveTildePathWithHome(candidatePath, homeDir) {
  const trimmed = String(candidatePath || '').trim();
  if (!trimmed) return '';
  if (trimmed === '~') {
    return homeDir || '~';
  }
  if (trimmed.startsWith('~/')) {
    return homeDir ? path.posix.join(homeDir, trimmed.slice(2)) : trimmed;
  }
  return trimmed;
}

function detectTerminalCwdFromChunk(session, text) {
  if (!session || !text) return;
  const raw = String(text);
  let detected = '';

  const osc7Regex = /\x1b\]7;file:\/\/[^/]*([^\x07\x1b]+)(?:\x07|\x1b\\)/g;
  let osc7Match = null;
  while ((osc7Match = osc7Regex.exec(raw)) !== null) {
    try {
      const decoded = decodeURIComponent(osc7Match[1] || '').trim();
      if (decoded.startsWith('/')) {
        detected = path.posix.normalize(decoded);
      }
    } catch (error) {
      // ignore malformed URI
    }
  }

  if (!detected) {
    const oscTitleRegex = /\x1b\][02];([^\x07\x1b]{1,300})(?:\x07|\x1b\\)/g;
    let titleMatch = null;
    while ((titleMatch = oscTitleRegex.exec(raw)) !== null) {
      const title = String(titleMatch[1] || '').trim();
      const colonMatch = /:\s*(~(?:\/[^\r\n\x07\x1b]*)?|\/[^\r\n\x07\x1b]*)\s*$/.exec(title);
      if (colonMatch && colonMatch[1]) {
        detected = resolveTildePathWithHome(colonMatch[1], session.homeDir);
      } else {
        const bracketMatch = /\[[^\]\s]+\s+(~(?:\/[^\]\r\n\x07\x1b]*)?|\/[^\]\r\n\x07\x1b]*)\]\s*$/.exec(title);
        if (bracketMatch && bracketMatch[1]) {
          detected = resolveTildePathWithHome(bracketMatch[1], session.homeDir);
        }
      }
    }
  }

  if (detected && detected !== session.terminalCwd) {
    session.terminalCwd = detected;
    broadcastSshSessionEvent({
      type: 'cwd',
      sessionId: session.id,
      connectionId: session.connectionId || '',
      cwd: detected,
      uploadDir: session.remoteUploadDir || detected || session.homeDir || ''
    });
  }
}

function formatSshSessionTarget(profile = {}) {
  const auth = profile.username ? `${profile.username}@` : '';
  const portSuffix = profile.port && Number(profile.port) !== 22 ? `:${profile.port}` : '';
  return `${auth}${profile.host || ''}${portSuffix}`;
}

function getActiveSshSessionsForRenderer(options = {}) {
  const includeRecentOutput = Boolean(options.includeRecentOutput);
  const sessions = [];
  for (const session of sshSessions.values()) {
    if (!session || session.closed) continue;
    sessions.push({
      sessionId: session.id,
      connectionId: session.connectionId || '',
      title: session.title || session.profile?.name || session.profile?.host || 'SSH',
      target: session.target || formatSshSessionTarget(session.profile),
      username: session.profile?.username || '',
      host: session.profile?.host || '',
      port: session.profile?.port || 22,
      type: 'ssh',
      sessionMode: 'ssh2',
      isBastion: Boolean(session.isBastion),
      isMuxChild: Boolean(session.isMuxChild),
      bastionConnectionId: session.bastionConnectionId || '',
      bastionType: session.bastionType || '',
      bastionState: session.bastionState || '',
      currentAsset: session.currentAsset || null,
      bastionConnectedAt: session.bastionConnectedAt || 0,
      pendingMfa: getPendingMfaForSession(session.id),
      keepalive: session.isBastion ? getBastionKeepaliveSnapshot(session) : null,
      status: session.status || 'connecting',
      message: session.message || '',
      homeDir: session.homeDir || '',
      terminalCwd: session.terminalCwd || '',
      remoteUploadDir: session.remoteUploadDir || '',
      effectiveUploadDir: session.remoteUploadDir || session.terminalCwd || session.homeDir || '',
      recentOutput: includeRecentOutput ? (session.recentOutput || '') : undefined
    });
  }

  for (const session of cmdSessions.values()) {
    if (!session || session.closed || session.kind !== 'native-ssh') continue;
    sessions.push({
      sessionId: session.id,
      connectionId: session.connectionId || '',
      title: session.title || session.profile?.name || session.profile?.host || 'SSH',
      target: session.target || formatSshSessionTarget(session.profile),
      username: session.profile?.username || '',
      host: session.profile?.host || '',
      port: session.profile?.port || 22,
      type: 'ssh-native',
      sessionMode: 'native',
      isBastion: Boolean(session.isBastion),
      isMuxChild: Boolean(session.isMuxChild),
      bastionConnectionId: session.bastionConnectionId || '',
      bastionType: session.bastionType || '',
      bastionState: session.bastionState || '',
      currentAsset: session.currentAsset || null,
      bastionConnectedAt: session.bastionConnectedAt || 0,
      pendingMfa: getPendingMfaForSession(session.id),
      keepalive: session.isBastion ? getBastionKeepaliveSnapshot(session) : null,
      status: session.status || 'connected',
      message: session.message || '',
      homeDir: '',
      terminalCwd: '',
      remoteUploadDir: '',
      effectiveUploadDir: '',
      recentOutput: includeRecentOutput ? (session.recentOutput || '') : undefined
    });
  }

  return sessions;
}

async function setSshSessionUploadDirectory(sessionId, remoteDirectory = '') {
  const session = sshSessions.get(String(sessionId || ''));
  if (!session || session.closed || !session.client) {
    throw new Error('SSH 会话不可用');
  }

  const trimmed = String(remoteDirectory || '').trim();
  if (!trimmed) {
    session.remoteUploadDir = '';
    const effectiveDir = session.terminalCwd || session.homeDir || '';
    broadcastSshSessionEvent({
      type: 'cwd',
      sessionId: session.id,
      connectionId: session.connectionId || '',
      cwd: session.terminalCwd || session.homeDir || '',
      uploadDir: effectiveDir,
      customUploadDir: ''
    });
    return {
      remoteUploadDir: '',
      effectiveUploadDir: effectiveDir
    };
  }

  let sftp = null;
  try {
    sftp = await openSftpChannel(session.client);
    const normalizedDir = await normalizeRemoteSftpPath(session, sftp, trimmed);
    session.remoteUploadDir = normalizedDir;
    broadcastSshSessionEvent({
      type: 'cwd',
      sessionId: session.id,
      connectionId: session.connectionId || '',
      cwd: session.terminalCwd || session.homeDir || '',
      uploadDir: normalizedDir,
      customUploadDir: normalizedDir
    });
    return {
      remoteUploadDir: normalizedDir,
      effectiveUploadDir: normalizedDir
    };
  } finally {
    closeSftpChannel(sftp);
  }
}

async function createEmbeddedSshSession(connection, options = {}) {
  const resolved = resolveBastionConnectionProfile(connection);
  const effectiveConnection = resolved.isBastion ? resolved.bastion : resolved.direct;

  if (resolved.isBastion && !options.forceNew && effectiveConnection.id) {
    const reusable = findReusableBastionSession(effectiveConnection.id);
    if (reusable) {
      let switched = null;
      if (resolved.initialAsset) {
        switched = switchBastionSessionAsset(reusable.id, resolved.initialAsset);
      }
      return {
        reused: true,
        sessionId: reusable.id,
        title: reusable.title || effectiveConnection.name || effectiveConnection.host,
        target: reusable.target || formatSshSessionTarget(effectiveConnection),
        username: reusable.profile?.username || effectiveConnection.username,
        host: reusable.profile?.host || effectiveConnection.host,
        port: reusable.profile?.port || effectiveConnection.port,
        connectionId: reusable.connectionId || effectiveConnection.id || '',
        isBastion: true,
        bastionConnectionId: reusable.bastionConnectionId || effectiveConnection.id || '',
        bastionState: reusable.bastionState || 'gateshell-menu',
        currentAsset: reusable.currentAsset || null,
        switched
      };
    }
  }

  const { normalized, connectOptions, proxyPassword } = buildEmbeddedSshOptions(effectiveConnection);
  const sessionId = generateSshSessionId();
  const client = new SshClient();
  const target = formatSshSessionTarget(normalized);
  const title = normalized.name || normalized.host;

  let resolveReady;
  let rejectReady;
  let readySettled = false;
  const readyPromise = new Promise((resolve, reject) => {
    resolveReady = (val) => {
      if (!readySettled) {
        readySettled = true;
        resolve(val);
      }
    };
    rejectReady = (err) => {
      if (!readySettled) {
        readySettled = true;
        reject(err);
      }
    };
  });
  readyPromise.catch(() => {});

  let resolveWaitingSms;
  const waitingSmsPromise = new Promise((resolve) => {
    resolveWaitingSms = resolve;
  });

  const initialMessage = resolved.isBastion
    ? `正在连接堡垒机 ${normalized.username}@${normalized.host}:${normalized.port}...`
    : `正在连接 ${normalized.username}@${normalized.host}...`;

  const sessionRecord = {
    id: sessionId,
    client,
    stream: null,
    closed: false,
    connectionId: normalized.id || '',
    title,
    target,
    status: 'connecting',
    message: initialMessage,
    isBastion: Boolean(resolved.isBastion),
    bastionConnectionId: resolved.isBastion ? (normalized.id || '') : '',
    bastionType: resolved.isBastion ? (normalized.bastionType || 'gateshell') : '',
    bastionState: resolved.isBastion ? 'authenticating' : '',
    currentAsset: null,
    bastionAutomator: null,
    bastionSecrets: {
      totpSecret: normalized.totpSecret || '',
      totpConfig: normalized.totpConfig || {}
    },
    profile: {
      ...normalized,
      password: '',
      totpSecret: '',
      assetPassword: ''
    },
    homeDir: '',
    terminalCwd: '',
    remoteUploadDir: '',
    recentOutput: '',
    readyPromise,
    waitingSmsPromise,
    notifyWaitingSms: () => resolveWaitingSms({ waitingSms: true, sessionId }),
    uploadQueue: Promise.resolve()
  };

  sshSessions.set(sessionId, sessionRecord);
  registerClientSessionChannel(client, sessionId);

  let passwordPromptAttempts = 0;
  let totpPromptAttempts = 0;
  let lastTotpWindowStart = 0;
  let smsPromptAttempts = 0;

  client.on('keyboard-interactive', async (name, instructions, instructionsLang, prompts, finish) => {
    const liveSession = sshSessions.get(sessionId);
    if (!liveSession || liveSession.closed) {
      finish([]);
      return;
    }

    const promptList = Array.isArray(prompts) ? prompts : [];
    if (promptList.length === 0) {
      finish([]);
      return;
    }

    const answers = [];
    try {
      for (const item of promptList) {
        const promptText = String(item?.prompt || '').trim();
        const kind = classifyInteractivePrompt(promptText);

        if (kind === 'password') {
          if (normalized.password && passwordPromptAttempts === 0) {
            passwordPromptAttempts += 1;
            broadcastSshSessionEvent({
              type: 'notice',
              sessionId,
              connectionId: normalized.id || '',
              message: '已自动响应 SSH 密码认证'
            });
            answers.push(normalized.password);
          } else {
            const inputCode = await createMfaChallenge(sessionId, {
              kind: 'password',
              prompt: promptText || '请输入登录密码',
              title
            });
            answers.push(inputCode);
          }
          continue;
        }

        if (kind === 'totp') {
          const totpCfg = normalizeTotpConfig(normalized.totpConfig);
          const nowSec = Date.now() / 1000;
          const currentWindowStart = Math.floor(nowSec / totpCfg.period) * totpCfg.period;
          const canAutoTotp = normalized.totpSecret && (
            totpPromptAttempts === 0 ||
            (totpPromptAttempts === 1 && currentWindowStart !== lastTotpWindowStart)
          );
          if (canAutoTotp) {
            totpPromptAttempts += 1;
            const inHandshakeConfig = {
              ...totpCfg,
              minValidity: Math.min(totpCfg.minValidity, 3)
            };
            const generated = await generateVerifiedTotp(normalized.totpSecret, inHandshakeConfig, {
              onWait: (waitSec) => {
                broadcastSshSessionEvent({
                  type: 'notice',
                  sessionId,
                  connectionId: normalized.id || '',
                  message: `TOTP 即将刷新，短暂等待 ${waitSec.toFixed(1)} 秒后自动填入...`
                });
              }
            });
            lastTotpWindowStart = generated.windowStart;
            broadcastSshSessionEvent({
              type: 'notice',
              sessionId,
              connectionId: normalized.id || '',
              message: '已自动生成并发送 TOTP 动态验证码'
            });
            answers.push(generated.code);
          } else {
            const inputCode = await createMfaChallenge(sessionId, {
              kind: 'totp',
              prompt: promptText || '请输入 TOTP 动态验证码',
              title,
              isRetry: totpPromptAttempts > 0
            });
            answers.push(inputCode);
          }
          continue;
        }

        if (kind === 'sms') {
          const isRetry = smsPromptAttempts > 0;
          smsPromptAttempts += 1;
          const instrText = String(instructions || '').trim();
          const combinedPrompt = instrText && !promptText.includes(instrText)
            ? `${instrText}\n${promptText || '请输入收到的短信验证码 (SMS)'}`
            : (promptText || '请输入收到的短信验证码 (SMS)');
          liveSession.bastionState = 'waiting-sms';
          liveSession.message = isRetry ? '短信验证码校验未通过，请重新输入...' : '等待输入短信验证码 (SMS)...';
          broadcastSshSessionEvent({
            type: 'bastion-state',
            sessionId,
            connectionId: normalized.id || '',
            bastionConnectionId: liveSession.bastionConnectionId || '',
            bastionState: 'waiting-sms',
            currentAsset: null,
            message: liveSession.message
          });
          liveSession.notifyWaitingSms();

          const smsCode = await createMfaChallenge(sessionId, {
            kind: 'sms',
            prompt: combinedPrompt,
            title,
            timeoutMs: 180000,
            isRetry
          });
          broadcastSshSessionEvent({
            type: 'notice',
            sessionId,
            connectionId: normalized.id || '',
            message: '已提交短信验证码，正在验证...'
          });
          answers.push(smsCode);
          continue;
        }

        const fallbackInput = await createMfaChallenge(sessionId, {
          kind: 'other',
          prompt: promptText || '请输入交互验证信息',
          title
        });
        answers.push(fallbackInput);
      }

      finish(answers);
    } catch (error) {
      finish([]);
      try {
        client.end();
      } catch (closeErr) {
        // ignore
      }
      rejectReady(error);
    }
  });

  client.on('ready', () => {
    const currentSession = sshSessions.get(sessionId);
    if (currentSession) {
      currentSession.status = 'connected';
      currentSession.message = resolved.isBastion
        ? `已连接到堡垒机 ${normalized.username}@${normalized.host}`
        : `已连接到 ${normalized.username}@${normalized.host}`;
    }

    broadcastSshSessionEvent({
      type: 'status',
      status: 'connected',
      sessionId,
      connectionId: normalized.id || '',
      message: currentSession?.message || `已连接到 ${normalized.username}@${normalized.host}`
    });

    if (resolved.isBastion) {
      broadcastSshSessionEvent({
        type: 'mfa-dismiss',
        sessionId,
        reason: 'auth-succeeded'
      });
      try {
        client._sock?.setKeepAlive?.(true, 30000);
        client._sock?.setNoDelay?.(true);
      } catch (e) {
        // ignore
      }
    }

    if (!resolved.isBastion) {
      (async () => {
        let sftp = null;
        try {
          const liveSession = sshSessions.get(sessionId);
          if (!liveSession || liveSession.closed) return;
          sftp = await openSftpChannel(client);
          const homeDir = await resolveSshHomeDirectory(liveSession, sftp);
          if (homeDir && liveSession && !liveSession.closed) {
            if (liveSession.terminalCwd && liveSession.terminalCwd.startsWith('~')) {
              liveSession.terminalCwd = resolveTildePathWithHome(liveSession.terminalCwd, homeDir);
            }
            broadcastSshSessionEvent({
              type: 'cwd',
              sessionId,
              connectionId: normalized.id || '',
              cwd: liveSession.terminalCwd || homeDir,
              uploadDir: liveSession.remoteUploadDir || liveSession.terminalCwd || homeDir
            });
          }
        } catch (e) {
          // ignore SFTP home lookup error
        } finally {
          closeSftpChannel(sftp);
        }
      })();
    }

    client.shell(
      {
        term: APP_TERMINAL_TERM,
        cols: 120,
        rows: 32
      },
      (error, stream) => {
        if (error) {
          const errSession = sshSessions.get(sessionId);
          if (errSession) {
            errSession.status = 'error';
            errSession.message = error.message;
          }
          broadcastSshSessionEvent({
            type: 'status',
            status: 'error',
            sessionId,
            connectionId: normalized.id || '',
            message: error.message
          });
          rejectReady(error);
          try {
            if (!hasOtherClientChannels(client, sessionId)) { client.end(); }
            finalizeSshSession(sessionId, { reason: 'stream-close' });
          } catch (closeError) {
            // ignore
          }
          finalizeSshSession(sessionId, { reason: 'shell-error', error: error.message });
          return;
        }

        const session = findLiveSessionById(sessionId);
        if (!session || session.closed) {
          rejectReady(new Error('SSH 会话已关闭'));
          try {
            stream.end();
          } catch (closeError) {
            // ignore
          }
          try {
            if (!hasOtherClientChannels(client, sessionId)) { client.end(); }
            finalizeSshSession(sessionId, { reason: 'stream-close' });
          } catch (closeError) {
            // ignore
          }
          return;
        }

        session.stream = stream;

        if (resolved.isBastion) {
          attachBastionAutomatorToSession(session, resolved.bastion, resolved.initialAsset, 'ssh2');
          configureBastionKeepalive(session.id, {
            enabled: true,
            intervalSec: session.keepalive?.intervalSec || 60,
            silent: false
          });
        }

        stream.on('data', (chunk) => {
          const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
          appendSshSessionOutput(session, text);
          if (session.bastionAutomator) {
            session.bastionAutomator.handleChunk(text);
          } else {
            detectTerminalCwdFromChunk(session, text);
          }
          broadcastSshSessionEvent({
            type: 'data',
            sessionId,
            connectionId: normalized.id || '',
            data: text
          });
        });

        stream.stderr?.on('data', (chunk) => {
          const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
          appendSshSessionOutput(session, text);
          broadcastSshSessionEvent({
            type: 'data',
            sessionId,
            connectionId: normalized.id || '',
            data: text
          });
        });

        stream.on('close', () => {
          try {
            if (!hasOtherClientChannels(client, sessionId)) { client.end(); }
            finalizeSshSession(sessionId, { reason: 'stream-close' });
          } catch (closeError) {
            // ignore
          }
        });

        if (!resolved.isBastion && normalized.remoteCommand) {
          stream.write(`${normalized.remoteCommand}\n`);
        }

        if (db && normalized.id) {
          db.touchSshConnection(normalized.id, new Date().toISOString());
        }
        if (db && resolved.initialAsset?.id) {
          db.touchSshConnection(resolved.initialAsset.id, new Date().toISOString());
        }

        resolveReady(session);
      }
    );
  });

  client.on('error', (error) => {
    const session = findLiveSessionById(sessionId);
    if (session) {
      session.status = 'error';
      session.message = error.message;
      if (session.isBastion && session.keepalive) {
        appendBastionKeepaliveLog(session, {
          source: 'system',
          status: 'error',
          method: '连接错误',
          detail: error.message || 'SSH 连接发生错误'
        });
      }
    }
    rejectReady(error);
    broadcastSshSessionEvent({
      type: 'status',
      status: 'error',
      sessionId,
      connectionId: normalized.id || '',
      message: error.message
    });
  });

  client.on('close', (hadError) => {
    rejectReady(new Error(hadError ? 'SSH 连接异常关闭' : 'SSH 连接已关闭'));
    for (const sid of Array.from(sharedClientChannels.get(client) || [sessionId])) { finalizeSshSession(sid, { reason: hadError ? 'error' : 'remote-close' }); }
  });

  broadcastSshSessionEvent({
    type: 'status',
    status: 'connecting',
    sessionId,
    connectionId: normalized.id || '',
    message: initialMessage
  });

  if (normalized.proxyType === 'socks5') {
    // SOCKS5 代理在 launchClientConnect 完成 TOTP 时间窗检查后再建立，避免预等待期间代理连接空闲超时
  }

  const launchClientConnect = async () => {
    try {
      if (resolved.isBastion && normalized.totpSecret) {
        const totpCfg = normalizeTotpConfig(normalized.totpConfig);
        const nowSec = Date.now() / 1000;
        const remaining = totpCfg.period - (nowSec % totpCfg.period);
        // 在真正发起 SSH 连接前先等待 TOTP 进入新时间窗，避免连接打开后在 keyboard-interactive 里干等导致堡垒机服务端超时断开！
        if (totpCfg.minValidity > 0 && remaining < totpCfg.minValidity) {
          const targetTs = Date.now() + Math.ceil((remaining + 0.18) * 1000);
          while (!sessionRecord.closed && Date.now() < targetTs) {
            const leftSec = Math.max(0.1, (targetTs - Date.now()) / 1000);
            const waitMsg = `当前 TOTP 仅剩 ${leftSec.toFixed(0)} 秒即将刷新，等待进入新时间窗后自动发起连接...`;
            sessionRecord.message = waitMsg;
            broadcastSshSessionEvent({
              type: 'bastion-state',
              sessionId,
              connectionId: normalized.id || '',
              bastionConnectionId: sessionRecord.bastionConnectionId || '',
              bastionState: 'authenticating',
              currentAsset: null,
              message: waitMsg
            });
            await sleepMs(Math.min(500, Math.max(80, targetTs - Date.now())));
          }
          if (sessionRecord.closed) return;
          const startMsg = '已进入新 TOTP 时间窗（有效期充足），正在发起堡垒机连接...';
          sessionRecord.message = startMsg;
          broadcastSshSessionEvent({
            type: 'notice',
            sessionId,
            connectionId: normalized.id || '',
            message: startMsg
          });
        }
      }

      if (sessionRecord.closed) return;
      if (normalized.proxyType === 'socks5') {
        connectOptions.sock = await createSocksProxySocket(normalized, proxyPassword);
      }
      if (sessionRecord.closed) return;
      client.connect(connectOptions);
    } catch (connectErr) {
      if (!sessionRecord.closed) {
        sessionRecord.status = 'error';
        sessionRecord.message = connectErr.message;
        broadcastSshSessionEvent({
          type: 'status',
          status: 'error',
          sessionId,
          connectionId: normalized.id || '',
          message: connectErr.message
        });
        rejectReady(connectErr);
        finalizeSshSession(sessionId, { reason: 'connect-error', error: connectErr.message });
      }
    }
  };

  void launchClientConnect();

  if (options.waitForReady) {
    await readyPromise;
  }

  return {
    reused: false,
    sessionId,
    title,
    target,
    username: normalized.username,
    host: normalized.host,
    port: normalized.port,
    connectionId: normalized.id || '',
    isBastion: Boolean(resolved.isBastion),
    bastionConnectionId: resolved.isBastion ? (normalized.id || '') : '',
    bastionState: sessionRecord.bastionState || ''
  };
}

function buildRemoteCdExpression(cwdInput) {
  const trimmed = String(cwdInput || '').trim();
  if (!trimmed || trimmed === '.') return '';
  if (trimmed === '~') return 'cd ~';
  if (trimmed.startsWith('~/')) {
    return `cd ~/${quotePosixShellArg(trimmed.slice(2))}`;
  }
  return `cd ${quotePosixShellArg(trimmed)}`;
}

async function execSshSessionCommand(sessionId, options = {}) {
  const session = sshSessions.get(String(sessionId || ''));
  if (!session || session.closed || !session.client) {
    throw new Error('SSH 会话不可用或尚未连接');
  }

  if (session.status === 'connecting' && session.readyPromise) {
    await session.readyPromise;
  }

  const command = String(options.command || '').trim();
  if (!command) {
    throw new Error('要执行的命令不能为空');
  }

  const cwd = String(options.cwd || '').trim();
  const timeoutMs = Math.min(Math.max(Number(options.timeoutMs) || 60000, 1000), 600000);
  const echoToTerminal = options.echoToTerminal !== false;
  const cdExpr = buildRemoteCdExpression(cwd);
  const actualCommand = cdExpr ? `${cdExpr} && ${command}` : command;
  const startedAt = Date.now();
  const maxCaptureChars = 131072;

  if (cwd && cwd.startsWith('/')) {
    session.terminalCwd = path.posix.normalize(cwd);
    broadcastSshSessionEvent({
      type: 'cwd',
      sessionId: session.id,
      connectionId: session.connectionId || '',
      cwd: session.terminalCwd,
      uploadDir: session.remoteUploadDir || session.terminalCwd
    });
  }

  if (echoToTerminal) {
    const headerLine = `\r\n\x1b[36m[MCP]${cwd ? ` (${cwd})` : ''} $ ${command}\x1b[0m\r\n`;
    appendSshSessionOutput(session, headerLine);
    broadcastSshSessionEvent({
      type: 'data',
      sessionId: session.id,
      connectionId: session.connectionId || '',
      data: headerLine
    });
  }

  return new Promise((resolve, reject) => {
    session.client.exec(actualCommand, (error, stream) => {
      if (error) {
        if (echoToTerminal) {
          const errLine = `\x1b[31m[MCP 执行失败] ${error.message}\x1b[0m\r\n`;
          appendSshSessionOutput(session, errLine);
          broadcastSshSessionEvent({
            type: 'data',
            sessionId: session.id,
            connectionId: session.connectionId || '',
            data: errLine
          });
        }
        reject(error);
        return;
      }

      let stdout = '';
      let stderr = '';
      let stdoutTruncated = false;
      let stderrTruncated = false;
      let timedOut = false;
      let finished = false;

      const timer = setTimeout(() => {
        if (finished) return;
        timedOut = true;
        try {
          stream.signal?.('TERM');
        } catch (e) {}
        try {
          stream.close();
        } catch (e) {}
      }, timeoutMs);

      const handleChunk = (chunk, isStderr = false) => {
        const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
        if (!text) return;

        if (isStderr) {
          if (stderr.length < maxCaptureChars) {
            stderr += text.slice(0, maxCaptureChars - stderr.length);
          } else {
            stderrTruncated = true;
          }
        } else {
          if (stdout.length < maxCaptureChars) {
            stdout += text.slice(0, maxCaptureChars - stdout.length);
          } else {
            stdoutTruncated = true;
          }
        }

        if (typeof options.onOutputChunk === 'function') {
          try {
            options.onOutputChunk(text, isStderr);
          } catch (cbErr) {
            // ignore callback errors
          }
        }

        if (echoToTerminal) {
          const displayChunk = formatForXtermDisplay(text);
          appendSshSessionOutput(session, displayChunk);
          broadcastSshSessionEvent({
            type: 'data',
            sessionId: session.id,
            connectionId: session.connectionId || '',
            data: displayChunk
          });
        }
      };

      stream.on('data', (chunk) => handleChunk(chunk, false));
      stream.stderr?.on('data', (chunk) => handleChunk(chunk, true));

      stream.on('close', (code, signal) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        const durationMs = Date.now() - startedAt;
        const exitCode = typeof code === 'number' ? code : (timedOut ? 124 : -1);

        if (echoToTerminal) {
          const needsLeadingNewline = (stdout && !stdout.endsWith('\n')) || (stderr && !stderr.endsWith('\n'));
          const prefix = needsLeadingNewline ? '\r\n' : '';
          const footerLine = timedOut
            ? `${prefix}\x1b[33m[MCP 命令超时] 已超过 ${timeoutMs}ms 中止\x1b[0m\r\n`
            : (exitCode === 0
              ? `${prefix}\x1b[32m[MCP 完成] exitCode=0 (${durationMs}ms)\x1b[0m\r\n`
              : `${prefix}\x1b[31m[MCP 退出] exitCode=${exitCode} (${durationMs}ms)\x1b[0m\r\n`);
          appendSshSessionOutput(session, footerLine);
          broadcastSshSessionEvent({
            type: 'data',
            sessionId: session.id,
            connectionId: session.connectionId || '',
            data: footerLine
          });
        }

        resolve({
          exitCode,
          signal: signal ? String(signal) : '',
          timedOut,
          durationMs,
          stdout: stdoutTruncated ? `${stdout}\n...[stdout 已截断]` : stdout,
          stderr: stderrTruncated ? `${stderr}\n...[stderr 已截断]` : stderr
        });
      });
    });
  });
}

function startToolboxHttpServer() {
  if (toolboxHttpServer) {
    return { success: true, ...toolboxHttpStatus };
  }

  toolboxHttpStatus.lastError = '';
  toolboxHttpServer = http.createServer((req, res) => {
    const url = req.url || '/';
    if (url !== '/set_image') {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, error: 'Not found' }));
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, error: 'Method not allowed' }));
      return;
    }

    const contentType = (req.headers['content-type'] || '').toLowerCase();
    const chunks = [];
    let total = 0;

    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > TOOLBOX_HTTP_MAX_BYTES) {
        res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, error: 'Payload too large' }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const dataUrl = extractDataUrlFromBody(body, contentType);
      if (!dataUrl) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, error: 'Invalid image payload' }));
        return;
      }

      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('toolbox-image-received', {
          dataUrl,
          receivedAt: Date.now(),
          mime: parseMimeFromDataUrl(dataUrl),
          payloadBytes: total
        });
      }

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: true }));
    });
  });

  toolboxHttpServer.on('error', (error) => {
    toolboxHttpStatus.running = false;
    toolboxHttpStatus.lastError = error.message;
    toolboxHttpServer = null;
    broadcastToolboxHttpStatus();
  });

  toolboxHttpServer.listen(TOOLBOX_HTTP_PORT, TOOLBOX_HTTP_HOST, () => {
    toolboxHttpStatus.running = true;
    toolboxHttpStatus.lastError = '';
    broadcastToolboxHttpStatus();
  });

  return { success: true, ...toolboxHttpStatus };
}

function stopToolboxHttpServer() {
  if (!toolboxHttpServer) {
    toolboxHttpStatus.running = false;
    return { success: true, ...toolboxHttpStatus };
  }

  const server = toolboxHttpServer;
  toolboxHttpServer = null;
  toolboxHttpStatus.running = false;
  server.close(() => {
    broadcastToolboxHttpStatus();
  });

  return { success: true, ...toolboxHttpStatus };
}

// 简单的密码加密（Base64 + 混淆）
let isWindowReadyToShow = false;
let isRendererReady = false;

function showMainWindowIfReady() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!isWindowReadyToShow || !isRendererReady) return;
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  // 发送初始状态
  mainWindow.webContents.send('always-on-top-changed', isAlwaysOnTop);
}

function getQuickWindowBounds(heightOverride) {
  const cursorPoint = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursorPoint).workArea;
  const height = heightOverride || QUICK_INPUT_SIZE.height;
  const x = Math.round(display.x + (display.width - QUICK_INPUT_SIZE.width) / 2);
  const y = Math.round(display.y + (display.height - height) / 2);
  return { x, y, width: QUICK_INPUT_SIZE.width, height };
}

function setQuickWindowBounds(bounds) {
  if (!quickWindow || quickWindow.isDestroyed()) return;
  isQuickProgrammaticResize = true;
  quickWindow.setBounds(bounds);
  lastQuickWindowBounds = { ...bounds };
}

function createQuickWindow() {
  if (quickWindow && !quickWindow.isDestroyed()) return quickWindow;
  quickWindowReadyToShow = false;

  // 设置窗口图标
  const iconPath = path.join(__dirname, 'assets', 'X.png');
  let windowIcon;
  if (fs.existsSync(iconPath)) {
    windowIcon = nativeImage.createFromPath(iconPath);
  }

  quickWindow = new BrowserWindow({
    width: QUICK_INPUT_SIZE.width,
    height: QUICK_INPUT_SIZE.height,
    minWidth: 420,
    minHeight: QUICK_INPUT_SIZE.height,
    icon: windowIcon,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      devTools: true,
      preload: path.join(__dirname, 'preload.js')
    },
    backgroundColor: '#00000000',
    show: false,
    frame: false,
    transparent: true,
    thickFrame: process.platform === 'win32',
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: true
  });

  if (isDev) {
    quickWindow.loadURL('http://localhost:5173/?quick=1');
    quickWindow.webContents.openDevTools();
  } else {
    const vueDistPath = path.join(__dirname, 'dist-vue', 'index.html');
    quickWindow.loadFile(vueDistPath, { query: { quick: '1' } });
  }

  quickWindow.once('ready-to-show', () => {
    quickWindowReadyToShow = true;
    const initialBounds = lastQuickWindowBounds || getQuickWindowBounds();
    setQuickWindowBounds(initialBounds);
  });

  quickWindow.webContents.on('did-finish-load', () => {
    quickWindow.webContents.send('quick-input-mode-changed', true);
  });

  quickWindow.on('blur', () => {
    if (!app.isQuiting && !quickInputHasMessages) {
      hideQuickWindow();
    }
  });

  quickWindow.on('resize', () => {
    if (isQuickProgrammaticResize) {
      isQuickProgrammaticResize = false;
      return;
    }
    quickWindowManualSize = true;
    if (quickWindow && !quickWindow.isDestroyed()) {
      lastQuickWindowBounds = quickWindow.getBounds();
    }
  });

  quickWindow.on('move', () => {
    if (quickWindow && !quickWindow.isDestroyed()) {
      lastQuickWindowBounds = quickWindow.getBounds();
    }
  });

  quickWindow.on('close', (event) => {
    if (!app.isQuiting) {
      event.preventDefault();
      quickWindow.hide();
    }
  });

  quickWindow.on('closed', () => {
    quickWindow = null;
    lastQuickWindowBounds = null;
  });

  return quickWindow;
}

function showQuickWindow() {
  const windowInstance = createQuickWindow();
  quickInputHasMessages = false;
  quickWindowManualSize = false;
  windowInstance.setResizable(isDev);
  const openAndFocus = () => {
    const targetBounds = lastQuickWindowBounds || getQuickWindowBounds();
    setQuickWindowBounds(targetBounds);
    if (!windowInstance.isVisible()) {
      windowInstance.show();
    }
    windowInstance.focus();
    windowInstance.webContents.focus();
    windowInstance.webContents.send('quick-input-mode-changed', true);
    windowInstance.webContents.send('quick-input-opened');
    setTimeout(() => {
      if (!windowInstance || windowInstance.isDestroyed()) return;
      windowInstance.focus();
      windowInstance.webContents.focus();
      windowInstance.webContents.send('quick-input-focus');
    }, 60);
  };
  if (quickWindowReadyToShow) {
    openAndFocus();
  } else {
    windowInstance.once('ready-to-show', () => {
      openAndFocus();
    });
  }
}

function hideQuickWindow() {
  if (!quickWindow || quickWindow.isDestroyed()) return;
  if (quickWindow.webContents && !quickWindow.webContents.isDestroyed()) {
    quickWindow.webContents.send('quick-input-closed');
  }
  quickWindow.hide();
}

function encryptPassword(password) {
  const salt = 'TodoX-Secret-Key-2025';
  const mixed = password.split('').map((char, i) => 
    String.fromCharCode(char.charCodeAt(0) ^ salt.charCodeAt(i % salt.length))
  ).join('');
  return Buffer.from(mixed).toString('base64');
}

// 密码解密
function decryptPassword(encrypted) {
  try {
    const salt = 'TodoX-Secret-Key-2025';
    const mixed = Buffer.from(encrypted, 'base64').toString();
    return mixed.split('').map((char, i) => 
      String.fromCharCode(char.charCodeAt(0) ^ salt.charCodeAt(i % salt.length))
    ).join('');
  } catch (error) {
    return null;
  }
}

function normalizeSshConnectionForRenderer(connection) {
  if (!connection || typeof connection !== 'object') return null;
  return {
    ...connection,
    connectionType: connection.connectionType || connection.connection_type || 'direct',
    bastionType: connection.bastionType || connection.bastion_type || 'gateshell',
    bastionId: connection.bastionId || connection.bastion_id || '',
    assetName: connection.assetName || connection.asset_name || '',
    password: connection.password ? (decryptPassword(connection.password) || '') : '',
    totpSecret: connection.totpSecret || connection.totp_secret
      ? (decryptPassword(connection.totpSecret || connection.totp_secret) || '')
      : '',
    totpConfig: normalizeTotpConfig(
      connection.totpConfig !== undefined ? connection.totpConfig : connection.totp_config
    ),
    assetUsername: String(connection.assetUsername || connection.asset_username || '').trim(),
    assetPassword: connection.assetPassword || connection.asset_password
      ? (decryptPassword(connection.assetPassword || connection.asset_password) || '')
      : ''
  };
}

function normalizeSshConnectionForStorage(connection) {
  if (!connection || typeof connection !== 'object') return connection;
  const password = connection.password === undefined || connection.password === null ? '' : String(connection.password);
  const totpSecret = connection.totpSecret === undefined || connection.totpSecret === null ? '' : String(connection.totpSecret).trim();
  const assetUsername = connection.assetUsername === undefined || connection.assetUsername === null ? '' : String(connection.assetUsername).trim();
  const assetPassword = connection.assetPassword === undefined || connection.assetPassword === null ? '' : String(connection.assetPassword);
  const totpConfig = normalizeTotpConfig(
    connection.totpConfig !== undefined ? connection.totpConfig : connection.totp_config
  );
  return {
    ...connection,
    password: password ? encryptPassword(password) : null,
    totpSecret: totpSecret ? encryptPassword(totpSecret) : null,
    totpConfig: JSON.stringify(totpConfig),
    assetUsername: assetUsername || null,
    assetPassword: assetPassword ? encryptPassword(assetPassword) : null
  };
}

function normalizePasswordEntryForRenderer(entry) {
  return {
    ...entry,
    password: decryptPassword(entry.password) || '',
    totpSecret: entry.totp_secret ? (decryptPassword(entry.totp_secret) || '') : ''
  };
}

// 加载设置（settings.json 用于路径配置，数据库用于敏感配置）
function loadSettings() {
  try {
    // 先从 settings.json 加载路径相关配置（必须在数据库初始化前）
    if (fs.existsSync(globalSettingsPath)) {
      const data = fs.readFileSync(globalSettingsPath, 'utf-8');
      const settings = JSON.parse(data);
      isAlwaysOnTop = settings.alwaysOnTop !== undefined ? settings.alwaysOnTop : true;
      
      // 加载自定义数据路径
      if (settings.customDataPath) {
        currentDataPath = settings.customDataPath;
      }
    }
    
    // 初始化数据目录
    initDataDirectory(currentDataPath);
    
    // 迁移敏感配置到数据库（仅首次）
    migrateSecretSettingsToDatabase();
  } catch (error) {
    console.error('加载设置失败:', error);
    initDataDirectory(currentDataPath);
  }
}

// 迁移敏感配置（密码、API密钥）到数据库（一次性操作）
function migrateSecretSettingsToDatabase() {
  try {
    if (!fs.existsSync(globalSettingsPath)) {
      return; // 没有旧配置，无需迁移
    }
    
    if (!db) {
      return; // 数据库未初始化
    }
    
    // 检查是否已迁移
    const migrated = db.getSetting('secrets_migrated');
    if (migrated === 'true') {
      return; // 已迁移过，跳过
    }
    
    console.log('正在迁移敏感配置到数据库...');
    const data = fs.readFileSync(globalSettingsPath, 'utf-8');
    const settings = JSON.parse(data);
    
    // 只迁移敏感配置（密码、API密钥）
    if (settings.password) {
      db.setSetting('password', settings.password);
      delete settings.password; // 从 settings.json 中删除
    }
    if (settings.deepseekApiKey) {
      db.setSetting('deepseek_api_key', settings.deepseekApiKey);
      delete settings.deepseekApiKey;
    }
    if (settings.doubaoApiKey) {
      db.setSetting('doubao_api_key', settings.doubaoApiKey);
      delete settings.doubaoApiKey;
    }
    if (settings.doubaoEndpoint) {
      db.setSetting('doubao_endpoint', settings.doubaoEndpoint);
      delete settings.doubaoEndpoint;
    }
    if (settings.doubaoModel) {
      db.setSetting('doubao_model', settings.doubaoModel);
      delete settings.doubaoModel;
    }
    
    // 标记已迁移
    db.setSetting('secrets_migrated', 'true');
    
    // 保存清理后的 settings.json（保留 alwaysOnTop 和 customDataPath）
    fs.writeFileSync(globalSettingsPath, JSON.stringify(settings, null, 2), 'utf-8');
    console.log('✓ 敏感配置已迁移到数据库，settings.json 已清理');
  } catch (error) {
    console.error('迁移敏感配置失败（将继续使用数据库）:', error);
  }
}

// 保存窗口置顶设置
function saveAlwaysOnTop() {
  try {
    let settings = {};
    if (fs.existsSync(globalSettingsPath)) {
      settings = JSON.parse(fs.readFileSync(globalSettingsPath, 'utf-8') || '{}');
    }
    settings.alwaysOnTop = isAlwaysOnTop;
    fs.writeFileSync(globalSettingsPath, JSON.stringify(settings, null, 2), 'utf-8');
  } catch (error) {
    console.error('保存窗口置顶设置失败:', error);
  }
}

// 保存自定义数据路径
function saveCustomDataPath() {
  try {
    let settings = {};
    if (fs.existsSync(globalSettingsPath)) {
      settings = JSON.parse(fs.readFileSync(globalSettingsPath, 'utf-8') || '{}');
    }
    if (currentDataPath !== app.getPath('userData')) {
      settings.customDataPath = currentDataPath;
    } else {
      delete settings.customDataPath; // 默认路径不保存
    }
    fs.writeFileSync(globalSettingsPath, JSON.stringify(settings, null, 2), 'utf-8');
  } catch (error) {
    console.error('保存自定义数据路径失败:', error);
  }
}

function createWindow() {
  // 注意：loadSettings() 已在 app.whenReady() 时调用
  // 这里不再重复调用，以避免重复初始化

  // 设置窗口图标
  const iconPath = path.join(__dirname, 'assets', 'X.png');
  let windowIcon;
  if (fs.existsSync(iconPath)) {
    windowIcon = nativeImage.createFromPath(iconPath);
  }

  mainWindow = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 800,
    minHeight: 600,
    icon: windowIcon, // 设置窗口图标
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    },
    backgroundColor: '#00000000',
    show: false,
    frame: false, // 无边框
    transparent: true,
    alwaysOnTop: isAlwaysOnTop,
    skipTaskbar: false,
    resizable: true
  });

  isWindowReadyToShow = false;
  isRendererReady = false;

  // 开发模式：加载 Vite 开发服务器
  // 生产模式：加载 Vue 构建的文件
  if (isDev) {
    mainWindow.webContents.openDevTools();
  }
  
  if (isDev) {
    // 开发模式：使用 Vite 开发服务器
    mainWindow.loadURL('http://localhost:5173');
  } else {
    // 生产模式：使用构建好的文件
    const vueDistPath = path.join(__dirname, 'dist-vue', 'index.html');
    mainWindow.loadFile(vueDistPath);
  }
  
  // 窗口加载完成后显示（等待内容渲染完成，避免白屏闪烁）
  mainWindow.once('ready-to-show', () => {
    isWindowReadyToShow = true;
    showMainWindowIfReady();
  });


  
  // // 开发模式下，监听页面加载失败（Vite 服务器可能未启动）
  // if (isDev) {
  //   mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription) => {
  //     console.error('页面加载失败:', errorDescription);
  //     console.log('请确保 Vite 开发服务器已启动：cd src && npm run dev');
  //   });
  // }

  // 窗口关闭时最小化到托盘而不是退出
  mainWindow.on('close', (event) => {
    if (!app.isQuiting) {
      event.preventDefault();
      mainWindow.hide();
    }
    return false;
  });
}

// 渲染端准备就绪后再显示窗口，避免启动时闪屏
ipcMain.on('renderer-ready', (event) => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (event.sender !== mainWindow.webContents) return;
  isRendererReady = true;
  showMainWindowIfReady();
});


// 创建系统托盘
function createTray() {
  // 如果托盘已存在，先销毁
  if (tray) {
    tray.destroy();
    tray = null;
  }

  // 创建托盘图标 - 使用 X.png
  const iconPath = path.join(__dirname, 'assets', 'tray-icon.png');
  let trayIcon;
  
  // 如果图标文件不存在，创建一个简单的图标
  if (!fs.existsSync(iconPath)) {
    trayIcon = nativeImage.createEmpty();
  } else {
    trayIcon = nativeImage.createFromPath(iconPath);
    // 调整托盘图标大小（通常托盘图标应该是 16x16 或 32x32）
    trayIcon = trayIcon.resize({ width: 16, height: 16 });
  }
  
  tray = new Tray(trayIcon);
  
  updateTrayMenu();
  
  tray.setToolTip('TodoX - 任务清单');
  
  // 双击托盘图标显示窗口
  tray.on('double-click', () => {
    hideQuickWindow();
    mainWindow.show();
  });
}

// 更新托盘菜单（不重新创建托盘）
function updateTrayMenu() {
  if (!tray) return;
  
  const contextMenu = Menu.buildFromTemplate([
    {
      label: '显示窗口',
      click: () => {
        hideQuickWindow();
        mainWindow.show();
      }
    },
    {
      label: isAlwaysOnTop ? '取消置顶' : '窗口置顶',
      click: () => {
        isAlwaysOnTop = !isAlwaysOnTop;
        mainWindow.setAlwaysOnTop(isAlwaysOnTop);
        mainWindow.webContents.send('always-on-top-changed', isAlwaysOnTop);
        saveAlwaysOnTop();
        updateTrayMenu(); // 只更新菜单，不重新创建托盘
      }
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        app.isQuiting = true;
        app.quit();
      }
    }
  ]);
  
  tray.setContextMenu(contextMenu);
}

// 应用准备就绪
app.whenReady().then(() => {
  // 注册自定义协议，用于加载本地视频文件
  protocol.registerFileProtocol('todox-file', (request, callback) => {
    const filePath = request.url.replace('todox-file://', '')
    callback({ path: filePath })
  })
  
  // 注册自定义协议，用于加载本地图片文件
  protocol.registerFileProtocol('todox-image', (request, callback) => {
    const fileName = request.url.replace('todox-image://', '')
    const filePath = path.join(getImagesPath(), fileName)
    callback({ path: filePath })
  })
  
  // 先加载设置（包括自定义数据路径）
  loadSettings();
  
  // 然后初始化数据库（使用正确的数据路径）
  initDatabase();
  
  createWindow();
  createTray();
  initMcpServerOnStartup();

  powerMonitor.on('lock-screen', () => {
    hideQuickWindow();
    broadcastSystemScreenLocked();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

// 所有窗口关闭时退出应用
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// 应用退出前清理
app.on('before-quit', () => {
  app.isQuiting = true;
  globalShortcut.unregisterAll();
  if (toolboxHttpServer) {
    toolboxHttpServer.close();
    toolboxHttpServer = null;
  }
  if (mcpServer) {
    mcpServer.stop().catch(() => {});
  }
  for (const [sessionId, session] of sshSessions.entries()) {
    try {
      session.stream?.end();
    } catch (error) {
      // ignore
    }
    try {
      session.client?.end();
    } catch (error) {
      // ignore
    }
    finalizeSshSession(sessionId, { reason: 'app-quit' });
  }
  for (const [sessionId, session] of cmdSessions.entries()) {
    try {
      session.pty?.kill();
    } catch (error) {
      // ignore
    }
    finalizeCmdSession(sessionId, { reason: 'app-quit' });
  }
  if (db) {
    db.close();
    console.log('数据库已关闭');
  }
});

// 窗口控制 IPC
ipcMain.on('window-minimize', () => {
  mainWindow.minimize();
});

ipcMain.on('window-maximize', () => {
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
  } else {
    mainWindow.maximize();
  }
});

ipcMain.on('window-close', () => {
  mainWindow.hide();
});

// IPC 通信处理 - 工具箱 HTTP 服务
ipcMain.handle('toolbox-http-start', async () => {
  try {
    return startToolboxHttpServer();
  } catch (error) {
    toolboxHttpStatus.running = false;
    toolboxHttpStatus.lastError = error.message;
    return { success: false, ...toolboxHttpStatus };
  }
});

ipcMain.handle('toolbox-http-stop', async () => {
  try {
    return stopToolboxHttpServer();
  } catch (error) {
    toolboxHttpStatus.running = false;
    toolboxHttpStatus.lastError = error.message;
    return { success: false, ...toolboxHttpStatus };
  }
});

ipcMain.handle('toolbox-http-status', async () => {
  return { success: true, ...toolboxHttpStatus };
});

// IPC 通信处理 - 本地 MCP 服务
ipcMain.handle('mcp-get-status', async () => {
  const settings = getMcpServerSettings();
  const instance = getOrCreateMcpServerInstance();
  return {
    success: true,
    enabled: settings.enabled,
    ...instance.getStatus(),
    configuredPort: settings.port,
    configuredHost: settings.host
  };
});

ipcMain.handle('mcp-start', async (event, options = {}) => {
  try {
    const settings = saveMcpServerSettings({
      ...(options || {}),
      enabled: true
    });
    const instance = getOrCreateMcpServerInstance();
    const status = await instance.start({
      host: settings.host,
      port: settings.port
    });
    return {
      ...status,
      enabled: settings.enabled,
      configuredPort: settings.port,
      configuredHost: settings.host
    };
  } catch (error) {
    return {
      success: false,
      error: error.message
    };
  }
});

ipcMain.handle('mcp-stop', async () => {
  try {
    const settings = saveMcpServerSettings({ enabled: false });
    const instance = getOrCreateMcpServerInstance();
    const status = await instance.stop();
    return {
      ...status,
      enabled: settings.enabled,
      configuredPort: settings.port,
      configuredHost: settings.host
    };
  } catch (error) {
    return {
      success: false,
      error: error.message
    };
  }
});

ipcMain.handle('mcp-save-settings', async (event, nextSettings = {}) => {
  try {
    const settings = saveMcpServerSettings(nextSettings || {});
    const instance = getOrCreateMcpServerInstance();
    let status;
    if (settings.enabled) {
      status = await instance.start({
        host: settings.host,
        port: settings.port
      });
    } else {
      status = await instance.stop();
    }
    return {
      ...status,
      enabled: settings.enabled,
      configuredPort: settings.port,
      configuredHost: settings.host
    };
  } catch (error) {
    return {
      success: false,
      error: error.message
    };
  }
});

ipcMain.handle('mcp-get-exec-logs', async () => {
  return {
    success: true,
    logs: mcpExecutionLogs.map(item => ({ ...item }))
  };
});

ipcMain.handle('mcp-clear-exec-logs', async () => {
  clearMcpExecLogs();
  return { success: true };
});

// IPC 通信处理 - SSH 连接器
ipcMain.handle('load-ssh-connections', async () => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }

    const connections = db.getSshConnections().map(normalizeSshConnectionForRenderer).filter(Boolean);
    return { success: true, connections };
  } catch (error) {
    console.error('读取 SSH 连接失败:', error);
    return { success: false, error: error.message, connections: [] };
  }
});

ipcMain.handle('add-ssh-connection', async (event, connection) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }

    const normalized = normalizeSshConnectionPayload(connection);
    db.addSshConnection(normalizeSshConnectionForStorage({
      ...normalized,
      id: normalized.id || String(Date.now())
    }));

    return { success: true };
  } catch (error) {
    console.error('新增 SSH 连接失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('update-ssh-connection', async (event, connectionId, updates) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }

    const existingConnection = normalizeSshConnectionForRenderer(db.getSshConnection(connectionId));
    if (!existingConnection) {
      throw new Error('SSH 连接不存在');
    }

    const normalized = normalizeSshConnectionPayload({
      ...existingConnection,
      ...updates,
      id: connectionId
    });

    db.updateSshConnection(connectionId, normalizeSshConnectionForStorage(normalized));
    if (normalized.connectionType === 'bastion') {
      for (const s of [...sshSessions.values(), ...cmdSessions.values()]) {
        if (!s || s.closed || !s.isBastion) continue;
        if (String(s.bastionConnectionId || '') !== String(connectionId)) continue;
        if (s.bastionAutomator) {
          s.bastionAutomator.bastion = {
            ...s.bastionAutomator.bastion,
            assetUsername: normalized.assetUsername,
            assetPassword: normalized.assetPassword,
            totpSecret: normalized.totpSecret,
            totpConfig: normalized.totpConfig
          };
        }
        if (s.bastionSecrets) {
          s.bastionSecrets.totpSecret = normalized.totpSecret || '';
          s.bastionSecrets.totpConfig = normalized.totpConfig || {};
        }
      }
    }
    return { success: true };
  } catch (error) {
    console.error('更新 SSH 连接失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('delete-ssh-connection', async (event, connectionId) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }

    db.deleteSshConnection(connectionId);
    return { success: true };
  } catch (error) {
    console.error('删除 SSH 连接失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('connect-ssh', async (event, connection) => {
  try {
    const normalized = normalizeSshConnectionPayload(connection, {
      validateKeyPath: true,
      requireName: false
    });
    const launched = await launchSshSession(normalized);
    const lastConnectedAt = new Date().toISOString();

    if (db && normalized.id) {
      db.touchSshConnection(normalized.id, lastConnectedAt);
    }

    return {
      success: true,
      lastConnectedAt,
      launched
    };
  } catch (error) {
    console.error('启动 SSH 连接失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('connect-ssh-session', async (event, connection, options = {}) => {
  try {
    const session = await createEmbeddedSshSession(connection, options || {});
    return {
      success: true,
      ...session
    };
  } catch (error) {
    console.error('创建应用内 SSH 会话失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('connect-ssh-native-session', async (event, connection, options = {}) => {
  try {
    const session = createNativeSshSession(connection, options || {});
    return {
      success: true,
      ...session
    };
  } catch (error) {
    console.error('创建原生 SSH 会话失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('open-bastion-tab', async (event, connection, options = {}) => {
  try {
    const result = await openBastionSessionTab(connection, options || {});
    return {
      success: true,
      ...result
    };
  } catch (error) {
    console.error('打开堡垒机新窗口失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('switch-ssh-bastion-asset', async (event, sessionId, assetConnection, options = {}) => {
  try {
    const result = switchBastionSessionAsset(sessionId, assetConnection, options || {});
    return { success: true, ...result };
  } catch (error) {
    console.error('切换堡垒机资产失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('return-ssh-bastion-menu', async (event, sessionId) => {
  try {
    const result = returnBastionSessionToMenu(sessionId);
    return { success: true, ...result };
  } catch (error) {
    console.error('返回 GateShell 菜单失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('set-bastion-keepalive', async (event, sessionId, options = {}) => {
  try {
    const keepalive = configureBastionKeepalive(sessionId, options || {});
    return { success: true, keepalive };
  } catch (error) {
    console.error('配置堡垒机保活失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('trigger-bastion-keepalive', async (event, sessionId) => {
  try {
    const record = triggerBastionKeepalive(sessionId, 'manual');
    const session = findLiveSessionById(sessionId);
    return {
      success: true,
      record,
      keepalive: session ? getBastionKeepaliveSnapshot(session) : null
    };
  } catch (error) {
    console.error('手动触发堡垒机保活失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('get-bastion-keepalive-logs', async (event, sessionId) => {
  try {
    const session = findLiveSessionById(sessionId);
    if (!session || !session.isBastion) {
      return { success: true, keepalive: null };
    }
    return {
      success: true,
      keepalive: getBastionKeepaliveSnapshot(session)
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('clear-bastion-keepalive-logs', async (event, sessionId) => {
  try {
    const session = findLiveSessionById(sessionId);
    if (session?.keepalive) {
      session.keepalive.logs = [];
    }
    return {
      success: true,
      keepalive: session ? getBastionKeepaliveSnapshot(session) : null
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('sync-bastion-assets', async (event, sessionId) => {
  try {
    const normalizedSessionId = String(sessionId || '').trim();
    if (!normalizedSessionId) {
      throw new Error('会话 ID 不能为空');
    }
    return await syncBastionAssetsFromGateShell(normalizedSessionId, { auto: false });
  } catch (error) {
    console.error('从 GateShell 拉取资产失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('upload-bastion-session-files', async (event, sessionId, localPaths, uploadOptions = {}) => {
  try {
    const normalizedSessionId = String(sessionId || '').trim();
    const acceptedPaths = Array.from(new Set((Array.isArray(localPaths) ? localPaths : [])
      .map(item => String(item || '').trim())
      .filter(Boolean)))
      .slice(0, 20);

    if (!normalizedSessionId) {
      throw new Error('会话 ID 不能为空');
    }
    if (!acceptedPaths.length) {
      throw new Error('没有可上传的本地文件');
    }

    const safeOptions = uploadOptions && typeof uploadOptions === 'object'
      ? {
          targetDirectory: String(uploadOptions.targetDirectory || '/tmp').trim() || '/tmp',
          remotePath: String(uploadOptions.remotePath || '').trim(),
          overwrite: uploadOptions.overwrite !== false,
          backupExisting: Boolean(uploadOptions.backupExisting),
          createDirs: uploadOptions.createDirs !== false,
          mode: uploadOptions.mode
        }
      : {};

    const acceptedCount = queueBastionSessionUploads(normalizedSessionId, acceptedPaths, safeOptions);
    return {
      success: true,
      acceptedCount
    };
  } catch (error) {
    console.error('堡垒机终端上传文件失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('select-and-upload-bastion-files', async (event, sessionId, uploadOptions = {}) => {
  try {
    const normalizedSessionId = String(sessionId || '').trim();
    if (!normalizedSessionId) {
      throw new Error('会话 ID 不能为空');
    }

    const session = findLiveSessionById(normalizedSessionId);
    if (!session || !session.isBastion) {
      throw new Error('堡垒机会话不可用');
    }
    if (['authenticating', 'waiting-sms', 'switching-asset'].includes(session.bastionState)) {
      throw new Error('请先完成堡垒机认证并进入目标机器后再上传文件');
    }
    if (session.bastionState === 'gateshell-menu') {
      throw new Error('当前停留在 GateShell 菜单，请先进入一台目标机器后再上传文件');
    }

    const openResult = await dialog.showOpenDialog(mainWindow, {
      title: '选择要上传到堡垒机目标机器的文件',
      properties: ['openFile', 'multiSelections']
    });

    if (openResult.canceled || !Array.isArray(openResult.filePaths) || openResult.filePaths.length === 0) {
      return { success: false, canceled: true };
    }

    const safeOptions = uploadOptions && typeof uploadOptions === 'object'
      ? {
          targetDirectory: String(uploadOptions.targetDirectory || '/tmp').trim() || '/tmp',
          overwrite: uploadOptions.overwrite !== false,
          backupExisting: Boolean(uploadOptions.backupExisting),
          createDirs: uploadOptions.createDirs !== false
        }
      : {};

    const acceptedCount = queueBastionSessionUploads(normalizedSessionId, openResult.filePaths.slice(0, 20), safeOptions);
    return {
      success: true,
      acceptedCount
    };
  } catch (error) {
    console.error('选择并上传堡垒机文件失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('submit-ssh-mfa-code', async (event, challengeId, code, options = {}) => {
  try {
    return submitMfaChallenge(challengeId, code, options || {});
  } catch (error) {
    console.error('提交 SSH MFA 验证码失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('send-ssh-totp-code', async (event, sessionId) => {
  try {
    return await sendManualTotpToSession(sessionId);
  } catch (error) {
    console.error('发送 TOTP 验证码失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('preview-ssh-totp', async (event, secret, config = {}) => {
  try {
    const trimmed = String(secret || '').trim();
    if (!trimmed) {
      return { success: false, error: '未输入 TOTP 密钥' };
    }
    const generated = generateTotpAt(trimmed, config || {});
    return {
      success: true,
      code: generated.code,
      remainingSeconds: Math.ceil(generated.remainingSeconds),
      period: generated.period
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('select-and-parse-hosts-tsv', async () => {
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择堡垒机资产清单 (hosts.tsv)',
      properties: ['openFile'],
      filters: [
        { name: 'TSV 资产清单', extensions: ['tsv', 'txt', 'csv'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    });

    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, canceled: true };
    }

    const filePath = result.filePaths[0];
    const content = await fs.promises.readFile(filePath, 'utf8');
    const assets = parseHostsTsv(content);
    return {
      success: true,
      filePath,
      fileName: path.basename(filePath),
      assets
    };
  } catch (error) {
    console.error('解析 hosts.tsv 失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('import-ssh-bastion-assets', async (event, payload = {}) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }

    const rawAssets = Array.isArray(payload.assets) ? payload.assets : [];
    if (rawAssets.length === 0) {
      throw new Error('没有可导入的资产条目');
    }

    let bastionId = String(payload.bastionId || '').trim();
    const now = new Date().toISOString();

    if (payload.createBastion && payload.newBastion) {
      const normalizedBastion = normalizeSshConnectionPayload({
        ...payload.newBastion,
        connectionType: 'bastion',
        bastionType: payload.newBastion.bastionType || 'gateshell',
        id: `ssh_bastion_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
      });
      db.addSshConnection(normalizeSshConnectionForStorage({
        ...normalizedBastion,
        created_at: now,
        updated_at: now
      }));
      bastionId = normalizedBastion.id;
    }

    if (!bastionId) {
      throw new Error('请选择或新建所属堡垒机');
    }

    const bastionRecord = db.getSshConnection(bastionId);
    if (!bastionRecord) {
      throw new Error('指定的堡垒机不存在');
    }

    let targetGroupId = String(payload.groupId || '').trim();
    const targetGroupName = String(payload.groupName || '').trim();
    if (!targetGroupId && targetGroupName) {
      const group = findOrCreateSshGroupByName(targetGroupName);
      if (group) {
        targetGroupId = group.id;
      }
    }

    const existingList = db.getSshConnections().map(normalizeSshConnectionForRenderer).filter(Boolean);
    const existingByAssetName = new Map();
    existingList.forEach((item) => {
      if (item.connectionType === 'bastion-asset' && item.bastionId === bastionId && item.assetName) {
        existingByAssetName.set(item.assetName.toLowerCase(), item);
      }
    });

    const groupMap = getSshConnectionGroupMap();
    if (targetGroupId && payload.assignBastionToGroup !== false) {
      groupMap[bastionId] = targetGroupId;
    }

    let createdCount = 0;
    let updatedCount = 0;

    for (let i = 0; i < rawAssets.length; i += 1) {
      const item = rawAssets[i];
      const assetName = String(item.assetName || item.asset_name || '').trim();
      const alias = String(item.alias || item.name || assetName).trim();
      if (!assetName || !alias) continue;

      const existing = existingByAssetName.get(assetName.toLowerCase());
      const normalizedAsset = normalizeSshConnectionPayload({
        ...(existing || {}),
        id: existing ? existing.id : `ssh_asset_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 5)}`,
        name: alias,
        host: String(item.host || assetName).trim(),
        port: Number.parseInt(item.port, 10) || 22,
        username: String(item.username || item.user || 'root').trim(),
        note: String(item.note || '').trim(),
        connectionType: 'bastion-asset',
        bastionType: 'gateshell',
        bastionId,
        assetName,
        password: existing ? existing.password : ''
      });

      if (existing) {
        db.updateSshConnection(existing.id, normalizeSshConnectionForStorage(normalizedAsset));
        updatedCount += 1;
      } else {
        db.addSshConnection(normalizeSshConnectionForStorage({
          ...normalizedAsset,
          created_at: now,
          updated_at: now
        }));
        createdCount += 1;
      }

      if (targetGroupId) {
        groupMap[normalizedAsset.id] = targetGroupId;
      }
    }

    if (targetGroupId) {
      saveSshConnectionGroupMap(groupMap);
    }

    return {
      success: true,
      bastionId,
      groupId: targetGroupId,
      createdCount,
      updatedCount,
      totalCount: createdCount + updatedCount
    };
  } catch (error) {
    console.error('批量导入堡垒机资产失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('upload-ssh-session-files', async (event, sessionId, localPaths, uploadOptions = {}) => {
  try {
    const normalizedSessionId = String(sessionId || '').trim();
    const acceptedPaths = Array.from(new Set((Array.isArray(localPaths) ? localPaths : [])
      .map(item => String(item || '').trim())
      .filter(Boolean)))
      .slice(0, 50);

    if (!normalizedSessionId) {
      throw new Error('会话 ID 不能为空');
    }
    if (!acceptedPaths.length) {
      throw new Error('没有可上传的本地文件');
    }

    const safeOptions = uploadOptions && typeof uploadOptions === 'object'
      ? {
          targetDirectory: String(uploadOptions.targetDirectory || '').trim(),
          overwrite: Boolean(uploadOptions.overwrite),
          backupExisting: Boolean(uploadOptions.backupExisting),
          createDirs: uploadOptions.createDirs !== false
        }
      : {};

    const targetSession = findLiveSessionById(normalizedSessionId);
    const acceptedCount = targetSession?.isBastion
      ? queueBastionSessionUploads(normalizedSessionId, acceptedPaths, safeOptions)
      : queueSshSessionUploads(normalizedSessionId, acceptedPaths, safeOptions);
    return {
      success: true,
      acceptedCount
    };
  } catch (error) {
    console.error('启动 SSH 文件上传失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('select-and-upload-ssh-files', async (event, sessionId, uploadOptions = {}) => {
  try {
    const normalizedSessionId = String(sessionId || '').trim();
    if (!normalizedSessionId) {
      throw new Error('会话 ID 不能为空');
    }

    const openResult = await dialog.showOpenDialog(mainWindow, {
      title: '选择要上传到服务器的文件',
      properties: ['openFile', 'multiSelections']
    });

    if (openResult.canceled || !Array.isArray(openResult.filePaths) || openResult.filePaths.length === 0) {
      return { success: false, canceled: true };
    }

    const safeOptions = uploadOptions && typeof uploadOptions === 'object'
      ? {
          targetDirectory: String(uploadOptions.targetDirectory || '').trim(),
          overwrite: Boolean(uploadOptions.overwrite),
          backupExisting: Boolean(uploadOptions.backupExisting),
          createDirs: uploadOptions.createDirs !== false
        }
      : {};

    const targetSession = findLiveSessionById(normalizedSessionId);
    const acceptedCount = targetSession?.isBastion
      ? queueBastionSessionUploads(normalizedSessionId, openResult.filePaths.slice(0, 50), safeOptions)
      : queueSshSessionUploads(normalizedSessionId, openResult.filePaths.slice(0, 50), safeOptions);
    return {
      success: true,
      acceptedCount
    };
  } catch (error) {
    console.error('选择并上传 SSH 文件失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('set-ssh-session-upload-dir', async (event, sessionId, remoteDirectory) => {
  try {
    const result = await setSshSessionUploadDirectory(sessionId, remoteDirectory);
    return {
      success: true,
      ...result
    };
  } catch (error) {
    return {
      success: false,
      error: error.message
    };
  }
});

ipcMain.handle('get-active-ssh-sessions', async (event, options = {}) => {
  try {
    return {
      success: true,
      sessions: getActiveSshSessionsForRenderer(options || {})
    };
  } catch (error) {
    return {
      success: false,
      error: error.message,
      sessions: []
    };
  }
});

ipcMain.handle('list-ssh-session-files', async (event, sessionId, remoteDirectory) => {
  try {
    const normalizedSessionId = String(sessionId || '').trim();
    if (!normalizedSessionId) {
      throw new Error('会话 ID 不能为空');
    }

    const result = await listSshSessionFiles(normalizedSessionId, remoteDirectory);
    return {
      success: true,
      ...result
    };
  } catch (error) {
    console.error('读取 SSH 服务器文件列表失败:', error);
    return { success: false, error: error.message, currentPath: '', parentPath: '', entries: [] };
  }
});

ipcMain.handle('download-ssh-session-file', async (event, sessionId, remotePathInput) => {
  try {
    const normalizedSessionId = String(sessionId || '').trim();
    if (!normalizedSessionId) {
      throw new Error('会话 ID 不能为空');
    }

    const resolved = await resolveSshDownloadRequest(normalizedSessionId, remotePathInput);
    const defaultSavePath = path.join(app.getPath('downloads'), resolved.fileName);
    const saveResult = await dialog.showSaveDialog(mainWindow, {
      title: '下载服务器文件',
      defaultPath: defaultSavePath,
      buttonLabel: '保存'
    });

    if (saveResult.canceled || !saveResult.filePath) {
      return { success: false, canceled: true, error: '用户取消操作' };
    }

    queueSshSessionDownload(normalizedSessionId, {
      downloadId: generateSshDownloadId(),
      remotePath: resolved.remotePath,
      localPath: saveResult.filePath,
      fileName: resolved.fileName
    });

    return {
      success: true,
      remotePath: resolved.remotePath,
      localPath: saveResult.filePath,
      fileName: resolved.fileName
    };
  } catch (error) {
    console.error('启动 SSH 文件下载失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('load-cmd-paths', async () => {
  try {
    return {
      success: true,
      defaultPath: normalizeCmdPath(''),
      paths: getSavedCmdPaths()
    };
  } catch (error) {
    return {
      success: false,
      error: error.message,
      defaultPath: normalizeCmdPath(''),
      paths: [normalizeCmdPath('')]
    };
  }
});

ipcMain.handle('save-cmd-paths', async (event, paths) => {
  try {
    saveCmdPaths(paths);
    return {
      success: true,
      paths: getSavedCmdPaths()
    };
  } catch (error) {
    return {
      success: false,
      error: error.message
    };
  }
});

ipcMain.handle('load-ssh-group-settings', async () => {
  try {
    return {
      success: true,
      groups: getSshGroups(),
      connectionGroupMap: getSshConnectionGroupMap(),
      connectionOrderMap: getSshConnectionOrderMap(),
      cmdBookmarks: getCmdBookmarks()
    };
  } catch (error) {
    return {
      success: false,
      error: error.message,
      groups: [],
      connectionGroupMap: {},
      connectionOrderMap: {},
      cmdBookmarks: []
    };
  }
});

 ipcMain.handle('save-ssh-group-settings', async (event, groups, connectionGroupMap, connectionOrderMap, cmdBookmarks) => {
  try {
    saveSshGroups(groups);
    saveSshConnectionGroupMap(connectionGroupMap);
    saveSshConnectionOrderMap(connectionOrderMap);
    saveCmdBookmarks(cmdBookmarks);
    return {
      success: true,
      groups: getSshGroups(),
      connectionGroupMap: getSshConnectionGroupMap(),
      connectionOrderMap: getSshConnectionOrderMap(),
      cmdBookmarks: getCmdBookmarks()
    };
  } catch (error) {
    return {
      success: false,
      error: error.message
    };
  }
});

ipcMain.handle('create-cmd-session', async (event, options) => {
  try {
    const session = createCmdSession(options || {});
    return {
      success: true,
      ...session
    };
  } catch (error) {
    console.error('创建本地 CMD 会话失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('resolve-cmd-session-path', async (event, sessionId) => {
  try {
    const path = await requestCmdSessionPath(sessionId);
    return {
      success: true,
      path
    };
  } catch (error) {
    return {
      success: false,
      error: error.message
    };
  }
});

ipcMain.handle('read-clipboard-text', async () => {
  try {
    return String(clipboard.readText() || '');
  } catch (error) {
    console.error('读取剪贴板文本失败:', error);
    throw error;
  }
});

ipcMain.handle('write-clipboard-text', async (event, text) => {
  try {
    clipboard.writeText(String(text || ''));
    return { success: true };
  } catch (error) {
    console.error('写入剪贴板文本失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('write-ssh-session', async (event, sessionId, data) => {
  try {
    const sshSession = sshSessions.get(String(sessionId));
    if (sshSession && !sshSession.closed && sshSession.stream) {
      sshSession.stream.write(String(data || ''));
      return { success: true };
    }

    const cmdSession = cmdSessions.get(String(sessionId));
    if (cmdSession && !cmdSession.closed && cmdSession.pty) {
      cmdSession.pty.write(String(data || ''));
      return { success: true };
    }

    throw new Error('会话不可用');
  } catch (error) {
    console.error('写入 SSH 会话失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('resize-ssh-session', async (event, sessionId, cols, rows) => {
  try {
    const session = sshSessions.get(String(sessionId));
    const normalizedCols = Math.max(20, Number.parseInt(cols, 10) || 120);
    const normalizedRows = Math.max(8, Number.parseInt(rows, 10) || 32);

    const cmdSession = cmdSessions.get(String(sessionId));
    if (cmdSession && !cmdSession.closed && cmdSession.pty) {
      cmdSession.lastCols = normalizedCols;
      cmdSession.lastRows = normalizedRows;
      cmdSession.pty.resize(normalizedCols, normalizedRows);
      return { success: true };
    }

    if (!session || session.closed || !session.stream) {
      return { success: true };
    }

    if (typeof session.stream.setWindow === 'function') {
      session.lastCols = normalizedCols;
      session.lastRows = normalizedRows;
      session.stream.setWindow(normalizedRows, normalizedCols, 0, 0);
    }

    return { success: true };
  } catch (error) {
    console.error('调整 SSH 会话尺寸失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('disconnect-ssh-session', async (event, sessionId) => {
  try {
    const sshSession = sshSessions.get(String(sessionId));
    if (sshSession && !sshSession.closed) {
      try {
        sshSession.stream?.end('exit\n');
      } catch (error) {
        // ignore
      }
      try {
        if (!hasOtherClientChannels(sshSession.client, String(sessionId))) { sshSession.client?.end(); }
      } catch (error) {
        // ignore
      }

      finalizeSshSession(String(sessionId), { reason: 'manual-disconnect' });
      return { success: true };
    }

    const cmdSession = cmdSessions.get(String(sessionId));
    if (cmdSession && !cmdSession.closed) {
      try {
        cmdSession.pty?.kill();
      } catch (error) {
        // ignore
      }
      finalizeCmdSession(String(sessionId), { reason: 'manual-disconnect' });
      return { success: true };
    }

    return { success: true };
  } catch (error) {
    console.error('断开 SSH 会话失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('select-ssh-private-key', async () => {
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择 SSH 私钥',
      properties: ['openFile'],
      filters: [
        { name: '密钥文件', extensions: ['pem', 'key', 'ppk', 'pub'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    });

    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, canceled: true };
    }

    return {
      success: true,
      path: result.filePaths[0]
    };
  } catch (error) {
    console.error('选择 SSH 私钥失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.on('quick-input-exit', () => {
  hideQuickWindow();
});

ipcMain.on('open-main-window', () => {
  hideQuickWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send('open-main-window');
  }
});

ipcMain.on('quick-input-sent', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('quick-input-sent');
  }
});

ipcMain.on('quick-input-has-messages', (event, hasMessages) => {
  quickInputHasMessages = Boolean(hasMessages);
  if (quickWindow && !quickWindow.isDestroyed()) {
    quickWindow.setResizable(isDev || quickInputHasMessages);
  }
});

ipcMain.on('quick-input-resize', (event, height) => {
  if (!quickWindow || quickWindow.isDestroyed()) return;
  if (quickWindowManualSize) return;
  const parsed = Number(height);
  const targetHeight = Number.isFinite(parsed) ? parsed : QUICK_INPUT_EXPANDED_HEIGHT;
  const clampedHeight = Math.max(QUICK_INPUT_SIZE.height, Math.min(targetHeight, 720));
  const { x, y, width, height: currentHeight } = quickWindow.getBounds();
  const delta = clampedHeight - currentHeight;
  let nextY = y - delta;
  const display = screen.getDisplayMatching(quickWindow.getBounds()).workArea;
  if (nextY < display.y) {
    nextY = display.y;
  }
  setQuickWindowBounds({ x, y: nextY, width, height: clampedHeight });
});

ipcMain.on('toggle-always-on-top', () => {
  isAlwaysOnTop = !isAlwaysOnTop;
  mainWindow.setAlwaysOnTop(isAlwaysOnTop);
  mainWindow.webContents.send('always-on-top-changed', isAlwaysOnTop);
  saveAlwaysOnTop();
  updateTrayMenu(); // 只更新托盘菜单，不重新创建托盘
});

// 在系统默认浏览器中打开外部链接
ipcMain.handle('open-external', async (event, url) => {
  try {
    // 验证 URL 格式
    if (url && (url.startsWith('http://') || url.startsWith('https://'))) {
      await shell.openExternal(url)
      return { success: true }
    } else {
      console.error('无效的 URL:', url)
      return { success: false, error: '无效的 URL' }
    }
  } catch (error) {
    console.error('打开外部链接失败:', error)
    return { success: false, error: error.message }
  }
});

// IPC 通信处理 - 读取项目数据
ipcMain.handle('load-projects', async () => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    const projects = db.getProjects();
    const projectGroups = db.getProjectGroups();
    const currentProjectId = db.getCurrentProjectId();
    return { projects, projectGroups, currentProjectId };
  } catch (error) {
    console.error('读取项目数据失败:', error);
    return { projects: [], projectGroups: [], currentProjectId: null };
  }
});

// IPC 通信处理 - 保存项目数据（批量，仅用于兼容）
ipcMain.handle('save-projects', async (event, projectData) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.saveProjects(projectData.projects || []);
    if (projectData.currentProjectId !== undefined) {
      db.setCurrentProjectId(projectData.currentProjectId);
    }
    return { success: true };
  } catch (error) {
    console.error('保存项目数据失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 添加单个项目
ipcMain.handle('add-project', async (event, project) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.addProject(project);
    return { success: true };
  } catch (error) {
    console.error('添加项目失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 更新单个项目
ipcMain.handle('update-project', async (event, projectId, updates) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.updateProject(projectId, updates);
    return { success: true };
  } catch (error) {
    console.error('更新项目失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 添加项目分组
ipcMain.handle('add-project-group', async (event, group) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.addProjectGroup(group);
    return { success: true };
  } catch (error) {
    console.error('添加项目分组失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 更新项目分组
ipcMain.handle('update-project-group', async (event, groupId, updates) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.updateProjectGroup(groupId, updates);
    return { success: true };
  } catch (error) {
    console.error('更新项目分组失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 删除项目分组
ipcMain.handle('delete-project-group', async (event, groupId) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.deleteProjectGroup(groupId);
    return { success: true };
  } catch (error) {
    console.error('删除项目分组失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 读取密码本数据
ipcMain.handle('load-password-vault', async () => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    return {
      groups: db.getPasswordGroups(),
      entries: db.getPasswordEntries().map(normalizePasswordEntryForRenderer)
    };
  } catch (error) {
    console.error('读取密码本数据失败:', error);
    return { groups: [], entries: [] };
  }
});

// IPC 通信处理 - 添加密码本分组
ipcMain.handle('add-password-vault-group', async (event, group) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.addPasswordGroup(group);
    return { success: true };
  } catch (error) {
    console.error('添加密码本分组失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 更新密码本分组
ipcMain.handle('update-password-vault-group', async (event, groupId, updates) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.updatePasswordGroup(groupId, updates);
    return { success: true };
  } catch (error) {
    console.error('更新密码本分组失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 删除密码本分组
ipcMain.handle('delete-password-vault-group', async (event, groupId) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.deletePasswordGroup(groupId);
    return { success: true };
  } catch (error) {
    console.error('删除密码本分组失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 添加密码本条目
ipcMain.handle('add-password-vault-entry', async (event, entry) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.addPasswordEntry({
      ...entry,
      password: encryptPassword(entry.password || ''),
      totpSecret: entry.totpSecret ? encryptPassword(entry.totpSecret) : null
    });
    return { success: true };
  } catch (error) {
    console.error('添加密码本条目失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 更新密码本条目
ipcMain.handle('update-password-vault-entry', async (event, entryId, updates) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    const payload = { ...updates };
    if (payload.password !== undefined) {
      payload.password = encryptPassword(payload.password || '');
    }
    if (payload.totpSecret !== undefined) {
      payload.totpSecret = payload.totpSecret ? encryptPassword(payload.totpSecret) : null;
    }
    db.updatePasswordEntry(entryId, payload);
    return { success: true };
  } catch (error) {
    console.error('更新密码本条目失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 删除密码本条目
ipcMain.handle('delete-password-vault-entry', async (event, entryId) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.deletePasswordEntry(entryId);
    return { success: true };
  } catch (error) {
    console.error('删除密码本条目失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 导入 2FA 文件
ipcMain.handle('import-password-vault-totp', async () => {
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '导入 2FA 密钥或备份',
      properties: ['openFile'],
      filters: [
        { name: '2FA 文件', extensions: ['mfa', 'json', 'txt'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    });

    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, error: '用户取消操作' };
    }

    const filePath = result.filePaths[0];
    const data = fs.readFileSync(filePath, 'utf-8');

    return {
      success: true,
      data,
      filePath
    };
  } catch (error) {
    console.error('导入 2FA 文件失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 删除单个项目
ipcMain.handle('delete-project', async (event, projectId) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.deleteProject(projectId);
    return { success: true };
  } catch (error) {
    console.error('删除项目失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 设置当前项目ID
ipcMain.handle('set-current-project', async (event, projectId) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.setCurrentProjectId(projectId);
    return { success: true };
  } catch (error) {
    console.error('设置当前项目失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 读取任务数据
ipcMain.handle('load-todos', async () => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    return db.getTodos();
  } catch (error) {
    console.error('读取任务数据失败:', error);
    return [];
  }
});

// IPC 通信处理 - 添加单个任务
ipcMain.handle('add-todo', async (event, todo) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.addTodo(todo);
    broadcastTodosChanged();
    return { success: true };
  } catch (error) {
    console.error('添加任务失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 批量添加任务（加速计划生成/导入）
ipcMain.handle('add-todos-batch', async (event, todos) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    if (!Array.isArray(todos)) {
      throw new Error('参数 todos 必须为数组');
    }
    db.addTodosBatch(todos);
    broadcastTodosChanged();
    return { success: true, count: todos.length };
  } catch (error) {
    console.error('批量添加任务失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 更新单个任务
ipcMain.handle('update-todo', async (event, todoId, updates) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.updateTodo(todoId, updates);
    broadcastTodosChanged();
    return { success: true };
  } catch (error) {
    console.error('更新任务失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 删除单个任务
ipcMain.handle('delete-todo', async (event, todoId) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.deleteTodo(todoId);
    broadcastTodosChanged();
    return { success: true };
  } catch (error) {
    console.error('删除任务失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 添加子任务
ipcMain.handle('add-subtask', async (event, todoId, subtask) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.addSubtask(todoId, subtask);
    broadcastTodosChanged();
    return { success: true };
  } catch (error) {
    console.error('添加子任务失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 更新子任务
ipcMain.handle('update-subtask', async (event, subtaskId, updates) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.updateSubtask(subtaskId, updates);
    broadcastTodosChanged();
    return { success: true };
  } catch (error) {
    console.error('更新子任务失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 删除子任务
ipcMain.handle('delete-subtask', async (event, subtaskId) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.deleteSubtask(subtaskId);
    broadcastTodosChanged();
    return { success: true };
  } catch (error) {
    console.error('删除子任务失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 批量替换子任务
ipcMain.handle('replace-subtasks', async (event, todoId, subtasks) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.replaceSubtasks(todoId, subtasks);
    broadcastTodosChanged();
    return { success: true };
  } catch (error) {
    console.error('批量替换子任务失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 添加进度记录
ipcMain.handle('add-progress', async (event, todoId, record) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.addProgressRecord(todoId, record);
    broadcastTodosChanged();
    return { success: true };
  } catch (error) {
    console.error('添加进度记录失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 更新进度记录
ipcMain.handle('update-progress', async (event, recordId, updates) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.updateProgressRecord(recordId, updates);
    broadcastTodosChanged();
    return { success: true };
  } catch (error) {
    console.error('更新进度记录失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 删除进度记录
ipcMain.handle('delete-progress', async (event, recordId) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.deleteProgressRecord(recordId);
    broadcastTodosChanged();
    return { success: true };
  } catch (error) {
    console.error('删除进度记录失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 选择图片文件
ipcMain.handle('select-image', async () => {
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [
        { name: '图片', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'] },
        { name: '视频', extensions: ['mp4', 'webm', 'ogg', 'mov', 'avi', 'mkv'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    });

    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, canceled: true };
    }

    const sourcePath = result.filePaths[0];
    const ext = path.extname(sourcePath).toLowerCase();
    const fileName = `${Date.now()}${ext}`;
    const imagesPath = getImagesPath();
    const destPath = path.join(imagesPath, fileName);

    // 复制文件到应用数据目录
    fs.copyFileSync(sourcePath, destPath);
    
    // 判断文件类型
    const videoExts = ['.mp4', '.webm', '.ogg', '.mov', '.avi', '.mkv'];
    const isVideo = videoExts.includes(ext);

    return { 
      success: true, 
      imagePath: destPath,
      fileName: fileName,
      isVideo: isVideo
    };
  } catch (error) {
    console.error('选择文件失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 读取图片/视频文件
ipcMain.handle('read-image', async (event, fileName) => {
  try {
    const imagesPath = getImagesPath();
    const filePath = path.join(imagesPath, fileName);
    if (!fs.existsSync(filePath)) {
      return { success: false, error: '文件不存在' };
    }

    const ext = path.extname(fileName).toLowerCase().slice(1);
    const videoExts = ['mp4', 'webm', 'ogg', 'mov', 'avi', 'mkv'];
    const isVideo = videoExts.includes(ext);
    
    if (isVideo) {
      // 视频文件返回本地文件路径
      return { 
        success: true, 
        isVideo: true,
        path: filePath,
        fileName: fileName
      };
    } else {
      // 图片文件返回 base64
      const imageData = fs.readFileSync(filePath);
      const base64 = imageData.toString('base64');
      
      return { 
        success: true, 
        isVideo: false,
        data: `data:image/${ext};base64,${base64}`
      };
    }
  } catch (error) {
    console.error('读取文件失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 删除图片文件
ipcMain.handle('delete-image', async (event, fileName) => {
  try {
    if (!fileName) return { success: true };
    
    const imagesPath = getImagesPath();
    const imagePath = path.join(imagesPath, fileName);
    if (fs.existsSync(imagePath)) {
      fs.unlinkSync(imagePath);
    }
    return { success: true };
  } catch (error) {
    console.error('删除图片失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 保存粘贴的图片/视频（base64）
ipcMain.handle('save-image-from-clipboard', async (event, base64Data) => {
  try {
    // 解析 base64 数据（支持图片和视频）
    const imageMatches = base64Data.match(/^data:image\/([a-zA-Z]+);base64,(.+)$/);
    const videoMatches = base64Data.match(/^data:video\/([a-zA-Z0-9]+);base64,(.+)$/);
    
    let ext, base64Content, isVideo = false;
    
    if (imageMatches) {
      ext = imageMatches[1];
      base64Content = imageMatches[2];
    } else if (videoMatches) {
      ext = videoMatches[1];
      base64Content = videoMatches[2];
      isVideo = true;
    } else {
      return { success: false, error: '无效的文件数据格式' };
    }

    const fileName = `${Date.now()}.${ext}`;
    const imagesPath = getImagesPath();
    const destPath = path.join(imagesPath, fileName);

    // 将 base64 转换为 buffer 并保存
    const buffer = Buffer.from(base64Content, 'base64');
    fs.writeFileSync(destPath, buffer);

    return { 
      success: true, 
      imagePath: destPath,
      fileName: fileName,
      isVideo: isVideo
    };
  } catch (error) {
    console.error('保存粘贴文件失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 设置密码
ipcMain.handle('set-password', async (event, password) => {
  try {
    if (!password) {
      return { success: false, error: '密码不能为空' };
    }
    if (!db) {
      throw new Error('数据库未初始化');
    }
    const encrypted = encryptPassword(password);
    db.setSetting('password', encrypted);
    return { success: true };
  } catch (error) {
    console.error('设置密码失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 验证密码
ipcMain.handle('verify-password', async (event, password) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    const encryptedPassword = db.getSetting('password');
    if (!encryptedPassword) {
      return { success: false, hasPassword: false };
    }
    const decrypted = decryptPassword(encryptedPassword);
    const isValid = decrypted === password;
    return { success: isValid, hasPassword: true };
  } catch (error) {
    console.error('验证密码失败:', error);
    return { success: false, hasPassword: true, error: error.message };
  }
});

// IPC 通信处理 - 检查是否设置了密码
ipcMain.handle('has-password', async () => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    const password = db.getSetting('password');
    return { hasPassword: !!password };
  } catch (error) {
    console.error('检查密码失败:', error);
    return { hasPassword: false };
  }
});

// IPC 通信处理 - 修改密码
ipcMain.handle('change-password', async (event, oldPassword, newPassword) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    // 先验证旧密码
    const encryptedPassword = db.getSetting('password');
    if (!encryptedPassword) {
      return { success: false, error: '未设置密码' };
    }
    const decrypted = decryptPassword(encryptedPassword);
    if (decrypted !== oldPassword) {
      return { success: false, error: '旧密码不正确' };
    }
    // 设置新密码
    const encrypted = encryptPassword(newPassword);
    db.setSetting('password', encrypted);
    return { success: true };
  } catch (error) {
    console.error('修改密码失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 清除密码
ipcMain.handle('clear-password', async (event, password) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    // 先验证密码
    const encryptedPassword = db.getSetting('password');
    if (!encryptedPassword) {
      return { success: false, error: '未设置密码' };
    }
    const decrypted = decryptPassword(encryptedPassword);
    if (decrypted !== password) {
      return { success: false, error: '密码不正确' };
    }
    // 清除密码
    db.deleteSetting('password');
    return { success: true };
  } catch (error) {
    console.error('清除密码失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 设置 DeepSeek API 密钥
ipcMain.handle('set-deepseek-key', async (event, apiKey) => {
  try {
    if (!apiKey) {
      return { success: false, error: 'API 密钥不能为空' };
    }
    if (!db) {
      throw new Error('数据库未初始化');
    }
    const encrypted = encryptPassword(apiKey); // 复用加密函数
    db.setSetting('deepseek_api_key', encrypted);
    return { success: true };
  } catch (error) {
    console.error('设置 DeepSeek API 密钥失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 获取 DeepSeek API 密钥
ipcMain.handle('get-deepseek-key', async () => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    const encrypted = db.getSetting('deepseek_api_key');
    if (!encrypted) {
      return { success: false, key: '' };
    }
    const decrypted = decryptPassword(encrypted);
    return { success: true, key: decrypted };
  } catch (error) {
    console.error('获取 DeepSeek API 密钥失败:', error);
    return { success: false, key: '', error: error.message };
  }
});

// IPC 通信处理 - 检查是否设置了 DeepSeek API 密钥
ipcMain.handle('has-deepseek-key', async () => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    const apiKey = db.getSetting('deepseek_api_key');
    return { hasKey: !!apiKey };
  } catch (error) {
    console.error('检查 DeepSeek API 密钥失败:', error);
    return { hasKey: false };
  }
});

// IPC 通信处理 - 删除 DeepSeek API 密钥
ipcMain.handle('delete-deepseek-key', async () => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.deleteSetting('deepseek_api_key');
    return { success: true };
  } catch (error) {
    console.error('删除 DeepSeek API 密钥失败:', error);
    return { success: false, error: error.message };
  }
});

// ==================== 豆包 API 配置处理 ====================

// IPC 通信处理 - 设置豆包 API 配置
ipcMain.handle('set-doubao-config', async (event, config) => {
  try {
    if (!config.apiKey) {
      return { success: false, error: 'API 密钥不能为空' };
    }
    if (!db) {
      throw new Error('数据库未初始化');
    }
    const encrypted = encryptPassword(config.apiKey);
    db.setSetting('doubao_api_key', encrypted);
    db.setSetting('doubao_endpoint', config.endpoint || 'https://ark.cn-beijing.volces.com/api/v3');
    db.setSetting('doubao_model', config.model || 'ep-20241211105939-jpn2s');
    return { success: true };
  } catch (error) {
    console.error('设置豆包 API 配置失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 获取豆包 API 配置
ipcMain.handle('get-doubao-config', async () => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    const encrypted = db.getSetting('doubao_api_key');
    if (!encrypted) {
      return { success: false, key: '', endpoint: '', model: '' };
    }
    const decrypted = decryptPassword(encrypted);
    const endpoint = db.getSetting('doubao_endpoint') || 'https://ark.cn-beijing.volces.com/api/v3';
    const model = db.getSetting('doubao_model') || 'ep-20241211105939-jpn2s';
    return { 
      success: true, 
      key: decrypted,
      endpoint,
      model
    };
  } catch (error) {
    console.error('获取豆包 API 配置失败:', error);
    return { success: false, key: '', endpoint: '', model: '', error: error.message };
  }
});

// IPC 通信处理 - 删除豆包 API 配置
ipcMain.handle('delete-doubao-config', async () => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.deleteSetting('doubao_api_key');
    db.deleteSetting('doubao_endpoint');
    db.deleteSetting('doubao_model');
    return { success: true };
  } catch (error) {
    console.error('删除豆包 API 配置失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 获取当前数据路径
ipcMain.handle('get-data-path', async () => {
  try {
    return {
      success: true,
      path: currentDataPath,
      isDefault: currentDataPath === app.getPath('userData')
    };
  } catch (error) {
    console.error('获取数据路径失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 选择新的数据路径
ipcMain.handle('select-data-path', async () => {
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory', 'createDirectory'],
      title: '选择数据存储路径',
      buttonLabel: '选择文件夹'
    });

    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, canceled: true };
    }

    return {
      success: true,
      path: result.filePaths[0]
    };
  } catch (error) {
    console.error('选择数据路径失败:', error);
    return { success: false, error: error.message };
  }
});

// 复制文件夹内容
function copyFolderSync(source, target) {
  if (!fs.existsSync(target)) {
    fs.mkdirSync(target, { recursive: true });
  }

  const files = fs.readdirSync(source);
  for (const file of files) {
    const sourcePath = path.join(source, file);
    const targetPath = path.join(target, file);
    
    if (fs.statSync(sourcePath).isDirectory()) {
      copyFolderSync(sourcePath, targetPath);
    } else {
      fs.copyFileSync(sourcePath, targetPath);
    }
  }
}

// IPC 通信处理 - 更改数据路径（包含数据迁移）
ipcMain.handle('change-data-path', async (event, newPath) => {
  try {
    // 验证新路径
    if (!newPath || newPath === currentDataPath) {
      return { success: false, error: '路径无效或与当前路径相同' };
    }

    // 确保新路径存在
    if (!fs.existsSync(newPath)) {
      return { success: false, error: '路径不存在' };
    }

    const oldPath = currentDataPath;
    const oldDbPath = getDatabasePath();
    const oldImagesPath = getImagesPath();

    // 初始化新数据目录
    if (!initDataDirectory(newPath)) {
      return { success: false, error: '初始化新数据目录失败' };
    }

    // 迁移数据文件
    let migratedFiles = [];
    
    // 复制数据库文件
    const newDbPath = path.join(newPath, 'todox.db');
    if (fs.existsSync(oldDbPath)) {
      fs.copyFileSync(oldDbPath, newDbPath);
      migratedFiles.push('todox.db');
      
      // 同时复制 WAL 和 SHM 文件（如果存在）
      const oldWalPath = oldDbPath + '-wal';
      const oldShmPath = oldDbPath + '-shm';
      if (fs.existsSync(oldWalPath)) {
        fs.copyFileSync(oldWalPath, newDbPath + '-wal');
      }
      if (fs.existsSync(oldShmPath)) {
        fs.copyFileSync(oldShmPath, newDbPath + '-shm');
      }
    }

    // 复制 images 文件夹
    const newImagesPath = path.join(newPath, 'images');
    if (fs.existsSync(oldImagesPath)) {
      copyFolderSync(oldImagesPath, newImagesPath);
      const imageFiles = fs.readdirSync(oldImagesPath);
      migratedFiles.push(`images (${imageFiles.length} 个文件)`);
    }

    // 关闭当前数据库连接
    if (db) {
      db.close();
    }

    // 更新当前数据路径
    currentDataPath = newPath;

    // 重新初始化数据库
    initDatabase();

    // 保存新路径到设置
    saveCustomDataPath();

    return {
      success: true,
      oldPath,
      newPath,
      migratedFiles
    };
  } catch (error) {
    console.error('更改数据路径失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 重置数据路径为默认
ipcMain.handle('reset-data-path', async () => {
  try {
    const defaultPath = app.getPath('userData');
    
    if (currentDataPath === defaultPath) {
      return { success: false, error: '当前已是默认路径' };
    }

    // 关闭当前数据库连接
    if (db) {
      db.close();
    }

    currentDataPath = defaultPath;
    initDataDirectory(currentDataPath);
    
    // 重新初始化数据库
    initDatabase();
    
    saveCustomDataPath();

    return {
      success: true,
      path: currentDataPath
    };
  } catch (error) {
    console.error('重置数据路径失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 获取开机自启状态
ipcMain.handle('get-auto-launch', async () => {
  try {
    const enabled = app.getLoginItemSettings().openAtLogin;
    return {
      success: true,
      enabled
    };
  } catch (error) {
    console.error('获取开机自启状态失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 设置开机自启
ipcMain.handle('set-auto-launch', async (event, enabled) => {
  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      openAsHidden: false // 启动时不隐藏窗口
    });
    
    return { success: true };
  } catch (error) {
    console.error('设置开机自启失败:', error);
    return { success: false, error: error.message };
  }
});


// IPC 通信处理 - 加载会话列表
ipcMain.handle('load-conversations', async () => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    const conversations = db.getConversations();
    const currentConversationId = db.getCurrentConversationId();
    return { 
      success: true, 
      data: {
        conversations,
        currentConversationId
      }
    };
  } catch (error) {
    console.error('加载会话列表失败:', error);
    return { 
      success: false, 
      error: error.message,
      data: {
        conversations: [],
        currentConversationId: null
      }
    };
  }
});

// IPC 通信处理 - 保存会话列表（批量，仅用于兼容）
ipcMain.handle('save-conversations', async (event, conversationsData) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.saveConversations(conversationsData);
    if (conversationsData.currentConversationId !== undefined) {
      db.setCurrentConversationId(conversationsData.currentConversationId);
    }
    return { success: true };
  } catch (error) {
    console.error('保存会话列表失败:', error);
    return { success: false, error: error.message };
  }
});

// ==================== 文档相关 IPC ====================

// IPC 通信处理 - 获取所有文档
ipcMain.handle('get-documents', async () => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    
    const documents = db.getDocuments();
    return { success: true, documents };
  } catch (error) {
    console.error('获取文档列表失败:', error);
    return { success: false, error: error.message, documents: [] };
  }
});

// IPC 通信处理 - 添加文档
ipcMain.handle('add-document', async (event, document) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    
    db.addDocument(document);
    return { success: true };
  } catch (error) {
    console.error('添加文档失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 更新文档
ipcMain.handle('update-document', async (event, documentId, updates) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    
    db.updateDocument(documentId, updates);
    return { success: true };
  } catch (error) {
    console.error('更新文档失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 删除文档
ipcMain.handle('delete-document', async (event, documentId) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    
    db.deleteDocument(documentId);
    return { success: true };
  } catch (error) {
    console.error('删除文档失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 获取当前文档 ID
ipcMain.handle('get-current-document-id', async () => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    
    const documentId = db.getCurrentDocumentId();
    return { success: true, documentId };
  } catch (error) {
    console.error('获取当前文档ID失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 设置当前文档 ID
ipcMain.handle('set-current-document-id', async (event, documentId) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }

    db.setCurrentDocumentId(documentId);
    return { success: true };
  } catch (error) {
    console.error('设置当前文档ID失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 移动文档
ipcMain.handle('move-document', async (event, documentId, newParentId, newOrderIndex) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }

    db.moveDocument(documentId, newParentId, newOrderIndex);
    return { success: true };
  } catch (error) {
    console.error('移动文档失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 获取文件夹的所有子孙ID
ipcMain.handle('get-descendant-ids', async (event, folderId) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }

    const ids = db.getDescendantIds(folderId);
    return { success: true, ids };
  } catch (error) {
    console.error('获取子孙ID失败:', error);
    return { success: false, error: error.message, ids: [] };
  }
});

// IPC 通信处理 - 添加单个会话
ipcMain.handle('add-conversation', async (event, conversation) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.addConversation(conversation);
    return { success: true };
  } catch (error) {
    console.error('添加会话失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 更新单个会话
ipcMain.handle('update-conversation', async (event, conversationId, updates) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.updateConversation(conversationId, updates);
    return { success: true };
  } catch (error) {
    console.error('更新会话失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 删除单个会话
ipcMain.handle('delete-conversation', async (event, conversationId) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.deleteConversation(conversationId);
    return { success: true };
  } catch (error) {
    console.error('删除会话失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 添加消息
ipcMain.handle('add-message', async (event, conversationId, message, order) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.addMessage(conversationId, message, order);
    return { success: true };
  } catch (error) {
    console.error('添加消息失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 更新消息
ipcMain.handle('update-message', async (event, messageId, updates) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.updateMessage(messageId, updates);
    return { success: true };
  } catch (error) {
    console.error('更新消息失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 删除消息
ipcMain.handle('delete-message', async (event, messageId) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.deleteMessage(messageId);
    return { success: true };
  } catch (error) {
    console.error('删除消息失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 设置当前会话ID
ipcMain.handle('set-current-conversation', async (event, conversationId) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.setCurrentConversationId(conversationId);
    return { success: true };
  } catch (error) {
    console.error('设置当前会话失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 获取应用版本
ipcMain.handle('get-app-version', async () => {
  try {
    return {
      success: true,
      version: app.getVersion()
    };
  } catch (error) {
    console.error('获取应用版本失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 导出项目
ipcMain.handle('export-project', async (event, fileName, encryptedData) => {
  try {
    // 显示保存文件对话框
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '导出项目',
      defaultPath: fileName,
      filters: [
        { name: 'TodoX 项目文件', extensions: ['todox'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    });
    
    if (result.canceled) {
      return { success: false, error: '用户取消操作' };
    }
    
    // 写入文件
    fs.writeFileSync(result.filePath, encryptedData, 'utf-8');
    
    return { 
      success: true, 
      filePath: result.filePath 
    };
  } catch (error) {
    console.error('导出项目失败:', error);
    return { success: false, error: error.message };
  }
});

// IPC 通信处理 - 导入项目
ipcMain.handle('import-project', async () => {
  try {
    // 显示打开文件对话框
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '导入项目',
      properties: ['openFile'],
      filters: [
        { name: 'TodoX 项目文件', extensions: ['todox'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    });
    
    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, error: '用户取消操作' };
    }
    
    // 读取文件
    const filePath = result.filePaths[0];
    const data = fs.readFileSync(filePath, 'utf-8');
    
    return { 
      success: true, 
      data: data,
      filePath: filePath
    };
  } catch (error) {
    console.error('导入项目失败:', error);
    return { success: false, error: error.message };
  }
});

// ==================== 情感分析 IPC 处理器 ====================

// 人物管理
ipcMain.handle('get-persons', async () => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    const persons = db.getPersons();
    return { success: true, persons };
  } catch (error) {
    console.error('获取人物列表失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('get-person', async (event, personId) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    const person = db.getPerson(personId);
    return { success: true, person };
  } catch (error) {
    console.error('获取人物失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('add-person', async (event, person) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.addPerson(person);
    return { success: true };
  } catch (error) {
    console.error('添加人物失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('update-person', async (event, personId, updates) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.updatePerson(personId, updates);
    return { success: true };
  } catch (error) {
    console.error('更新人物失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('delete-person', async (event, personId) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.deletePerson(personId);
    return { success: true };
  } catch (error) {
    console.error('删除人物失败:', error);
    return { success: false, error: error.message };
  }
});

// 聊天记录管理
ipcMain.handle('get-chat-records', async (event, personId, limit = 1000) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    const records = db.getChatRecords(personId, limit);
    return { success: true, records };
  } catch (error) {
    console.error('获取聊天记录失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('add-chat-record', async (event, record) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.addChatRecord(record);
    return { success: true };
  } catch (error) {
    console.error('添加聊天记录失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('add-chat-records', async (event, records) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.addChatRecords(records);
    return { success: true };
  } catch (error) {
    console.error('批量添加聊天记录失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('delete-chat-record', async (event, recordId) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.deleteChatRecord(recordId);
    return { success: true };
  } catch (error) {
    console.error('删除聊天记录失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('clear-chat-records', async (event, personId) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.clearChatRecords(personId);
    return { success: true };
  } catch (error) {
    console.error('清空聊天记录失败:', error);
    return { success: false, error: error.message };
  }
});

// 日记管理
ipcMain.handle('get-diaries', async (event, personId, limit = 100) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    const diaries = db.getDiaries(personId, limit);
    return { success: true, diaries };
  } catch (error) {
    console.error('获取日记失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('add-diary', async (event, diary) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.addDiary(diary);
    return { success: true };
  } catch (error) {
    console.error('添加日记失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('update-diary', async (event, diaryId, updates) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.updateDiary(diaryId, updates);
    return { success: true };
  } catch (error) {
    console.error('更新日记失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('delete-diary', async (event, diaryId) => {
  try {
    if (!db) {
      throw new Error('数据库未初始化');
    }
    db.deleteDiary(diaryId);
    return { success: true };
  } catch (error) {
    console.error('删除日记失败:', error);
    return { success: false, error: error.message };
  }
});
