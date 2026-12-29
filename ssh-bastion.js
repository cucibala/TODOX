const crypto = require('crypto');

const DEFAULT_TOTP_CONFIG = {
  digits: 6,
  period: 30,
  algorithm: 'sha1',
  encoding: 'base32',
  minValidity: 10
};

const VALID_ALGORITHMS = new Set(['sha1', 'sha256', 'sha512']);
const VALID_ENCODINGS = new Set(['auto', 'base32', 'base64', 'raw']);
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function parseOtpAuthUri(rawInput = '') {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed.toLowerCase().startsWith('otpauth://')) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    const secret = String(parsed.searchParams.get('secret') || '').trim();
    if (!secret) return null;

    const algorithm = String(parsed.searchParams.get('algorithm') || 'sha1').trim().toLowerCase();
    const digits = Number.parseInt(parsed.searchParams.get('digits') || '6', 10);
    const period = Number.parseInt(parsed.searchParams.get('period') || '30', 10);

    return {
      secret,
      config: normalizeTotpConfig({
        algorithm,
        digits,
        period,
        encoding: 'base32'
      })
    };
  } catch (error) {
    return null;
  }
}

function normalizeTotpConfig(input = {}) {
  let source = input;
  if (typeof source === 'string') {
    try {
      source = source.trim() ? JSON.parse(source) : {};
    } catch (error) {
      source = {};
    }
  }
  if (!source || typeof source !== 'object') {
    source = {};
  }

  const digitsRaw = Number.parseInt(source.digits, 10);
  const periodRaw = Number.parseInt(source.period, 10);
  const minValidityRaw = Number(source.minValidity ?? source.min_validity);
  const algoRaw = String(source.algorithm || DEFAULT_TOTP_CONFIG.algorithm).trim().toLowerCase();
  const encodingRaw = String(source.encoding || DEFAULT_TOTP_CONFIG.encoding).trim().toLowerCase();

  const digits = Number.isInteger(digitsRaw) && digitsRaw >= 6 && digitsRaw <= 10
    ? digitsRaw
    : DEFAULT_TOTP_CONFIG.digits;
  const period = Number.isInteger(periodRaw) && periodRaw > 0
    ? periodRaw
    : DEFAULT_TOTP_CONFIG.period;
  const algorithm = VALID_ALGORITHMS.has(algoRaw) ? algoRaw : DEFAULT_TOTP_CONFIG.algorithm;
  const encoding = VALID_ENCODINGS.has(encodingRaw) ? encodingRaw : DEFAULT_TOTP_CONFIG.encoding;
  const minValidity = Number.isFinite(minValidityRaw) && minValidityRaw >= 0 && minValidityRaw < period
    ? minValidityRaw
    : Math.min(DEFAULT_TOTP_CONFIG.minValidity, Math.max(0, period - 1));

  return {
    digits,
    period,
    algorithm,
    encoding,
    minValidity
  };
}

function extractTotpSecretAndConfig(secretInput = '', configInput = {}) {
  const parsedUri = parseOtpAuthUri(secretInput);
  if (parsedUri) {
    const merged = normalizeTotpConfig({
      ...parsedUri.config,
      ...(typeof configInput === 'string' ? (() => { try { return JSON.parse(configInput); } catch (e) { return {}; } })() : (configInput || {}))
    });
    return {
      secret: parsedUri.secret,
      config: merged
    };
  }

  return {
    secret: String(secretInput || '').trim(),
    config: normalizeTotpConfig(configInput)
  };
}

function decodeBase32(secret) {
  const cleaned = String(secret || '').replace(/[\s-]+/g, '').toUpperCase().replace(/=+$/, '');
  if (!cleaned) {
    throw new Error('Base32 TOTP 密钥不能为空');
  }

  let bits = 0;
  let value = 0;
  const bytes = [];

  for (let i = 0; i < cleaned.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(cleaned[i]);
    if (idx === -1) {
      throw new Error(`无效的 Base32 字符: ${cleaned[i]}`);
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  if (bytes.length === 0) {
    throw new Error('Base32 TOTP 密钥长度不足');
  }
  return Buffer.from(bytes);
}

function decodeTotpSecret(secretInput, encodingInput = 'base32') {
  const normalized = String(secretInput || '').replace(/\s+/g, '');
  if (!normalized) {
    throw new Error('TOTP 密钥为空');
  }

  let encoding = String(encodingInput || 'base32').trim().toLowerCase();
  if (encoding === 'auto') {
    encoding = /[+/=]/.test(normalized) ? 'base64' : 'base32';
  }

  if (encoding === 'base32') {
    return decodeBase32(normalized);
  }
  if (encoding === 'base64') {
    const padLen = (4 - (normalized.length % 4)) % 4;
    const padded = normalized + '='.repeat(padLen);
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(padded)) {
      throw new Error('无效的 Base64 TOTP 密钥');
    }
    const buf = Buffer.from(padded, 'base64');
    if (buf.length === 0) {
      throw new Error('Base64 TOTP 密钥为空');
    }
    return buf;
  }
  if (encoding === 'raw') {
    return Buffer.from(normalized, 'utf8');
  }

  throw new Error(`不支持的 TOTP 密钥编码: ${encoding}`);
}

function generateTotpAt(secretInput, options = {}) {
  const { secret, config } = extractTotpSecretAndConfig(secretInput, options);
  const key = decodeTotpSecret(secret, config.encoding);
  const nowSeconds = options.timestamp !== undefined && options.timestamp !== null
    ? Number(options.timestamp)
    : Date.now() / 1000;

  const counter = Math.floor(nowSeconds / config.period);
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  counterBuffer.writeUInt32BE(counter >>> 0, 4);

  const digest = crypto.createHmac(config.algorithm, key).update(counterBuffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);

  const modulo = Math.pow(10, config.digits);
  const code = String(binary % modulo).padStart(config.digits, '0');
  const windowStart = counter * config.period;
  const windowEnd = windowStart + config.period;
  const remainingSeconds = Math.max(0, windowEnd - nowSeconds);

  return {
    code,
    windowStart,
    windowEnd,
    remainingSeconds,
    period: config.period,
    digits: config.digits
  };
}

async function generateVerifiedTotp(secretInput, configInput = {}, hooks = {}) {
  const { secret, config } = extractTotpSecretAndConfig(secretInput, configInput);
  if (!secret) {
    throw new Error('未配置 TOTP 密钥');
  }

  const onWait = typeof hooks.onWait === 'function' ? hooks.onWait : null;
  const signal = hooks.signal || null;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (signal?.aborted) {
      throw new Error('TOTP 生成已取消');
    }

    let nowSeconds = Date.now() / 1000;
    const remaining = config.period - (nowSeconds % config.period);
    if (config.minValidity > 0 && remaining < config.minValidity) {
      const waitSeconds = remaining + 0.08;
      if (onWait) {
        onWait(waitSeconds);
      }
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, Math.ceil(waitSeconds * 1000));
        if (signal) {
          signal.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new Error('TOTP 等待已取消'));
          }, { once: true });
        }
      });
      nowSeconds = Date.now() / 1000;
    }

    const generated = generateTotpAt(secret, { ...config, timestamp: nowSeconds });
    const checkedAt = Date.now() / 1000;
    if (
      checkedAt < generated.windowStart ||
      checkedAt >= generated.windowEnd ||
      generated.windowEnd - checkedAt < config.minValidity
    ) {
      continue;
    }

    const expected = generateTotpAt(secret, { ...config, timestamp: checkedAt });
    const codeBuf = Buffer.from(generated.code, 'utf8');
    const expBuf = Buffer.from(expected.code, 'utf8');
    if (
      generated.code.length === config.digits &&
      /^\d+$/.test(generated.code) &&
      codeBuf.length === expBuf.length &&
      crypto.timingSafeEqual(codeBuf, expBuf)
    ) {
      return generated;
    }
  }

  throw new Error('TOTP 本地校验连续 3 次未通过，已停止发送');
}

function parseHostsTsv(content = '') {
  const text = String(content || '').replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/);
  const assets = [];

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    if (!rawLine || !rawLine.trim()) continue;
    if (rawLine.trim().startsWith('#')) continue;

    const cols = rawLine.split('\t').map(item => item.trim());
    if (cols.length < 2) continue;

    const first = cols[0].toLowerCase();
    const second = cols[1].toLowerCase();
    if (first === 'alias' && (second === 'asset_name' || second === 'assetname' || second === 'name')) {
      continue;
    }

    const alias = cols[0];
    const assetName = cols[1];
    const host = cols[2] || assetName;
    const portNum = Number.parseInt(cols[3] || '22', 10);
    const port = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? portNum : 22;
    const username = cols[4] || 'root';
    const note = cols.slice(5).join(' ').trim();

    if (!alias && !assetName) continue;

    assets.push({
      alias: alias || assetName,
      assetName: assetName || alias,
      host,
      port,
      username,
      note
    });
  }

  return assets;
}

function stripAnsi(text = '') {
  return String(text || '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '');
}

function classifyInteractivePrompt(promptText = '') {
  const text = String(promptText || '');
  if (/\([Ss][Mm][Ss]\)|sms\s*code|短信|手机验证码/i.test(text)) {
    return 'sms';
  }
  if (/totp|verification\s*code|otp|authenticator|动态口令|动态码|令牌/i.test(text)) {
    return 'totp';
  }
  if (/password|passcode|密码/i.test(text)) {
    return 'password';
  }
  return 'unknown';
}

class GateShellAutomator {
  constructor(options = {}) {
    this.mode = options.mode || 'ssh2'; // 'ssh2' | 'native'
    this.bastion = options.bastion || {};
    this.write = typeof options.write === 'function' ? options.write : () => {};
    this.onStateChange = typeof options.onStateChange === 'function' ? options.onStateChange : () => {};
    this.onNotice = typeof options.onNotice === 'function' ? options.onNotice : () => {};
    this.onMfaPrompt = typeof options.onMfaPrompt === 'function' ? options.onMfaPrompt : null;

    this.state = 'authenticating'; // authenticating | waiting-sms | gateshell-menu | switching-asset | in-asset | error | closed
    this.currentAsset = null;
    this.pendingAsset = options.initialAsset || null;
    this.returningToMenu = false;

    this.tailBuffer = '';
    this.bastionPasswordSent = false;
    this.bastionTotpSent = false;
    this.smsPrompted = false;
    this.totpGenerating = false;
    this.assetSearchSent = false;
    this.assetPromptCounts = {
      username: 0,
      password: 0,
      protocol: 0,
      port: 0,
      hostKey: 0
    };
    this.lastActionAt = 0;
    this.lastPromptAt = {
      username: 0,
      password: 0,
      protocol: 0,
      port: 0,
      hostKey: 0
    };
    this.timers = new Set();
    this.searchTimers = new Set();
    this.disposed = false;
    this.abortController = new AbortController();
  }

  schedule(fn, delayMs) {
    if (this.disposed) return null;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (!this.disposed) {
        fn();
      }
    }, delayMs);
    this.timers.add(timer);
    return timer;
  }

  scheduleSearch(fn, delayMs) {
    if (this.disposed) return null;
    const timer = setTimeout(() => {
      this.searchTimers.delete(timer);
      if (!this.disposed) {
        fn();
      }
    }, delayMs);
    this.searchTimers.add(timer);
    return timer;
  }

  clearSearchTimers() {
    for (const timer of this.searchTimers) {
      clearTimeout(timer);
    }
    this.searchTimers.clear();
  }

  dispose() {
    this.disposed = true;
    try {
      this.abortController.abort();
    } catch (error) {
      // ignore
    }
    this.clearSearchTimers();
    for (const timer of this.timers) {
      clearTimeout(timer);
    }
    this.timers.clear();
  }

  setState(nextState, extra = {}) {
    const changed = this.state !== nextState || Boolean(extra.force);
    this.state = nextState;
    if (changed) {
      this.onStateChange({
        state: this.state,
        currentAsset: this.currentAsset ? { ...this.currentAsset, password: '' } : null,
        pendingAsset: this.pendingAsset ? { ...this.pendingAsset, password: '' } : null,
        ...extra
      });
    }
  }

  getSnapshot() {
    return {
      state: this.state,
      currentAsset: this.currentAsset ? { ...this.currentAsset, password: '' } : null,
      pendingAsset: this.pendingAsset ? { ...this.pendingAsset, password: '' } : null
    };
  }

  resetAssetPromptCounters() {
    this.assetSearchSent = false;
    this.assetPromptCounts = {
      username: 0,
      password: 0,
      protocol: 0,
      port: 0,
      hostKey: 0
    };
    this.lastPromptAt = {
      username: 0,
      password: 0,
      protocol: 0,
      port: 0,
      hostKey: 0
    };
  }

  requestSwitchAsset(asset, options = {}) {
    if (this.disposed) return { queued: false, reason: 'disposed' };
    if (!asset || !asset.assetName) {
      throw new Error('目标资产缺少堡垒机资产名 (assetName)');
    }

    this.pendingAsset = { ...asset };
    this.resetAssetPromptCounters();

    if (this.state === 'gateshell-menu') {
      this.triggerAssetSearch();
      return { queued: true, immediate: true, state: this.state };
    }

    if (this.state === 'in-asset' && options.autoExitCurrent !== false) {
      this.returningToMenu = true;
      this.onNotice(`正在从当前资产退出以切换到 ${asset.name || asset.assetName}...`);
      this.write('exit\r');
      this.setState('switching-asset', {
        force: true,
        message: `正在退出当前资产并切换到 ${asset.name || asset.assetName}...`
      });
      return { queued: true, immediate: false, exitingCurrent: true, state: this.state };
    }

    this.onNotice(`已排队目标资产 ${asset.name || asset.assetName}，待进入 GateShell 菜单后自动跳转`);
    return { queued: true, immediate: false, state: this.state };
  }

  requestReturnToMenu() {
    if (this.disposed) return;
    this.pendingAsset = null;
    this.returningToMenu = true;
    this.resetAssetPromptCounters();
    if (this.state === 'in-asset' || this.state === 'switching-asset') {
      this.onNotice('正在退出当前目标资产，返回 GateShell 菜单...');
      this.write('exit\r');
    }
  }

  triggerAssetSearch() {
    if (this.disposed || !this.pendingAsset || this.assetSearchSent) return;
    if (this.state !== 'gateshell-menu') return;
    const asset = this.pendingAsset;
    const searchKey = String(asset.assetName || '').trim();
    if (!searchKey) return;

    this.clearSearchTimers();
    this.assetSearchSent = true;
    this.setState('switching-asset', {
      force: true,
      message: `正在 GateShell 中搜索并进入资产：${asset.name || searchKey}`
    });
    this.onNotice(`GateShell 自动搜索资产：${searchKey}`);

    this.write('/');
    this.scheduleSearch(() => {
      if (this.state !== 'switching-asset') return;
      this.write(`${searchKey}\r`);
      this.scheduleSearch(() => {
        if (this.state !== 'switching-asset') return;
        this.write('\r');
      }, 450);
    }, 220);
  }

  resolveEffectiveAssetUsername(asset) {
    if (this.bastion && this.bastion.assetUsername) {
      // 如果资产本身专门设置了不同于默认 root 的账号则用资产账号，否则统一使用堡垒机默认目标账号
      const assetUser = String(asset?.username || '').trim();
      if (assetUser && assetUser !== 'root') {
        return assetUser;
      }
      return String(this.bastion.assetUsername).trim();
    }
    return String(asset?.username || '').trim() || 'root';
  }

  resolveEffectiveAssetPassword(asset) {
    if (asset && asset.password) {
      return String(asset.password);
    }
    if (this.bastion && this.bastion.assetPassword) {
      return String(this.bastion.assetPassword);
    }
    return '';
  }

  handleChunk(rawChunk = '') {
    if (this.disposed || !rawChunk) return;
    const clean = stripAnsi(String(rawChunk)).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (!clean) return;

    this.tailBuffer = `${this.tailBuffer}${clean}`;
    if (this.tailBuffer.length > 4096) {
      this.tailBuffer = this.tailBuffer.slice(this.tailBuffer.length - 4096);
    }

    const recent = this.tailBuffer.slice(-800);

    // 1. 原生 SSH (node-pty) 模式下的堡垒机认证提示自动应答
    if (this.mode === 'native' && (this.state === 'authenticating' || this.state === 'waiting-sms')) {
      if (/are you sure you want to continue connecting/i.test(clean)) {
        this.write('yes\r');
        this.tailBuffer = '';
        return;
      }

      if (/mfa challenge was expired/i.test(clean)) {
        this.setState('error', { message: 'SMS/MFA 验证已超时过期，请重新连接堡垒机' });
        this.onNotice('MFA 验证已超时过期，请重新连接堡垒机');
        return;
      }

      if (/mfa verification failure/i.test(clean)) {
        this.setState('error', { message: 'MFA 验证失败，请检查系统时间或等待 60 秒后重试' });
        this.onNotice('MFA 验证失败，已停止自动重试');
        return;
      }

      if (/permission denied|authentication failed|unable to authenticate/i.test(clean)) {
        this.setState('error', { message: '堡垒机认证失败，请检查密码是否已轮换（已停止自动重试防锁号）' });
        this.onNotice('堡垒机认证失败，已停止自动重试');
        return;
      }

      if (/[Vv]erification code[^:\r\n]*\([Ss][Mm][Ss]\)[^:\r\n]*:/i.test(recent) && !this.smsPrompted) {
        this.smsPrompted = true;
        this.tailBuffer = '';
        this.setState('waiting-sms', { message: '等待输入短信验证码 (SMS)' });
        if (this.onMfaPrompt) {
          this.onMfaPrompt({
            kind: 'sms',
            prompt: '请输入收到的堡垒机短信验证码 (SMS)'
          });
        }
        return;
      }

      if (
        /[Vv]erification code[^:\r\n]*:/i.test(recent) &&
        !/\([Ss][Mm][Ss]\)/i.test(recent) &&
        !this.bastionTotpSent &&
        !this.totpGenerating
      ) {
        this.bastionTotpSent = true;
        this.tailBuffer = '';
        if (this.bastion.totpSecret) {
          this.totpGenerating = true;
          generateVerifiedTotp(this.bastion.totpSecret, this.bastion.totpConfig, {
            signal: this.abortController.signal,
            onWait: (waitSec) => {
              this.onNotice(`TOTP 即将刷新，等待 ${waitSec.toFixed(1)} 秒后自动填入下一时间窗验证码...`);
            }
          })
            .then((result) => {
              this.totpGenerating = false;
              if (!this.disposed) {
                this.onNotice('已自动生成并填入 TOTP 动态验证码');
                this.write(`${result.code}\r`);
              }
            })
            .catch((error) => {
              this.totpGenerating = false;
              if (!this.disposed) {
                this.onNotice(`自动生成 TOTP 失败：${error.message}`);
              }
            });
        } else if (this.onMfaPrompt) {
          this.onMfaPrompt({
            kind: 'totp',
            prompt: '请输入堡垒机 TOTP 动态验证码'
          });
        }
        return;
      }

      if (/[Pp]assword[^:\r\n]*:\s*$/.test(recent) && !this.bastionPasswordSent && this.bastion.password) {
        this.bastionPasswordSent = true;
        this.tailBuffer = '';
        this.onNotice('已自动填入堡垒机密码');
        this.write(`${this.bastion.password}\r`);
        return;
      }
    }

    // 2. 检测进入 GateShell 菜单（首次进入或从目标资产 exit 返回）
    const isGateShellBanner = /\[GateShell\]/i.test(recent);
    const hasAssetListReady = /\d+\/\d+,\s*(?:name|ip|group)-(?:asc|desc)/i.test(recent);

    if (isGateShellBanner || hasAssetListReady) {
      if (this.state !== 'gateshell-menu' || this.returningToMenu) {
        this.returningToMenu = false;
        this.currentAsset = null;
        this.smsPrompted = false;
        this.resetAssetPromptCounters();
        this.tailBuffer = '';
        this.setState('gateshell-menu', {
          force: true,
          message: '已进入 GateShell 资产菜单（会话可复用）'
        });

        if (this.pendingAsset) {
          const searchDelay = hasAssetListReady ? 260 : 650;
          this.clearSearchTimers();
          this.scheduleSearch(() => {
            this.triggerAssetSearch();
          }, searchDelay);
        }
        return;
      }
    }

    // 3. 目标资产二次登录字段自动应答（无论点击左侧进入还是终端手动选机器，只要通过堡垒机认证均生效）
    if (this.state !== 'authenticating' && this.state !== 'waiting-sms' && this.state !== 'error') {
      const target = this.pendingAsset || {};
      const assetUsername = this.resolveEffectiveAssetUsername(target);
      const assetPassword = this.resolveEffectiveAssetPassword(target);
      const assetPort = Number(target.port) || 22;
      const now = Date.now();
      const canReply = (field, maxCount = 3, cooldownMs = 600) => {
        return this.assetPromptCounts[field] < maxCount && (now - (this.lastPromptAt[field] || 0)) >= cooldownMs;
      };
      const markReplied = (field) => {
        this.assetPromptCounts[field] += 1;
        this.lastPromptAt[field] = now;
        this.tailBuffer = '';
      };

      // 优先检查最近的末尾内容（支持分片 chunk，不再受单包截断影响）
      const promptTail = recent.slice(-260);

      if (/<<\s*PROTOCOL\s*>>/i.test(promptTail) && canReply('protocol', 3, 600)) {
        markReplied('protocol');
        this.onNotice('已自动应答目标资产协议：ssh');
        this.write('ssh\r');
        return;
      }

      if (/<<\s*PORT\s*>>/i.test(promptTail) && canReply('port', 3, 600)) {
        markReplied('port');
        this.onNotice(`已自动应答目标资产端口：${assetPort}`);
        this.write(`${assetPort}\r`);
        return;
      }

      if (/<<\s*USERNAME\s*>>/i.test(promptTail) && canReply('username', 3, 600)) {
        markReplied('username');
        this.onNotice(`已自动填入目标资产账号：${assetUsername}`);
        this.write(`${assetUsername}\r`);
        return;
      }

      if (/<<\s*PASSWORD\s*>>/i.test(promptTail) && canReply('password', 1, 800)) {
        if (assetPassword) {
          markReplied('password');
          this.onNotice(`已自动填入目标资产密码${target.name ? ` (${target.name})` : ''}`);
          this.write(`${assetPassword}\r`);
        } else {
          this.assetPromptCounts.password += 1;
          this.onNotice('目标资产需要输入密码（可在堡垒机编辑页设置“目标资产默认密码”自动填充）');
        }
        return;
      }

      if (/are you sure you want to continue connecting/i.test(promptTail) && canReply('hostKey', 2, 600)) {
        markReplied('hostKey');
        this.write('yes\r');
        return;
      }

      if (
        this.state === 'switching-asset' &&
        /[Pp]assword[^:\r\n]*:\s*$/.test(promptTail) &&
        canReply('password', 1, 800) &&
        assetPassword
      ) {
        markReplied('password');
        this.onNotice(`已自动填入目标资产密码${target.name ? ` (${target.name})` : ''}`);
        this.write(`${assetPassword}\r`);
        return;
      }

      // 一旦看到目标机登录欢迎语，立即取消未发出的 GateShell 搜索定时器
      if (/last login:|welcome to /i.test(clean)) {
        this.clearSearchTimers();
      }

      // 检测已进入目标资产 Shell
      if (this.state === 'switching-asset' || this.state === 'gateshell-menu') {
        const lines = recent.split('\n').map(l => l.trimEnd()).filter(Boolean);
        const lastLine = lines[lines.length - 1] || '';
        if (
          !/\[GateShell\]/i.test(lastLine) &&
          (/\[[^\]\r\n]+@[^\]\r\n]+\][#\$]\s*$/.test(lastLine) ||
            /(?:^|\s)[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+:[^\r\n]*[#\$]\s*$/.test(lastLine))
        ) {
          this.clearSearchTimers();
          this.currentAsset = this.pendingAsset
            ? { ...this.pendingAsset }
            : { name: lastLine.replace(/[#\$]\s*$/, '').trim(), assetName: '', host: '' };
          this.pendingAsset = null;
          this.setState('in-asset', {
            force: true,
            message: `已进入资产：${this.currentAsset.name}${this.currentAsset.host ? ` (${this.currentAsset.host})` : ''}`
          });
        }
      }
    }
  }
}

module.exports = {
  DEFAULT_TOTP_CONFIG,
  parseOtpAuthUri,
  normalizeTotpConfig,
  extractTotpSecretAndConfig,
  decodeTotpSecret,
  generateTotpAt,
  generateVerifiedTotp,
  parseHostsTsv,
  classifyInteractivePrompt,
  GateShellAutomator
};
