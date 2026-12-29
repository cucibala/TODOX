<template>
  <div class="bastion-page" :data-theme="themeMode">
    <!-- 顶部指挥栏：堡垒机选择 + GateShell 激活 + 保活控制 -->
    <header class="bastion-topbar">
      <div class="bastion-topbar-left">
        <div class="bastion-title-block">
          <h1>堡垒机 · GateShell</h1>
          <span class="bastion-subtitle">先激活 GateShell 会话，再从下方资产面板快速过滤与切换机器</span>
        </div>

        <div class="bastion-selector-row">
          <select v-model="selectedBastionId" class="bastion-select bastion-picker">
            <option value="">{{ bastionConnections.length ? '请选择堡垒机入口' : '尚未配置堡垒机' }}</option>
            <option v-for="b in bastionConnections" :key="b.id" :value="b.id">
              {{ b.name }} ({{ formatEndpoint(b) }})
            </option>
          </select>
          <button class="b-btn mini" @click="openBastionEditor(null)">新建堡垒机</button>
          <button
            class="b-btn mini"
            :disabled="!selectedBastion"
            @click="openBastionEditor(selectedBastion)"
          >
            编辑
          </button>
          <button class="b-btn mini" @click="openImportDialog">导入 hosts.tsv</button>
        </div>
      </div>

      <div class="bastion-topbar-right">
        <button class="b-btn mini" @click="loadAllData">刷新</button>
        <button class="b-btn mini" @click="toggleTheme">{{ themeMode === 'dark' ? '浅色' : '深色' }}</button>
      </div>
    </header>

    <!-- GateShell 激活与保活状态条 -->
    <section class="bastion-status-strip" :data-state="activeSessionState">
      <div class="bastion-status-main">
        <span class="bastion-state-dot" :data-state="activeSessionState"></span>
        <div class="bastion-status-info">
          <div class="bastion-status-headline">
            <strong class="bastion-state-title">{{ activeStateTitle }}</strong>
            <span v-if="activeSession && onlineDurationText" class="bastion-uptime-badge">
              在线 {{ onlineDurationText }}
            </span>
            <span v-if="activeSession?.currentAsset" class="bastion-asset-pill">
              当前机器：{{ activeSession.currentAsset.name }} ({{ activeSession.currentAsset.host || activeSession.currentAsset.assetName }})
            </span>
          </div>
          <div class="bastion-status-desc">{{ activeStateDesc }}</div>
        </div>
      </div>

      <div class="bastion-status-actions">
        <template v-if="!activeSession || activeSession.status === 'closed' || activeSession.status === 'error'">
          <button
            class="b-btn primary bastion-activate-btn"
            :disabled="!selectedBastion"
            @click="activateGateShell(false)"
          >
            激活 GateShell
          </button>
          <button
            class="b-btn"
            :disabled="!selectedBastion"
            title="使用系统原生 ssh.exe (ConPTY) 登录"
            @click="activateGateShell(true)"
          >
            原生激活
          </button>
        </template>
        <template v-else>
          <button
            v-if="activeSession.pendingMfa || activeSessionState === 'waiting-sms'"
            class="b-btn primary mini"
            @click="reopenPendingMfaDialog"
          >
            输入短信验证码
          </button>
          <button
            class="b-btn mini"
            :disabled="activeSession.bastionState === 'gateshell-menu'"
            title="从当前机器 exit 返回 GateShell 列表"
            @click="handleReturnToMenu"
          >
            返回菜单
          </button>
          <button
            class="b-btn mini"
            title="手动生成并向终端发送当前 6 位 TOTP"
            @click="handleSendManualTotp"
          >
            发送 TOTP
          </button>
          <button
            class="b-btn mini danger"
            @click="handleDisconnectSession"
          >
            断开会话
          </button>
        </template>

        <div class="bastion-keepalive-controls">
          <label class="bastion-ka-toggle" :title="activeSession ? '开启后在 GateShell 菜单自动刷新、目标资产内发送无感窗口保活' : '激活 GateShell 后自动生效'">
            <input
              v-model="keepaliveEnabled"
              type="checkbox"
              @change="handleKeepaliveConfigChange"
            />
            <span>自动保活</span>
          </label>
          <select
            v-model.number="keepaliveIntervalSec"
            class="bastion-select bastion-ka-interval"
            @change="handleKeepaliveConfigChange"
          >
            <option :value="30">每 30 秒</option>
            <option :value="60">每 1 分钟</option>
            <option :value="120">每 2 分钟</option>
            <option :value="180">每 3 分钟</option>
            <option :value="300">每 5 分钟</option>
          </select>
          <button
            class="b-btn mini"
            :disabled="!isGateShellActivated"
            title="立即执行一次保活并记录到保活日志"
            @click="handleManualKeepalive"
          >
            立即保活
          </button>
          <button
            class="b-btn mini"
            :class="{ active: showKeepalivePanel }"
            @click="toggleKeepalivePanel"
          >
            <span class="ka-btn-dot" :data-status="keepaliveStats.lastStatus || 'idle'"></span>
            <span>保活记录 ({{ keepaliveLogs.length }})</span>
          </button>
        </div>
      </div>
    </section>

    <!-- 主工作区：左资产筛选面板 + 中终端 + 右保活记录面板 -->
    <section
      class="bastion-workspace"
      :class="{ 'with-keepalive-panel': showKeepalivePanel }"
    >
      <!-- 左侧资产 Panel -->
      <aside class="bastion-asset-panel">
        <div class="bastion-panel-head">
          <div class="bastion-panel-title-row">
            <span class="bastion-panel-title">目标机器</span>
            <span class="bastion-panel-counter">{{ filteredAssets.length }} / {{ currentBastionAssets.length }}</span>
          </div>
          <div class="bastion-panel-head-actions">
            <button
              class="b-btn mini"
              :class="{ primary: isGateShellActivated && currentBastionAssets.length === 0 }"
              :disabled="!selectedBastion || syncingAssets || !isGateShellActivated"
              :title="activeSessionState === 'gateshell-menu' ? '从当前 GateShell 自动翻页拉取全部机器（保留已有别名与独立密码）' : '请先激活 GateShell 并停留在菜单页后再拉取'"
              @click="handleSyncBastionAssets"
            >
              {{ syncingAssets ? '拉取中...' : '拉取资产' }}
            </button>
            <button
              class="b-btn mini"
              :disabled="!selectedBastion"
              @click="openAssetEditor(null)"
            >
              + 新建
            </button>
          </div>
        </div>

        <div v-if="!isGateShellActivated && currentBastionAssets.length > 0" class="bastion-step-hint">
          <strong>提示：</strong>请先点击上方「激活 GateShell」完成一次短信认证；直接点下方机器也会先自动激活 GateShell，验证通过后自动进入。
        </div>

        <div class="bastion-search-wrap">
          <input
            v-model="assetSearchQuery"
            class="bastion-search-input"
            type="text"
            placeholder="过滤别名 / IP / asset_name / 备注..."
          />
          <button
            v-if="assetSearchQuery"
            class="bastion-search-clear"
            title="清空搜索"
            @click="assetSearchQuery = ''"
          >
            ×
          </button>
        </div>

        <!-- 快捷环境/角色过滤芯片 -->
        <div v-if="assetFilterChips.length > 1" class="bastion-filter-chips">
          <button
            v-for="chip in assetFilterChips"
            :key="chip.key"
            class="bastion-chip"
            :class="{ active: activeFilterChip === chip.key }"
            @click="activeFilterChip = chip.key"
          >
            <span>{{ chip.label }}</span>
            <span class="bastion-chip-count">{{ chip.count }}</span>
          </button>
        </div>

        <div class="bastion-asset-list">
          <div v-if="!selectedBastion" class="bastion-asset-empty">
            <div class="empty-title">尚未配置堡垒机</div>
            <div class="empty-desc">点击顶部「新建堡垒机」或「导入 hosts.tsv」一键导入 SHCA 全部机器清单。</div>
          </div>

          <div v-else-if="currentBastionAssets.length === 0" class="bastion-asset-empty">
            <div class="empty-title">当前堡垒机暂无机器</div>
            <div class="empty-desc">
              无需手动写 hosts.tsv：直接点击上方「激活 GateShell」，登录后将自动从 GateShell 拉取全部机器（也可随时点「拉取资产」或「导入 hosts.tsv」）。
            </div>
          </div>

          <div v-else-if="filteredAssets.length === 0" class="bastion-asset-empty">
            <div class="empty-title">没有匹配的机器</div>
            <div class="empty-desc">试试清空关键词或切换筛选标签。</div>
          </div>

          <div
            v-for="asset in filteredAssets"
            :key="asset.id"
            class="bastion-asset-card"
            :class="{
              current: isCurrentActiveAsset(asset),
              switching: isPendingSwitchAsset(asset)
            }"
            @dblclick="handleEnterAsset(asset)"
          >
            <div class="asset-card-top">
              <div class="asset-card-identity">
                <span class="asset-alias" :title="asset.name">{{ asset.name }}</span>
                <span class="asset-ip">{{ asset.host }}</span>
                <span v-if="asset.password" class="asset-pwd-badge" title="已单独保存登录密码（优先于堡垒机默认密码）">独立密码</span>
                <span v-if="isCurrentActiveAsset(asset)" class="asset-state-badge current">当前窗口</span>
                <span v-else-if="findOpenTabForAsset(asset)" class="asset-state-badge opened">已打开</span>
                <span v-else-if="isPendingSwitchAsset(asset)" class="asset-state-badge switching">进入中</span>
              </div>
              <div class="asset-card-actions">
                <button
                  class="b-btn mini asset-enter-btn"
                  :class="{ primary: isGateShellActivated && !isCurrentActiveAsset(asset) }"
                  @click.stop="handleEnterAsset(asset)"
                >
                  {{ getAssetActionLabel(asset) }}
                </button>
                <button
                  v-if="activeSessionState === 'in-asset' && !findOpenTabForAsset(asset)"
                  class="b-icon-btn"
                  title="在当前窗口切换（退出当前机器并进入该机器）"
                  @click.stop="handleSwitchInCurrentTab(asset)"
                >
                  ⇄
                </button>
                <button
                  class="b-icon-btn"
                  title="编辑机器 / 提前保存独立密码"
                  @click.stop="openAssetEditor(asset)"
                >
                  ✎
                </button>
                <button
                  class="b-icon-btn danger"
                  title="删除资产"
                  @click.stop="handleDeleteAsset(asset)"
                >
                  ×
                </button>
              </div>
            </div>
            <div class="asset-card-bottom">
              <span class="asset-fullname" :title="asset.assetName">{{ asset.assetName }}</span>
              <span v-if="asset.note" class="asset-note" :title="asset.note">{{ asset.note }}</span>
            </div>
          </div>
        </div>
      </aside>

      <!-- 中间 GateShell 实时交互终端 -->
      <main class="bastion-terminal-panel">
        <div v-if="!activeSession" class="bastion-terminal-empty">
          <div class="terminal-empty-card">
            <div class="terminal-empty-badge">GateShell 会话未激活</div>
            <h2>激活堡垒机后，可随时复用切换所有机器</h2>
            <div class="terminal-flow-steps">
              <div class="flow-step">
                <span class="step-num">1</span>
                <div>
                  <strong>自动认证密码与 TOTP</strong>
                  <p>已加密保存堡垒机密码与 Base32 密钥，自动校验剩余有效期防止边界失效。</p>
                </div>
              </div>
              <div class="flow-step">
                <span class="step-num">2</span>
                <div>
                  <strong>弹窗输入一次短信验证码 (SMS)</strong>
                  <p>认证通过进入 `[GateShell]` 后会话常驻并自动保活，无需重复接收短信。</p>
                </div>
              </div>
              <div class="flow-step">
                <span class="step-num">3</span>
                <div>
                  <strong>左侧筛选并一键进入目标机器</strong>
                  <p>点击任意机器自动在 GateShell 搜索并填充资产账号密码，切换机器自动返回菜单。</p>
                </div>
              </div>
            </div>
            <div class="terminal-empty-actions">
              <button
                class="b-btn primary large"
                :disabled="!selectedBastion"
                @click="activateGateShell(false)"
              >
                {{ selectedBastion ? `立即激活：${selectedBastion.name}` : '请先新建或导入堡垒机' }}
              </button>
              <button
                v-if="!selectedBastion"
                class="b-btn large"
                @click="openImportDialog"
              >
                导入 hosts.tsv 并创建堡垒机
              </button>
            </div>
          </div>
        </div>

        <div v-else class="bastion-terminal-shell">
          <!-- 多窗口标签栏（支持像 SSH 页面一样同时打开多个目标机器窗口） -->
          <div class="bastion-tabs-bar">
            <div class="bastion-tabs-scroll">
              <div
                v-for="(tab, idx) in currentBastionTabs"
                :key="tab.sessionId"
                class="bastion-tab-item"
                :class="{ active: tab.sessionId === activeSession.sessionId }"
                :title="tab.currentAsset ? `${tab.currentAsset.name} (${tab.currentAsset.host})` : tab.target"
                @click="selectBastionTab(tab.sessionId)"
              >
                <span class="bastion-tab-dot" :data-state="getSessionState(tab)"></span>
                <span class="bastion-tab-label">{{ getTabLabel(tab, idx) }}</span>
                <span v-if="tab.isMuxChild" class="bastion-tab-mux" title="已复用主堡垒机认证通道，免二次短信验证">复用</span>
                <button
                  class="bastion-tab-close"
                  title="关闭此窗口"
                  @click.stop="handleCloseTab(tab.sessionId)"
                >
                  ×
                </button>
              </div>
            </div>
            <button
              class="b-btn mini bastion-new-tab-btn"
              :disabled="!selectedBastion"
              title="打开新的堡垒机终端窗口（优先尝试免短信通道复用，不支持时自动新建独立连接）"
              @click="handleOpenNewBlankTab"
            >
              + 新窗口
            </button>
          </div>

          <div class="bastion-terminal-bar">
            <div class="terminal-bar-left">
              <span class="terminal-mode-tag">{{ activeSession.type === 'ssh-native' ? '原生 ConPTY' : 'SSH2 交互' }}</span>
              <span class="terminal-target">{{ activeSession.target }}</span>
              <span v-if="activeSession.currentAsset" class="terminal-arrow">→</span>
              <span v-if="activeSession.currentAsset" class="terminal-current-asset">
                {{ activeSession.currentAsset.name }} ({{ activeSession.currentAsset.host }})
              </span>
            </div>
            <div class="terminal-bar-right">
              <button
                v-if="activeSessionState !== 'in-asset'"
                class="b-btn mini"
                :title="showRawGateShell ? '隐藏原始 GateShell 菜单界面' : '查看底层原始 GateShell 终端输出'"
                @click="toggleRawGateShellView"
              >
                {{ showRawGateShell ? '隐藏原始菜单' : '查看原始终端' }}
              </button>
              <span class="terminal-session-id" :title="`会话 ID（MCP 可直接复用）：${activeSession.sessionId}`">
                {{ activeSession.sessionId }}
              </span>
              <button class="b-btn mini" @click="copySessionId">复制会话 ID</button>
            </div>
          </div>

          <!-- 堡垒机终端通道文件上传栏（仅进入目标机器后展示，保持界面简洁） -->
          <div v-if="activeSessionState === 'in-asset'" class="bastion-upload-bar">
            <div class="upload-bar-left">
              <span class="upload-bar-label">上传目录</span>
              <input
                v-model="uploadTargetDir"
                class="upload-dir-input"
                type="text"
                placeholder="/tmp 或 . 或 /opt/app"
                title="目标机器上的保存目录（支持绝对路径、~/、或 . 当前目录）"
              />
              <button
                class="upload-quick-pill"
                :class="{ active: uploadTargetDir === '/tmp' }"
                title="上传到 /tmp"
                @click="uploadTargetDir = '/tmp'"
              >
                /tmp
              </button>
              <button
                class="upload-quick-pill"
                :class="{ active: uploadTargetDir === '.' }"
                title="上传到终端当前所在目录"
                @click="uploadTargetDir = '.'"
              >
                当前目录 (.)
              </button>
              <label class="upload-backup-check" title="若目标路径已存在同名文件，先复制备份为 .bak-时间戳">
                <input v-model="uploadBackupExisting" type="checkbox" />
                <span>备份旧文件</span>
              </label>
            </div>
            <div class="upload-bar-right">
              <span class="upload-bar-hint">
                {{ activeSessionState === 'in-asset' ? '支持拖拽文件到终端直接上传（SHA-256 校验）' : '进入目标机器后可上传文件' }}
              </span>
              <button
                class="b-btn mini primary"
                :disabled="!canUploadToActiveBastion"
                :title="canUploadToActiveBastion ? '选择本地文件通过终端通道上传到当前目标机器' : '请先进入一台目标机器'"
                @click="handleSelectAndUploadFiles"
              >
                上传文件
              </button>
            </div>
          </div>

          <div
            ref="terminalStageRef"
            class="bastion-terminal-stage"
            @dragenter="handleTerminalDragEnter"
            @dragover="handleTerminalDragOver"
            @dragleave="handleTerminalDragLeave"
            @drop="handleTerminalDrop"
          >
            <div
              v-for="tab in currentBastionTabs"
              :key="tab.sessionId"
              v-show="tab.sessionId === activeSession.sessionId"
              :ref="(el) => setTerminalHostRef(tab.sessionId, el)"
              class="bastion-terminal-host"
            ></div>

            <!-- 默认隐藏杂乱的 GateShell 原始 TUI 菜单，仅在进入目标机器后展示纯净终端（实色面板，无模糊） -->
            <div v-if="showGateShellMask" class="bastion-tui-mask">
              <div v-if="activeSession.authFailedAsset" class="tui-mask-card warning">
                <div class="tui-mask-badge warning">自动登录未通过 · 已停止重试</div>
                <h3>无法自动进入：{{ activeSession.authFailedAsset.name }}</h3>
                <p class="tui-mask-desc">
                  {{ activeSession.message || '该机器的密码与当前配置不匹配，已自动停止尝试并关闭密码弹窗，不会再闪屏循环。' }}
                </p>
                <div class="tui-mask-actions">
                  <button class="b-btn primary" @click="openAuthFailedAssetEditor">
                    编辑并保存该机器密码
                  </button>
                  <button class="b-btn" @click="revealRawGateShell">
                    查看原始终端手动操作
                  </button>
                </div>
              </div>

              <div v-else-if="activeSessionState === 'waiting-sms'" class="tui-mask-card">
                <div class="tui-mask-badge waiting">等待短信认证</div>
                <h3>请输入最新收到的短信验证码 (SMS)</h3>
                <p class="tui-mask-desc">
                  完成本次短信验证后，GateShell 会话将自动保活并常驻后台，后续切换任意机器都无需重复验证。
                </p>
                <div class="tui-mask-actions">
                  <button class="b-btn primary" @click="reopenPendingMfaDialog">
                    打开短信验证码输入框
                  </button>
                  <button class="b-btn" @click="revealRawGateShell">
                    查看原始终端
                  </button>
                </div>
              </div>

              <div v-else-if="activeSessionState === 'authenticating'" class="tui-mask-card">
                <div class="tui-mask-badge">正在连接堡垒机</div>
                <h3>{{ activeSession.title || 'GateShell' }} 认证中...</h3>
                <p class="tui-mask-desc">{{ activeSession.message || '正在自动完成密码与 TOTP 动态码校验...' }}</p>
                <div class="tui-mask-actions">
                  <button class="b-btn" @click="revealRawGateShell">查看原始终端</button>
                </div>
              </div>

              <div v-else-if="activeSessionState === 'switching-asset'" class="tui-mask-card">
                <div class="tui-mask-badge">正在进入目标机器</div>
                <h3>{{ activeSession.pendingAsset?.name || '目标机器' }}</h3>
                <p class="tui-mask-desc">
                  <span v-if="activeSession.pendingAsset?.host" class="mono">{{ activeSession.pendingAsset.host }} · </span>
                  {{ activeSession.message || '正在自动完成登录，进入后将直接打开目标机 Shell...' }}
                </p>
                <div class="tui-mask-actions">
                  <button class="b-btn" @click="handleReturnToMenu">取消进入</button>
                  <button class="b-btn" @click="revealRawGateShell">查看原始终端</button>
                </div>
              </div>

              <div v-else class="tui-mask-card">
                <div class="tui-mask-badge ready">GateShell 已就绪 · 在线保活中</div>
                <h3>请从左侧选择一台目标机器进入</h3>
                <p class="tui-mask-desc">
                  为避免 GateShell 原始菜单界面干扰，已自动隐藏底层列表；点击左侧任意机器后会直接打开目标机 Linux 终端。不同密码的机器可先点左侧 <strong>✎</strong> 提前保存独立密码。
                </p>
                <div class="tui-mask-actions">
                  <button
                    class="b-btn primary"
                    :disabled="syncingAssets"
                    @click="handleSyncBastionAssets"
                  >
                    {{ syncingAssets ? '正在从 GateShell 拉取机器...' : '从 GateShell 自动拉取/刷新全部机器' }}
                  </button>
                  <button class="b-btn" @click="revealRawGateShell">查看原始 GateShell 终端</button>
                </div>
              </div>
            </div>

            <!-- 拖拽上传提示遮罩（纯色面板，无模糊效果） -->
            <div v-if="isTerminalDropActive" class="bastion-drop-overlay">
              <div class="bastion-drop-card">
                <div class="bastion-drop-title">松开鼠标上传文件到目标机器</div>
                <div class="bastion-drop-sub">
                  目标目录：<code>{{ uploadTargetDir.trim() || '/tmp' }}</code>
                  <span v-if="uploadBackupExisting"> · 同名自动备份</span>
                </div>
                <div class="bastion-drop-tip">通过终端通道 gzip + base64 分片传输，完成后自动校验 SHA-256</div>
              </div>
            </div>

            <!-- 悬浮上传进度卡片 -->
            <div v-if="visibleUploadTasks.length > 0" class="bastion-upload-tray">
              <div
                v-for="task in visibleUploadTasks"
                :key="task.uploadId"
                class="bastion-upload-card"
                :data-status="task.status"
              >
                <div class="upload-card-head">
                  <span class="upload-card-name" :title="task.fileName">{{ task.fileName }}</span>
                  <div class="upload-card-meta">
                    <span class="upload-card-status" :data-status="task.status">{{ formatUploadStatus(task.status) }}</span>
                    <button
                      v-if="task.status === 'completed' || task.status === 'error'"
                      class="upload-card-close"
                      title="关闭提示"
                      @click="dismissUploadTask(task.uploadId)"
                    >
                      ×
                    </button>
                  </div>
                </div>
                <div class="upload-card-path" :title="task.remotePath">{{ task.remotePath || uploadTargetDir }}</div>
                <div class="upload-progress-track">
                  <div
                    class="upload-progress-fill"
                    :data-status="task.status"
                    :style="{ width: `${Math.min(100, Math.max(0, Number(task.progress) || 0))}%` }"
                  ></div>
                </div>
                <div class="upload-card-foot">
                  <span>{{ task.message || '' }}</span>
                  <span v-if="task.totalBytes > 0" class="mono">
                    {{ formatBytes(task.transferredBytes || 0) }} / {{ formatBytes(task.totalBytes) }} ({{ Math.round(task.progress || 0) }}%)
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div class="bastion-terminal-footer">
            <span>{{ activeSession.message || activeStateTitle }}</span>
            <span v-if="keepaliveStats.lastAt">
              最近保活：{{ formatClockTime(keepaliveStats.lastAt) }}（累计成功 {{ keepaliveStats.count }} 次）
            </span>
          </div>
        </div>
      </main>

      <!-- 右侧保活记录面板 -->
      <aside v-if="showKeepalivePanel" class="bastion-keepalive-panel">
        <div class="ka-panel-head">
          <div>
            <div class="ka-panel-title">保活记录</div>
            <div class="ka-panel-sub">
              {{ keepaliveEnabled ? `自动保活已开启（每 ${keepaliveIntervalSec} 秒）` : '自动保活已暂停' }}
            </div>
          </div>
          <div class="ka-panel-head-actions">
            <button
              class="b-btn mini"
              :disabled="keepaliveLogs.length === 0"
              @click="handleClearKeepaliveLogs"
            >
              清空
            </button>
            <button class="b-btn mini" @click="toggleKeepalivePanel">收起</button>
          </div>
        </div>

        <div class="ka-summary-grid">
          <div class="ka-summary-card">
            <span class="ka-summary-label">累计成功</span>
            <strong class="ka-summary-val">{{ keepaliveStats.count }}</strong>
          </div>
          <div class="ka-summary-card">
            <span class="ka-summary-label">最近保活</span>
            <strong class="ka-summary-val mono">{{ keepaliveStats.lastAt ? formatClockTime(keepaliveStats.lastAt) : '--:--:--' }}</strong>
          </div>
        </div>

        <div v-if="keepaliveLogs.length === 0" class="ka-empty">
          激活 GateShell 后，每次自动保活与手动保活记录都会实时显示在这里。
        </div>

        <div v-else class="ka-log-list">
          <div
            v-for="item in reversedKeepaliveLogs"
            :key="item.id"
            class="ka-log-item"
            :data-status="item.status"
          >
            <div class="ka-log-top">
              <span class="ka-status-tag" :data-status="item.status">{{ formatKeepaliveStatus(item.status) }}</span>
              <span class="ka-source-tag">{{ formatKeepaliveSource(item.source) }}</span>
              <span class="ka-time">{{ formatClockTime(item.timestamp) }}</span>
            </div>
            <div class="ka-log-method">
              <strong>{{ item.method }}</strong>
              <span class="ka-log-location">{{ item.location }}</span>
            </div>
            <div class="ka-log-detail">{{ item.detail }}</div>
          </div>
        </div>
      </aside>
    </section>

    <!-- MFA / SMS 验证码弹窗 -->
    <div v-if="mfaDialog.visible" class="b-dialog-overlay b-mfa-overlay">
      <div class="b-dialog small">
        <div class="b-dialog-head">
          <div>
            <div class="b-dialog-title">{{ mfaDialogTitle }}</div>
            <div class="b-dialog-sub">{{ mfaDialog.title }}</div>
          </div>
          <button class="b-dialog-close" title="收起弹窗（保持等待，可点顶部按钮重新打开）" @click="closeLocalMfaDialog">×</button>
        </div>

        <div class="b-mfa-box">
          <span class="b-mfa-tag" :data-kind="mfaDialog.kind">{{ mfaDialogKindTag }}</span>
          <div class="b-mfa-prompt">{{ mfaDialog.prompt }}</div>
          <div v-if="mfaDialog.reconnecting" class="b-mfa-status-info">
            正在重新连接堡垒机并自动校验密码与 TOTP（若 TOTP 临近刷新会自动等待新时间窗），请稍候...
          </div>
          <div v-else-if="mfaDialog.errorText" class="b-mfa-error">
            {{ mfaDialog.errorText }}
          </div>
          <div v-else-if="mfaRemainingSeconds > 0" class="b-mfa-countdown">
            请在 {{ mfaRemainingSeconds }} 秒内输入最新收到的验证码；认证通过后弹窗会自动关闭并开启保活，如输错可直接重新输入。
          </div>
        </div>

        <label v-if="!mfaDialog.needsReconnect" class="b-field">
          <span>{{ mfaDialog.kind === 'password' ? '密码' : '验证码' }}</span>
          <input
            ref="mfaInputRef"
            v-model="mfaDialog.code"
            :disabled="mfaDialog.submitting || mfaDialog.reconnecting"
            :type="mfaDialog.kind === 'password' ? 'password' : 'text'"
            autocomplete="one-time-code"
            :placeholder="mfaDialog.kind === 'sms' ? '输入收到的 6 位短信验证码' : '请输入验证码'"
            @keyup.enter="submitMfaDialog"
          />
        </label>

        <div class="b-dialog-actions">
          <button
            v-if="mfaDialog.needsReconnect"
            class="b-btn primary"
            :disabled="mfaDialog.reconnecting"
            @click="retryMfaReconnect"
          >
            {{ mfaDialog.reconnecting ? '正在重新认证...' : '重新发起认证' }}
          </button>
          <button
            v-else
            class="b-btn primary"
            :disabled="mfaDialog.submitting || mfaDialog.reconnecting || !mfaDialog.challengeId"
            @click="submitMfaDialog"
          >
            {{ mfaDialog.submitting ? '验证中...' : '提交验证' }}
          </button>
          <button class="b-btn" @click="closeLocalMfaDialog">先收起</button>
          <button class="b-btn danger" @click="cancelMfaDialog">取消连接</button>
        </div>
      </div>
    </div>

    <!-- 新建/编辑堡垒机弹窗 -->
    <div v-if="showBastionDialog" class="b-dialog-overlay" @click.self="closeBastionEditor">
      <div class="b-dialog">
        <div class="b-dialog-head">
          <div>
            <div class="b-dialog-title">{{ bastionDraft.id ? '编辑堡垒机' : '新建堡垒机 (GateShell)' }}</div>
            <div class="b-dialog-sub">{{ formatEndpoint(bastionDraft) || '填写堡垒机入口与 MFA 凭据' }}</div>
          </div>
          <button class="b-dialog-close" @click="closeBastionEditor">×</button>
        </div>

        <div class="b-form-grid">
          <label class="b-field">
            <span>堡垒机名称</span>
            <input v-model="bastionDraft.name" type="text" placeholder="例如：SHCA 堡垒机" />
          </label>
          <label class="b-field">
            <span>堡垒机主机</span>
            <input v-model="bastionDraft.host" type="text" placeholder="例如：169.98.160.211" />
          </label>
          <label class="b-field">
            <span>端口</span>
            <input v-model.number="bastionDraft.port" type="number" min="1" max="65535" placeholder="60022" />
          </label>
          <label class="b-field">
            <span>登录用户名</span>
            <input v-model="bastionDraft.username" type="text" placeholder="堡垒机账号" />
          </label>
        </div>

        <div class="b-field">
          <span>堡垒机密码</span>
          <div class="b-inline-field">
            <input
              v-model="bastionDraft.password"
              :type="showDraftPwd ? 'text' : 'password'"
              placeholder="加密保存于本地数据库"
            />
            <button type="button" class="b-btn mini" :disabled="!bastionDraft.password" @click="showDraftPwd = !showDraftPwd">
              {{ showDraftPwd ? '隐藏' : '显示' }}
            </button>
          </div>
        </div>

        <div class="b-field">
          <span>TOTP 密钥（Base32 / Base64 / otpauth://）</span>
          <div class="b-inline-field">
            <input
              v-model="bastionDraft.totpSecret"
              :type="showDraftTotp ? 'text' : 'password'"
              placeholder="身份验证器 Base32 密钥或 otpauth:// 链接"
            />
            <button type="button" class="b-btn mini" :disabled="!bastionDraft.totpSecret" @click="showDraftTotp = !showDraftTotp">
              {{ showDraftTotp ? '隐藏' : '显示' }}
            </button>
          </div>
        </div>

        <div v-if="totpPreview.code || totpPreview.error" class="b-totp-preview">
          <template v-if="totpPreview.code">
            <span class="b-totp-label">实时动态码核对：</span>
            <strong class="b-totp-code">{{ totpPreview.code }}</strong>
            <span class="b-totp-ttl">剩余 {{ totpPreview.remainingSeconds }}s</span>
          </template>
          <span v-else class="b-totp-err">{{ totpPreview.error }}</span>
        </div>

        <div class="b-form-grid three">
          <label class="b-field">
            <span>TOTP 编码</span>
            <select v-model="bastionDraft.totpConfig.encoding" class="bastion-select">
              <option value="base32">Base32</option>
              <option value="base64">Base64</option>
              <option value="raw">Raw</option>
              <option value="auto">自动</option>
            </select>
          </label>
          <label class="b-field">
            <span>TOTP 算法</span>
            <select v-model="bastionDraft.totpConfig.algorithm" class="bastion-select">
              <option value="sha1">SHA1</option>
              <option value="sha256">SHA256</option>
              <option value="sha512">SHA512</option>
            </select>
          </label>
          <label class="b-field">
            <span>最小剩余有效期(秒)</span>
            <input v-model.number="bastionDraft.totpConfig.minValidity" type="number" min="0" max="25" />
          </label>
        </div>

        <div class="b-default-asset-box">
          <div class="b-default-asset-title">目标服务器默认登录凭据（所有机器统一账号密码填这里）</div>
          <div class="b-form-grid">
            <label class="b-field">
              <span>默认登录账号</span>
              <input
                v-model="bastionDraft.assetUsername"
                type="text"
                placeholder="例如：root（所有机器未单独指定时统一填入）"
              />
            </label>
            <div class="b-field">
              <span>默认登录密码</span>
              <div class="b-inline-field">
                <input
                  v-model="bastionDraft.assetPassword"
                  :type="showDraftAssetPwd ? 'text' : 'password'"
                  placeholder="所有机器未单独设密码时自动填入"
                />
                <button type="button" class="b-btn mini" :disabled="!bastionDraft.assetPassword" @click="showDraftAssetPwd = !showDraftAssetPwd">
                  {{ showDraftAssetPwd ? '隐藏' : '显示' }}
                </button>
              </div>
            </div>
          </div>
        </div>

        <label class="b-field">
          <span>备注</span>
          <textarea v-model="bastionDraft.note" rows="2" placeholder="可选备注"></textarea>
        </label>

        <div class="b-dialog-actions">
          <button class="b-btn primary" @click="saveBastion">保存</button>
          <button v-if="bastionDraft.id" class="b-btn danger" @click="deleteCurrentBastion">删除堡垒机</button>
          <button class="b-btn" @click="closeBastionEditor">取消</button>
        </div>
      </div>
    </div>

    <!-- 新建/编辑单个资产弹窗 -->
    <div v-if="showAssetDialog" class="b-dialog-overlay" @click.self="closeAssetEditor">
      <div class="b-dialog small">
        <div class="b-dialog-head">
          <div>
            <div class="b-dialog-title">{{ assetDraft.id ? '编辑堡垒机机器' : '新建堡垒机机器' }}</div>
            <div class="b-dialog-sub">所属堡垒机：{{ selectedBastion?.name || '-' }}</div>
          </div>
          <button class="b-dialog-close" @click="closeAssetEditor">×</button>
        </div>

        <div class="b-form-grid">
          <label class="b-field">
            <span>机器别名</span>
            <input v-model="assetDraft.name" type="text" placeholder="例如：i-zeta-1" />
          </label>
          <label class="b-field">
            <span>资产 IP / 标识</span>
            <input v-model="assetDraft.host" type="text" placeholder="例如：192.198.231.68" />
          </label>
        </div>

        <label class="b-field">
          <span>GateShell 完整资产名 (asset_name)</span>
          <input v-model="assetDraft.assetName" type="text" placeholder="例如：V_CU_JF_SQZC_CA_I_ZETA_OTH_1" />
        </label>

        <div class="b-form-grid">
          <label class="b-field">
            <span>登录用户名</span>
            <input v-model="assetDraft.username" type="text" placeholder="root" />
          </label>
          <label class="b-field">
            <span>端口</span>
            <input v-model.number="assetDraft.port" type="number" min="1" max="65535" placeholder="22" />
          </label>
        </div>

        <div class="b-field">
          <span>独立登录密码（提前保存，留空则继承堡垒机默认密码）</span>
          <div class="b-inline-field">
            <input
              v-model="assetDraft.password"
              :type="showAssetDraftPwd ? 'text' : 'password'"
              placeholder="该机器密码与默认密码不同时填这里"
            />
            <button
              type="button"
              class="b-btn mini"
              :disabled="!assetDraft.password"
              @click="showAssetDraftPwd = !showAssetDraftPwd"
            >
              {{ showAssetDraftPwd ? '隐藏' : '显示' }}
            </button>
          </div>
        </div>

        <label class="b-field">
          <span>备注</span>
          <input v-model="assetDraft.note" type="text" placeholder="例如：CA 环境 1 业务服务" />
        </label>

        <div class="b-dialog-actions">
          <button
            v-if="isGateShellActivated"
            class="b-btn primary"
            @click="saveAsset(true)"
          >
            保存并立即进入
          </button>
          <button class="b-btn" :class="{ primary: !isGateShellActivated }" @click="saveAsset(false)">
            仅保存
          </button>
          <button class="b-btn" @click="closeAssetEditor">取消</button>
        </div>
      </div>
    </div>

    <!-- 导入 hosts.tsv 弹窗 -->
    <div v-if="showImportDialog" class="b-dialog-overlay" @click.self="closeImportDialog">
      <div class="b-dialog import-dialog">
        <div class="b-dialog-head">
          <div>
            <div class="b-dialog-title">导入堡垒机资产清单 (hosts.tsv)</div>
            <div class="b-dialog-sub">直接选择本机 SHCA config/hosts.tsv，无需先连接堡垒机</div>
          </div>
          <button class="b-dialog-close" @click="closeImportDialog">×</button>
        </div>

        <div class="b-import-file-bar">
          <button class="b-btn primary" @click="handlePickHostsTsvFile">选择 hosts.tsv 文件</button>
          <span class="b-import-file-meta">
            {{ importDraft.fileName ? `${importDraft.fileName}（已解析 ${importDraft.assets.length} 台机器）` : '请先选择本地 hosts.tsv 文件' }}
          </span>
        </div>

        <div class="b-import-mode-row">
          <label class="b-radio">
            <input v-model="importDraft.createBastion" type="radio" :value="false" />
            <span>关联已有堡垒机</span>
          </label>
          <label class="b-radio">
            <input v-model="importDraft.createBastion" type="radio" :value="true" />
            <span>同时新建堡垒机</span>
          </label>
        </div>

        <div v-if="!importDraft.createBastion" class="b-form-grid">
          <label class="b-field">
            <span>选择堡垒机</span>
            <select v-model="importDraft.bastionId" class="bastion-select">
              <option value="">请选择堡垒机</option>
              <option v-for="b in bastionConnections" :key="b.id" :value="b.id">
                {{ b.name }} ({{ formatEndpoint(b) }})
              </option>
            </select>
          </label>
          <label class="b-field">
            <span>分组名称</span>
            <input v-model="importDraft.groupName" type="text" placeholder="SHCA" />
          </label>
        </div>

        <div v-else class="b-import-bastion-box">
          <div class="b-form-grid">
            <label class="b-field">
              <span>堡垒机名称</span>
              <input v-model="importDraft.newBastion.name" type="text" placeholder="SHCA 堡垒机" />
            </label>
            <label class="b-field">
              <span>堡垒机主机</span>
              <input v-model="importDraft.newBastion.host" type="text" placeholder="169.98.160.211" />
            </label>
            <label class="b-field">
              <span>端口</span>
              <input v-model.number="importDraft.newBastion.port" type="number" min="1" max="65535" placeholder="60022" />
            </label>
            <label class="b-field">
              <span>用户名</span>
              <input v-model="importDraft.newBastion.username" type="text" placeholder="堡垒机账号" />
            </label>
            <label class="b-field">
              <span>堡垒机密码</span>
              <input v-model="importDraft.newBastion.password" type="password" placeholder="堡垒机密码" />
            </label>
            <label class="b-field">
              <span>TOTP 密钥 (Base32)</span>
              <input v-model="importDraft.newBastion.totpSecret" type="password" placeholder="Base32 密钥或 otpauth://" />
            </label>
          </div>
          <div class="b-form-grid">
            <label class="b-field">
              <span>目标服务器默认账号（可选）</span>
              <input v-model="importDraft.newBastion.assetUsername" type="text" placeholder="例如：root（所有机器统一使用）" />
            </label>
            <label class="b-field">
              <span>目标服务器默认密码（可选）</span>
              <input v-model="importDraft.newBastion.assetPassword" type="password" placeholder="所有机器统一使用的密码" />
            </label>
          </div>
        </div>

        <div v-if="importDraft.assets.length > 0" class="b-import-preview">
          <div class="b-import-preview-head">
            <span>别名</span>
            <span>完整资产名</span>
            <span>IP</span>
            <span>备注</span>
          </div>
          <div class="b-import-preview-body">
            <div v-for="(item, idx) in importDraft.assets" :key="`${item.assetName}-${idx}`" class="b-import-row">
              <span class="cell strong">{{ item.alias }}</span>
              <span class="cell mono" :title="item.assetName">{{ item.assetName }}</span>
              <span class="cell mono">{{ item.host }}</span>
              <span class="cell muted" :title="item.note">{{ item.note || '-' }}</span>
            </div>
          </div>
        </div>

        <div class="b-dialog-actions">
          <button
            class="b-btn primary"
            :disabled="importDraft.importing || importDraft.assets.length === 0"
            @click="handleConfirmImport"
          >
            {{ importDraft.importing ? '正在导入...' : `导入 ${importDraft.assets.length} 台机器` }}
          </button>
          <button class="b-btn" @click="closeImportDialog">取消</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import '@xterm/xterm/css/xterm.css'

import { computed, nextTick, onActivated, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { useAppStore } from '../stores/app'
import { generateId } from '../utils/tools'

const appStore = useAppStore()
const electronAPI = window.electronAPI

const themeMode = ref(localStorage.getItem('ssh-theme-mode') || 'dark')
const allConnections = ref([])
const selectedBastionId = ref(localStorage.getItem('bastion-selected-id') || '')
const assetSearchQuery = ref('')
const activeFilterChip = ref('all')

const openSessions = ref([]) // 支持多标签页并发窗口
const activeSessionId = ref('')
const showKeepalivePanel = ref(true)
const keepaliveEnabled = ref(true)
const keepaliveIntervalSec = ref(60)
const nowTickMs = ref(Date.now())
let clockTimer = null

const terminalStageRef = ref(null)
const terminalHostRefs = new Map() // sessionId -> HTMLElement
const terminalControllers = new Map() // sessionId -> { terminal, fitAddon, ... }
let resizeObserver = null
let eventBound = false
const sessionOutputBuffers = new Map()

// 终端通道文件上传状态
const uploadTargetDir = ref(localStorage.getItem('bastion-upload-dir') || '/tmp')
const uploadBackupExisting = ref(localStorage.getItem('bastion-upload-backup') !== 'false')
const isTerminalDropActive = ref(false)
const terminalDragDepth = ref(0)
const uploadTasks = ref([])
const uploadDismissTimers = new Map()
// 默认隐藏底层杂乱的 GateShell TUI 菜单界面，仅进入目标机器时展示终端（可随时手动切换查看）
const showRawGateShell = ref(false)
const syncingAssets = ref(false)

// MFA 弹窗
const mfaInputRef = ref(null)
const mfaDialog = ref({
  visible: false,
  challengeId: '',
  sessionId: '',
  kind: 'sms',
  prompt: '',
  title: '',
  code: '',
  expiresAt: 0,
  submitting: false,
  errorText: '',
  needsReconnect: false,
  reconnecting: false
})

// 堡垒机编辑弹窗
const showBastionDialog = ref(false)
const showDraftPwd = ref(false)
const showDraftTotp = ref(false)
const showDraftAssetPwd = ref(false)
const bastionDraft = ref(createBastionDraft())
const totpPreview = ref({ code: '', remainingSeconds: 0, error: '' })
let totpPreviewTimer = null

// 资产编辑弹窗
const showAssetDialog = ref(false)
const showAssetDraftPwd = ref(false)
const assetDraft = ref(createAssetDraft())

// 导入弹窗
const showImportDialog = ref(false)
const importDraft = ref(createImportDraft())

function toPlain(data) {
  return JSON.parse(JSON.stringify(data))
}

function createDefaultTotpConfig(source = null) {
  let parsed = source
  if (typeof parsed === 'string') {
    try { parsed = parsed.trim() ? JSON.parse(parsed) : {} } catch (e) { parsed = {} }
  }
  const cfg = parsed && typeof parsed === 'object' ? parsed : {}
  return {
    digits: Number.parseInt(cfg.digits, 10) || 6,
    period: Number.parseInt(cfg.period, 10) || 30,
    algorithm: String(cfg.algorithm || 'sha1').trim().toLowerCase() || 'sha1',
    encoding: String(cfg.encoding || 'base32').trim().toLowerCase() || 'base32',
    minValidity: Number.isFinite(Number(cfg.minValidity)) ? Number(cfg.minValidity) : 10
  }
}

function createBastionDraft(conn = null) {
  return {
    id: conn?.id || '',
    name: conn?.name || '',
    host: conn?.host || '',
    port: conn?.port ?? 60022,
    username: conn?.username || '',
    password: conn?.password || '',
    totpSecret: conn?.totpSecret || '',
    totpConfig: createDefaultTotpConfig(conn?.totpConfig),
    assetUsername: conn?.assetUsername || '',
    assetPassword: conn?.assetPassword || '',
    note: conn?.note || '',
    connectionType: 'bastion',
    bastionType: 'gateshell'
  }
}

function createAssetDraft(conn = null) {
  return {
    id: conn?.id || '',
    name: conn?.name || '',
    host: conn?.host || '',
    assetName: conn?.assetName || '',
    port: conn?.port ?? 22,
    username: conn?.username || 'root',
    password: conn?.password || '',
    note: conn?.note || '',
    connectionType: 'bastion-asset',
    bastionType: 'gateshell',
    bastionId: conn?.bastionId || selectedBastionId.value || ''
  }
}

function createImportDraft() {
  return {
    filePath: '',
    fileName: '',
    assets: [],
    createBastion: false,
    bastionId: '',
    groupName: 'SHCA',
    importing: false,
    newBastion: {
      name: 'SHCA 堡垒机',
      host: '169.98.160.211',
      port: 60022,
      username: '',
      password: '',
      totpSecret: '',
      assetUsername: '',
      assetPassword: ''
    }
  }
}

const bastionConnections = computed(() => {
  return allConnections.value.filter(item => item.connectionType === 'bastion')
})

const selectedBastion = computed(() => {
  return bastionConnections.value.find(item => item.id === selectedBastionId.value) || null
})

const currentBastionAssets = computed(() => {
  if (!selectedBastionId.value) return []
  return allConnections.value
    .filter(item => item.connectionType === 'bastion-asset' && item.bastionId === selectedBastionId.value)
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN', { numeric: true }))
})

function classifyAssetTags(asset) {
  const alias = String(asset?.name || '').toLowerCase()
  const note = String(asset?.note || '').toLowerCase()
  const tags = []
  if (alias.startsWith('i-') && !alias.startsWith('ii-')) tags.push('env1')
  if (alias.startsWith('ii-')) tags.push('env2')
  if (alias.includes('zeta') || note.includes('业务')) tags.push('zeta')
  if (alias.includes('apes') || note.includes('授权')) tags.push('apes')
  if (alias.includes('zalgo') || note.includes('算法')) tags.push('zalgo')
  if (alias.includes('mysql') || note.includes('数据库')) tags.push('mysql')
  if (alias.startsWith('app-') || note.includes('应用')) tags.push('app')
  if (alias.startsWith('oth-') || note.includes('通用')) tags.push('oth')
  if (alias.startsWith('srrz') || alias.startsWith('test')) tags.push('other')
  if (tags.length === 0) tags.push('other')
  return tags
}

const assetFilterChips = computed(() => {
  const list = currentBastionAssets.value
  const defs = [
    { key: 'all', label: '全部', count: list.length },
    { key: 'env1', label: '环境 I', count: 0 },
    { key: 'env2', label: '环境 II', count: 0 },
    { key: 'zeta', label: '业务 (zeta)', count: 0 },
    { key: 'apes', label: '授权 (apes)', count: 0 },
    { key: 'zalgo', label: '算法 (zalgo)', count: 0 },
    { key: 'mysql', label: '数据库', count: 0 },
    { key: 'app', label: '应用 (app)', count: 0 },
    { key: 'oth', label: '通用 (oth)', count: 0 },
    { key: 'other', label: '其他', count: 0 }
  ]
  const byKey = new Map(defs.map(d => [d.key, d]))
  list.forEach((asset) => {
    classifyAssetTags(asset).forEach((tag) => {
      if (byKey.has(tag)) byKey.get(tag).count += 1
    })
  })
  return defs.filter(d => d.key === 'all' || d.count > 0)
})

const filteredAssets = computed(() => {
  const q = String(assetSearchQuery.value || '').trim().toLowerCase()
  const chip = activeFilterChip.value
  return currentBastionAssets.value.filter((asset) => {
    if (chip !== 'all') {
      const tags = classifyAssetTags(asset)
      if (!tags.includes(chip)) return false
    }
    if (!q) return true
    return [asset.name, asset.assetName, asset.host, asset.username, asset.note]
      .filter(Boolean)
      .some(v => String(v).toLowerCase().includes(q))
  })
})

const currentBastionTabs = computed(() => {
  if (!selectedBastionId.value) return []
  return openSessions.value.filter(s => s && s.bastionConnectionId === selectedBastionId.value)
})

const activeSession = computed(() => {
  const list = currentBastionTabs.value
  if (list.length === 0) return null
  return list.find(s => s.sessionId === activeSessionId.value) || list[0]
})

const activeSessionState = computed(() => {
  const s = activeSession.value
  if (!s || s.status === 'closed') return 'inactive'
  if (s.status === 'error' || s.bastionState === 'error') return 'error'
  return s.bastionState || 'authenticating'
})

const isGateShellActivated = computed(() => {
  return ['gateshell-menu', 'switching-asset', 'in-asset'].includes(activeSessionState.value)
})

const canUploadToActiveBastion = computed(() => {
  const s = activeSession.value
  if (!s || s.status === 'closed' || s.status === 'error') return false
  return activeSessionState.value === 'in-asset'
})

const showGateShellMask = computed(() => {
  const s = activeSession.value
  if (!s || s.status === 'closed') return false
  if (activeSessionState.value === 'in-asset') return false
  return !showRawGateShell.value
})

const visibleUploadTasks = computed(() => {
  const sid = activeSession.value?.sessionId
  if (!sid) return []
  return uploadTasks.value.filter(t => t.sessionId === sid)
})

const activeStateTitle = computed(() => {
  const st = activeSessionState.value
  if (st === 'inactive') return 'GateShell 未激活'
  if (st === 'waiting-sms') return '等待输入短信验证码 (SMS)'
  if (st === 'gateshell-menu') return 'GateShell 已激活 · 菜单待命'
  if (st === 'switching-asset') return '正在切换目标机器...'
  if (st === 'in-asset') return 'GateShell 已激活 · 已进入目标机器'
  if (st === 'error') return '堡垒机认证异常'
  return '正在连接并认证堡垒机...'
})

const activeStateDesc = computed(() => {
  const s = activeSession.value
  if (!selectedBastion.value) return '请先点击上方「新建堡垒机」或「导入 hosts.tsv」配置堡垒机入口'
  if (!s || s.status === 'closed') {
    return `入口：${formatEndpoint(selectedBastion.value)} · 点击右侧「激活 GateShell」完成一次短信认证即可复用切换全部机器`
  }
  return s.message || formatEndpoint(selectedBastion.value)
})

const onlineDurationText = computed(() => {
  const started = activeSession.value?.bastionConnectedAt
  if (!started || !isGateShellActivated.value) return ''
  const secs = Math.max(0, Math.floor((nowTickMs.value - started) / 1000))
  const h = String(Math.floor(secs / 3600)).padStart(2, '0')
  const m = String(Math.floor((secs % 3600) / 60)).padStart(2, '0')
  const s = String(secs % 60).padStart(2, '0')
  return `${h}:${m}:${s}`
})

const keepaliveStats = computed(() => {
  const ka = activeSession.value?.keepalive
  return {
    enabled: ka ? Boolean(ka.enabled) : keepaliveEnabled.value,
    intervalSec: ka ? Number(ka.intervalSec) || 180 : keepaliveIntervalSec.value,
    count: ka ? Number(ka.count) || 0 : 0,
    lastAt: ka?.lastAt || '',
    lastStatus: ka?.lastStatus || ''
  }
})

const keepaliveLogs = computed(() => {
  return Array.isArray(activeSession.value?.keepalive?.logs) ? activeSession.value.keepalive.logs : []
})

const reversedKeepaliveLogs = computed(() => {
  return [...keepaliveLogs.value].reverse()
})

const mfaDialogTitle = computed(() => {
  if (mfaDialog.value.kind === 'sms') return '堡垒机短信验证码 (SMS)'
  if (mfaDialog.value.kind === 'totp') return '堡垒机动态验证码 (TOTP)'
  if (mfaDialog.value.kind === 'password') return '输入堡垒机密码'
  return '堡垒机交互认证'
})

const mfaDialogKindTag = computed(() => {
  if (mfaDialog.value.kind === 'sms') return 'SMS 短信验证码'
  if (mfaDialog.value.kind === 'totp') return 'TOTP 动态码'
  if (mfaDialog.value.kind === 'password') return '密码认证'
  return '交互验证'
})

const mfaRemainingSeconds = computed(() => {
  if (!mfaDialog.value.visible || !mfaDialog.value.expiresAt) return 0
  return Math.max(0, Math.ceil((mfaDialog.value.expiresAt - nowTickMs.value) / 1000))
})

function formatEndpoint(conn) {
  if (!conn || !conn.host) return ''
  const auth = conn.username ? `${conn.username}@` : ''
  const port = conn.port && Number(conn.port) !== 22 ? `:${conn.port}` : ''
  return `${auth}${conn.host}${port}`
}

function formatClockTime(iso) {
  if (!iso) return '--:--:--'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '--:--:--'
  const pad = n => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function formatKeepaliveStatus(status) {
  if (status === 'ok') return '保活成功'
  if (status === 'skipped') return '已跳过'
  if (status === 'info') return '配置变更'
  if (status === 'error') return '保活异常'
  return status || '记录'
}

function formatKeepaliveSource(source) {
  if (source === 'manual') return '手动触发'
  if (source === 'config') return '系统'
  return '定时自动'
}

function formatUploadStatus(status) {
  if (status === 'queued') return '排队中'
  if (status === 'uploading') return '上传中'
  if (status === 'completed') return '已完成'
  if (status === 'error') return '失败'
  return status || ''
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(2)} MB`
}

function dismissUploadTask(uploadId) {
  if (!uploadId) return
  const t = uploadDismissTimers.get(uploadId)
  if (t) {
    clearTimeout(t)
    uploadDismissTimers.delete(uploadId)
  }
  uploadTasks.value = uploadTasks.value.filter(item => item.uploadId !== uploadId)
}

function upsertUploadTask(payload) {
  if (!payload?.uploadId || !payload?.sessionId) return
  const nextItem = {
    uploadId: payload.uploadId,
    sessionId: payload.sessionId,
    fileName: payload.fileName || 'file',
    remotePath: payload.remotePath || '',
    backupPath: payload.backupPath || '',
    status: payload.status || 'uploading',
    progress: Number(payload.progress) || 0,
    totalBytes: Number(payload.totalBytes) || 0,
    transferredBytes: Number(payload.transferredBytes) || 0,
    message: payload.message || ''
  }
  const idx = uploadTasks.value.findIndex(item => item.uploadId === payload.uploadId)
  if (idx >= 0) {
    const copy = [...uploadTasks.value]
    copy[idx] = { ...copy[idx], ...nextItem }
    uploadTasks.value = copy
  } else {
    uploadTasks.value = [...uploadTasks.value.slice(-7), nextItem]
  }

  if (nextItem.status === 'completed' || nextItem.status === 'error') {
    const prevTimer = uploadDismissTimers.get(nextItem.uploadId)
    if (prevTimer) clearTimeout(prevTimer)
    const delayMs = nextItem.status === 'completed' ? 8000 : 12000
    uploadDismissTimers.set(nextItem.uploadId, setTimeout(() => {
      dismissUploadTask(nextItem.uploadId)
    }, delayMs))
  }
}

async function handleSelectAndUploadFiles() {
  const session = activeSession.value
  if (!session) return
  if (!canUploadToActiveBastion.value) {
    appStore.toast('请先进入一台目标机器后再上传文件', 'warning')
    return
  }
  const res = await electronAPI?.selectAndUploadBastionFiles?.(session.sessionId, {
    targetDirectory: String(uploadTargetDir.value || '/tmp').trim() || '/tmp',
    backupExisting: Boolean(uploadBackupExisting.value),
    overwrite: true
  })
  if (res?.canceled) return
  if (!res?.success) {
    appStore.toast(res?.error || '发起上传失败', 'error')
    return
  }
  appStore.toast(`已开始通过终端通道上传 ${res.acceptedCount} 个文件`, 'info')
}

function hasDraggedFiles(event) {
  const types = Array.from(event?.dataTransfer?.types || [])
  return types.includes('Files')
}

function resetTerminalDragState() {
  terminalDragDepth.value = 0
  isTerminalDropActive.value = false
}

function handleTerminalDragEnter(event) {
  if (!hasDraggedFiles(event)) return
  event.preventDefault()
  terminalDragDepth.value += 1
  isTerminalDropActive.value = true
}

function handleTerminalDragOver(event) {
  if (!hasDraggedFiles(event)) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  isTerminalDropActive.value = true
}

function handleTerminalDragLeave(event) {
  if (!isTerminalDropActive.value) return
  terminalDragDepth.value = Math.max(0, terminalDragDepth.value - 1)
  if (terminalDragDepth.value === 0) {
    isTerminalDropActive.value = false
  }
}

async function handleTerminalDrop(event) {
  if (!hasDraggedFiles(event)) return
  event.preventDefault()
  event.stopPropagation()
  resetTerminalDragState()

  const session = activeSession.value
  if (!session || !canUploadToActiveBastion.value) {
    appStore.toast('请先在左侧进入一台目标机器，再拖拽上传文件', 'warning')
    return
  }

  const localPaths = Array.from(event.dataTransfer?.files || [])
    .map(file => String(file?.path || '').trim())
    .filter(Boolean)

  if (!localPaths.length) {
    appStore.toast('未识别到可上传的本地文件路径', 'warning')
    return
  }

  const res = await electronAPI?.uploadBastionSessionFiles?.(session.sessionId, localPaths, {
    targetDirectory: String(uploadTargetDir.value || '/tmp').trim() || '/tmp',
    backupExisting: Boolean(uploadBackupExisting.value),
    overwrite: true
  })
  if (!res?.success) {
    appStore.toast(res?.error || '拖拽上传失败', 'error')
    return
  }
  appStore.toast(`已开始上传 ${res.acceptedCount} 个文件到 ${uploadTargetDir.value.trim() || '/tmp'}`, 'info')
}

function getSessionState(s) {
  if (!s || s.status === 'closed') return 'inactive'
  if (s.status === 'error' || s.bastionState === 'error') return 'error'
  return s.bastionState || 'authenticating'
}

function getTabLabel(tab, idx) {
  if (tab?.currentAsset?.name) return tab.currentAsset.name
  if (tab?.pendingAsset?.name && tab.bastionState === 'switching-asset') return `${tab.pendingAsset.name} (进入中)`
  return `GateShell #${idx + 1}`
}

function findOpenTabForAsset(asset) {
  if (!asset) return null
  return currentBastionTabs.value.find((tab) => {
    if (!tab || tab.status === 'closed' || tab.status === 'error') return false
    const cur = tab.currentAsset
    if (!cur) return false
    return (cur.id && cur.id === asset.id) || (cur.assetName && cur.assetName === asset.assetName)
  }) || null
}

function isCurrentActiveAsset(asset) {
  const cur = activeSession.value?.currentAsset
  if (!cur || !asset) return false
  return (cur.id && cur.id === asset.id) || (cur.assetName && cur.assetName === asset.assetName)
}

function isPendingSwitchAsset(asset) {
  const pending = activeSession.value?.pendingAsset
  if (!pending || !asset || activeSessionState.value !== 'switching-asset') return false
  return (pending.id && pending.id === asset.id) || (pending.assetName && pending.assetName === asset.assetName)
}

function getAssetActionLabel(asset) {
  if (isCurrentActiveAsset(asset)) return '查看终端'
  if (findOpenTabForAsset(asset)) return '切到窗口'
  if (isPendingSwitchAsset(asset)) return '进入中...'
  if (!isGateShellActivated.value) return '激活并进入'
  if (activeSession.value?.currentAsset) return '新窗口'
  return '进入'
}

function toggleTheme() {
  themeMode.value = themeMode.value === 'dark' ? 'light' : 'dark'
  localStorage.setItem('ssh-theme-mode', themeMode.value)
}

function toggleKeepalivePanel() {
  showKeepalivePanel.value = !showKeepalivePanel.value
  nextTick(() => fitTerminal())
}

function toggleRawGateShellView() {
  showRawGateShell.value = !showRawGateShell.value
  if (showRawGateShell.value) {
    nextTick(() => {
      void fitTerminal()
      focusTerminal()
    })
  }
}

function revealRawGateShell() {
  showRawGateShell.value = true
  nextTick(() => {
    void fitTerminal()
    focusTerminal()
  })
}

function openAuthFailedAssetEditor() {
  const failed = activeSession.value?.authFailedAsset
  if (!failed) return
  const matched = currentBastionAssets.value.find(
    a => (failed.id && a.id === failed.id) || (failed.assetName && a.assetName === failed.assetName)
  )
  if (matched) {
    openAssetEditor(matched)
  } else {
    openAssetEditor({
      name: failed.name,
      assetName: failed.assetName,
      host: failed.host,
      bastionId: selectedBastionId.value
    })
  }
}

function getTerminalTheme() {
  if (themeMode.value === 'light') {
    return {
      background: '#ffffff',
      foreground: '#1f2937',
      cursor: '#2563eb',
      selectionBackground: 'rgba(37, 99, 235, 0.18)',
      black: '#1f2937',
      red: '#dc2626',
      green: '#16a34a',
      yellow: '#ca8a04',
      blue: '#2563eb',
      magenta: '#c026d3',
      cyan: '#0891b2',
      white: '#f8fafc',
      brightBlack: '#64748b',
      brightRed: '#ef4444',
      brightGreen: '#22c55e',
      brightYellow: '#eab308',
      brightBlue: '#3b82f6',
      brightMagenta: '#d946ef',
      brightCyan: '#06b6d4',
      brightWhite: '#0f172a'
    }
  }
  return {
    background: '#090d16',
    foreground: '#e8f1ff',
    cursor: '#60a5fa',
    selectionBackground: 'rgba(96, 165, 250, 0.28)',
    black: '#090d16',
    red: '#f87171',
    green: '#4ade80',
    yellow: '#facc15',
    blue: '#60a5fa',
    magenta: '#e879f9',
    cyan: '#22d3ee',
    white: '#e8f1ff',
    brightBlack: '#64748b',
    brightRed: '#fca5a5',
    brightGreen: '#86efac',
    brightYellow: '#fde047',
    brightBlue: '#93c5fd',
    brightMagenta: '#f0abfc',
    brightCyan: '#67e8f9',
    brightWhite: '#ffffff'
  }
}

function setTerminalHostRef(sessionId, el) {
  if (!sessionId) return
  if (el) {
    terminalHostRefs.set(sessionId, el)
  } else {
    terminalHostRefs.delete(sessionId)
  }
}

function disposeTerminal(sessionId = '') {
  if (sessionId) {
    const ctrl = terminalControllers.get(sessionId)
    if (!ctrl) return
    try { ctrl.dataDisposable?.dispose?.() } catch (e) {}
    try { ctrl.resizeDisposable?.dispose?.() } catch (e) {}
    try { ctrl.detachListeners?.() } catch (e) {}
    try { ctrl.terminal?.dispose?.() } catch (e) {}
    terminalControllers.delete(sessionId)
    return
  }
  for (const sid of Array.from(terminalControllers.keys())) {
    disposeTerminal(sid)
  }
}

async function fitTerminal(sessionId = '') {
  const targetId = sessionId || activeSession.value?.sessionId
  if (!targetId) return
  const ctrl = terminalControllers.get(targetId)
  if (!ctrl) return
  try {
    ctrl.fitAddon.fit()
    await electronAPI?.resizeSshSession?.(
      targetId,
      ctrl.terminal.cols,
      ctrl.terminal.rows
    )
  } catch (e) {}
}

function focusTerminal(sessionId = '') {
  const targetId = sessionId || activeSession.value?.sessionId
  if (!targetId) return
  terminalControllers.get(targetId)?.terminal?.focus?.()
}

let ctrlCConfirmPending = false
async function confirmSendCtrlCToGateShell(targetSessionId) {
  if (ctrlCConfirmPending) return
  ctrlCConfirmPending = true
  try {
    const ok = await appStore.confirm(
      '当前位于 GateShell 界面（尚未进入目标机 Shell），发送 Ctrl+C 可能会直接断开整个堡垒机会话并需要重新短信认证。\n\n仅在确认屏幕正停留在「<< PASSWORD >>」输入框时才需要发送。确定发送 Ctrl+C 吗？'
    )
    if (ok) {
      await electronAPI?.writeSshSession?.(targetSessionId, '\x03')
    }
  } finally {
    ctrlCConfirmPending = false
    focusTerminal()
  }
}

async function readClipboard() {
  if (typeof electronAPI?.readClipboardText === 'function') {
    try { return String(await electronAPI.readClipboardText() || '') } catch (e) {}
  }
  if (navigator?.clipboard?.readText) return String(await navigator.clipboard.readText())
  return ''
}

async function writeClipboard(text) {
  if (!text) return
  if (typeof electronAPI?.writeClipboardText === 'function') {
    const res = await electronAPI.writeClipboardText(text)
    if (res?.success) return
  }
  if (navigator?.clipboard?.writeText) await navigator.clipboard.writeText(text)
}

async function mountTerminalForActiveSession(explicitSessionId = '') {
  const session = explicitSessionId
    ? findSessionBySessionId(explicitSessionId)
    : activeSession.value
  if (!session) return

  await nextTick()
  const targetSessionId = session.sessionId
  const hostEl = terminalHostRefs.get(targetSessionId)
  if (!hostEl) return

  if (terminalControllers.has(targetSessionId)) {
    await fitTerminal(targetSessionId)
    return
  }

  const fitAddon = new FitAddon()
  const terminal = new Terminal({
    cursorBlink: true,
    fontFamily: 'Consolas, "Courier New", monospace',
    fontSize: 13,
    lineHeight: 1.28,
    allowTransparency: false,
    scrollback: 4000,
    theme: getTerminalTheme()
  })

  terminal.loadAddon(fitAddon)
  terminal.open(hostEl)
  fitAddon.fit()

  const pasteFn = async (explicitText = '') => {
    const txt = explicitText || (await readClipboard())
    if (!txt) return
    await electronAPI?.writeSshSession?.(targetSessionId, txt)
    focusTerminal(targetSessionId)
  }

  const copyListener = (event) => {
    const sel = String(terminal.getSelection?.() || '')
    if (!sel) return
    event.preventDefault()
    event.stopPropagation()
    if (event.clipboardData?.setData) event.clipboardData.setData('text/plain', sel)
    void writeClipboard(sel)
  }

  const pasteListener = (event) => {
    event.preventDefault()
    event.stopPropagation()
    void pasteFn(event.clipboardData?.getData('text/plain') || '')
  }

  const contextListener = (event) => {
    event.preventDefault()
    event.stopPropagation()
    void pasteFn()
  }

  const targets = [hostEl, hostEl.querySelector('.xterm-helper-textarea')].filter(Boolean)
  targets.forEach((el) => {
    el.addEventListener('copy', copyListener, true)
    el.addEventListener('paste', pasteListener, true)
    el.addEventListener('contextmenu', contextListener, true)
  })

  terminal.attachCustomKeyEventHandler((event) => {
    if (event.type !== 'keydown') return true
    const key = String(event.key || '').toLowerCase()
    if ((event.ctrlKey || event.metaKey) && !event.altKey && key === 'c') {
      if (terminal.hasSelection?.()) {
        event.preventDefault()
        void writeClipboard(terminal.getSelection())
        return false
      }
      const curTab = findSessionBySessionId(targetSessionId)
      if (getSessionState(curTab) !== 'in-asset') {
        event.preventDefault()
        void confirmSendCtrlCToGateShell(targetSessionId)
        return false
      }
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && key === 'v') {
      event.preventDefault()
      void pasteFn()
      return false
    }
    return true
  })

  const dataDisposable = terminal.onData((data) => {
    void electronAPI?.writeSshSession?.(targetSessionId, data)
  })
  const resizeDisposable = terminal.onResize(({ cols, rows }) => {
    void electronAPI?.resizeSshSession?.(targetSessionId, cols, rows)
  })

  terminalControllers.set(targetSessionId, {
    terminal,
    fitAddon,
    dataDisposable,
    resizeDisposable,
    detachListeners: () => {
      targets.forEach((el) => {
        el.removeEventListener('copy', copyListener, true)
        el.removeEventListener('paste', pasteListener, true)
        el.removeEventListener('contextmenu', contextListener, true)
      })
    }
  })

  const buffered = sessionOutputBuffers.get(targetSessionId) || ''
  if (buffered) {
    terminal.write(buffered)
  } else if (session.message) {
    terminal.writeln(`[TodoX] ${session.message}`)
  }

  await fitTerminal(targetSessionId)
  if (activeSession.value?.sessionId === targetSessionId) {
    focusTerminal(targetSessionId)
  }
}

function appendOutputBuffer(sessionId, text) {
  if (!sessionId || !text) return
  const prev = sessionOutputBuffers.get(sessionId) || ''
  const next = prev + text
  sessionOutputBuffers.set(sessionId, next.length > 65536 ? next.slice(next.length - 65536) : next)
}

function findSessionBySessionId(sessionId) {
  if (!sessionId) return null
  return openSessions.value.find(s => s && s.sessionId === sessionId) || null
}

function upsertSessionById(sessionId, patch = {}) {
  if (!sessionId) return null
  const idx = openSessions.value.findIndex(s => s && s.sessionId === sessionId)
  if (idx >= 0) {
    const existing = openSessions.value[idx]
    const merged = {
      ...existing,
      ...patch,
      sessionId,
      keepalive: patch.keepalive !== undefined
        ? patch.keepalive
        : (existing.keepalive || { enabled: keepaliveEnabled.value, intervalSec: keepaliveIntervalSec.value, count: 0, lastAt: '', lastStatus: '', logs: [] })
    }
    const copy = [...openSessions.value]
    copy[idx] = merged
    openSessions.value = copy
    return merged
  }

  const bastionId = patch.bastionConnectionId || patch.connectionId || selectedBastionId.value
  if (!bastionId) return null
  const created = {
    sessionId,
    connectionId: patch.connectionId || bastionId,
    bastionConnectionId: bastionId,
    title: patch.title || 'GateShell',
    target: patch.target || '',
    type: patch.type || 'ssh',
    isMuxChild: Boolean(patch.isMuxChild),
    status: patch.status || 'connecting',
    bastionState: patch.bastionState || 'authenticating',
    currentAsset: patch.currentAsset || null,
    pendingAsset: patch.pendingAsset || null,
    authFailedAsset: patch.authFailedAsset || null,
    bastionConnectedAt: patch.bastionConnectedAt || Date.now(),
    pendingMfa: patch.pendingMfa || null,
    message: patch.message || '',
    keepalive: patch.keepalive || { enabled: keepaliveEnabled.value, intervalSec: keepaliveIntervalSec.value, count: 0, lastAt: '', lastStatus: '', logs: [] }
  }
  openSessions.value = [...openSessions.value, created]
  return created
}

function removeSessionById(sessionId) {
  if (!sessionId) return
  disposeTerminal(sessionId)
  sessionOutputBuffers.delete(sessionId)
  const remaining = openSessions.value.filter(s => s && s.sessionId !== sessionId)
  openSessions.value = remaining
  if (activeSessionId.value === sessionId) {
    const nextInBastion = remaining.find(s => s.bastionConnectionId === selectedBastionId.value)
    activeSessionId.value = nextInBastion?.sessionId || ''
  }
}

async function selectBastionTab(sessionId) {
  if (!sessionId) return
  activeSessionId.value = sessionId
  showRawGateShell.value = false
  const cur = findSessionBySessionId(sessionId)
  if (cur?.keepalive) {
    keepaliveEnabled.value = Boolean(cur.keepalive.enabled)
    keepaliveIntervalSec.value = Number(cur.keepalive.intervalSec) || 60
  }
  await mountTerminalForActiveSession(sessionId)
  await fitTerminal(sessionId)
  focusTerminal(sessionId)
}

async function handleCloseTab(sessionId) {
  if (!sessionId) return
  await electronAPI?.disconnectSshSession?.(sessionId)
  removeSessionById(sessionId)
  appStore.toast('已关闭该堡垒机窗口', 'info')
  if (activeSession.value) {
    await mountTerminalForActiveSession(activeSession.value.sessionId)
  }
}

async function loadAllData() {
  if (!electronAPI?.loadSshConnections) return
  const res = await electronAPI.loadSshConnections()
  if (res?.success && Array.isArray(res.connections)) {
    allConnections.value = res.connections
    if (!selectedBastionId.value || !bastionConnections.value.some(b => b.id === selectedBastionId.value)) {
      selectedBastionId.value = bastionConnections.value[0]?.id || ''
    }
  }
  await syncActiveBastionSessions()
}

async function syncActiveBastionSessions() {
  if (!electronAPI?.getActiveSshSessions) return
  const res = await electronAPI.getActiveSshSessions({ includeRecentOutput: true })
  if (!res?.success || !Array.isArray(res.sessions)) return

  for (const remote of res.sessions) {
    if (!remote?.isBastion) continue
    const bId = remote.bastionConnectionId || remote.connectionId
    if (!bId) continue
    if (remote.recentOutput && !sessionOutputBuffers.has(remote.sessionId)) {
      sessionOutputBuffers.set(remote.sessionId, remote.recentOutput)
    }
    const existing = findSessionBySessionId(remote.sessionId)
    upsertSessionById(remote.sessionId, {
      connectionId: remote.connectionId || bId,
      bastionConnectionId: bId,
      title: remote.title || 'GateShell',
      target: remote.target || '',
      type: remote.type || 'ssh',
      isMuxChild: Boolean(remote.isMuxChild),
      status: remote.status || 'connected',
      bastionState: remote.bastionState || 'authenticating',
      currentAsset: remote.currentAsset || null,
      pendingAsset: existing?.pendingAsset || null,
      bastionConnectedAt: remote.bastionConnectedAt || existing?.bastionConnectedAt || Date.now(),
      pendingMfa: remote.pendingMfa || null,
      message: remote.message || '',
      keepalive: remote.keepalive || existing?.keepalive || {
        enabled: true,
        intervalSec: 60,
        count: 0,
        lastAt: '',
        lastStatus: '',
        logs: []
      }
    })
  }

  if (!activeSessionId.value || !currentBastionTabs.value.some(s => s.sessionId === activeSessionId.value)) {
    activeSessionId.value = currentBastionTabs.value[0]?.sessionId || ''
  }

  const cur = activeSession.value
  if (cur?.keepalive) {
    keepaliveEnabled.value = Boolean(cur.keepalive.enabled)
    keepaliveIntervalSec.value = Number(cur.keepalive.intervalSec) || 60
  }
  if (cur?.pendingMfa && !mfaDialog.value.visible) {
    openMfaDialogFromPayload(cur.pendingMfa, cur.title)
  }
  await mountTerminalForActiveSession()
}

async function activateGateShell(useNative = false) {
  if (!selectedBastion.value) {
    appStore.toast('请先选择或新建一个堡垒机', 'warning')
    return
  }
  const existing = activeSession.value
  if (existing && existing.status !== 'closed' && existing.status !== 'error') {
    if (existing.bastionState === 'waiting-sms') {
      appStore.toast('当前会话正在等待输入短信验证码，请先在弹窗中输入最新短信码，避免重复触发导致旧码失效', 'warning')
      return
    }
    appStore.toast('当前堡垒机已有存活会话，如需多开请点终端栏右侧「+ 新窗口」', 'info')
    focusTerminal()
    return
  }
  const bastion = selectedBastion.value
  const apiFn = useNative ? electronAPI?.connectSshNativeSession : electronAPI?.connectSshSession
  if (!apiFn) return

  const res = await apiFn(toPlain(bastion), {})
  if (!res?.success) {
    appStore.toast(res?.error || '激活 GateShell 失败', 'error')
    return
  }

  if (res.reused) {
    await syncActiveBastionSessions()
    if (res.sessionId) activeSessionId.value = res.sessionId
    appStore.toast('已切换到当前已激活的 GateShell 会话', 'success')
    focusTerminal()
    return
  }

  sessionOutputBuffers.set(res.sessionId, '')
  upsertSessionById(res.sessionId, {
    connectionId: bastion.id,
    bastionConnectionId: bastion.id,
    title: bastion.name,
    target: res.target || formatEndpoint(bastion),
    type: useNative ? 'ssh-native' : 'ssh',
    isMuxChild: false,
    status: useNative ? 'connected' : 'connecting',
    bastionState: res.bastionState || 'authenticating',
    currentAsset: null,
    pendingAsset: null,
    authFailedAsset: null,
    bastionConnectedAt: Date.now(),
    message: `正在连接堡垒机 ${formatEndpoint(bastion)}...`,
    keepalive: {
      enabled: keepaliveEnabled.value,
      intervalSec: keepaliveIntervalSec.value,
      count: 0,
      lastAt: '',
      lastStatus: '',
      logs: []
    }
  })
  activeSessionId.value = res.sessionId
  await mountTerminalForActiveSession(res.sessionId)
}

async function handleOpenNewBlankTab() {
  if (!selectedBastion.value) return
  const bastion = selectedBastion.value
  const res = await electronAPI?.openBastionTab?.(toPlain(bastion), {})
  if (!res?.success) {
    appStore.toast(res?.error || '打开新窗口失败', 'error')
    return
  }
  sessionOutputBuffers.set(res.sessionId, '')
  upsertSessionById(res.sessionId, {
    connectionId: bastion.id,
    bastionConnectionId: bastion.id,
    title: bastion.name,
    target: res.target || formatEndpoint(bastion),
    type: 'ssh',
    isMuxChild: Boolean(res.mux),
    status: res.mux ? 'connected' : 'connecting',
    bastionState: res.bastionState || 'authenticating',
    currentAsset: null,
    pendingAsset: null,
    authFailedAsset: null,
    bastionConnectedAt: Date.now(),
    message: res.mux
      ? '已通过通道复用打开新窗口（免二次短信验证）'
      : (res.muxFallback ? '堡垒机限制单连接多通道，已开启独立窗口（需完成短信验证）' : `正在连接堡垒机 ${formatEndpoint(bastion)}...`),
    keepalive: {
      enabled: keepaliveEnabled.value,
      intervalSec: keepaliveIntervalSec.value,
      count: 0,
      lastAt: '',
      lastStatus: '',
      logs: []
    }
  })
  activeSessionId.value = res.sessionId
  showRawGateShell.value = false
  await mountTerminalForActiveSession(res.sessionId)
  if (res.mux) {
    appStore.toast('已复用主堡垒机通道打开新窗口（免二次短信）', 'success')
  } else if (res.muxFallback) {
    appStore.toast('堡垒机限制单连接并发通道，已为你新建独立窗口进行认证', 'info')
  }
}

async function handleOpenAssetInNewTab(asset) {
  if (!asset) return
  const res = await electronAPI?.openBastionTab?.(toPlain(asset), {})
  if (!res?.success) {
    appStore.toast(res?.error || `新窗口打开 ${asset.name} 失败`, 'error')
    return
  }
  const bId = asset.bastionId || selectedBastionId.value
  sessionOutputBuffers.set(res.sessionId, '')
  upsertSessionById(res.sessionId, {
    connectionId: bId,
    bastionConnectionId: bId,
    title: asset.name || selectedBastion.value?.name || 'GateShell',
    target: res.target || formatEndpoint(selectedBastion.value),
    type: 'ssh',
    isMuxChild: Boolean(res.mux),
    status: res.mux ? 'connected' : 'connecting',
    bastionState: res.bastionState || 'authenticating',
    currentAsset: null,
    pendingAsset: { ...asset },
    authFailedAsset: null,
    bastionConnectedAt: Date.now(),
    message: res.mux
      ? `已复用堡垒机通道，正在进入 ${asset.name}...`
      : (res.muxFallback ? `堡垒机限制单连接多通道，已新建独立窗口准备进入 ${asset.name}...` : `正在连接堡垒机以进入 ${asset.name}...`),
    keepalive: {
      enabled: keepaliveEnabled.value,
      intervalSec: keepaliveIntervalSec.value,
      count: 0,
      lastAt: '',
      lastStatus: '',
      logs: []
    }
  })
  activeSessionId.value = res.sessionId
  showRawGateShell.value = false
  await mountTerminalForActiveSession(res.sessionId)
  if (res.mux) {
    appStore.toast(`已免短信新开窗口进入 ${asset.name}`, 'success')
  } else if (res.muxFallback) {
    appStore.toast(`堡垒机限制单连接并发通道，已新建独立窗口连接 ${asset.name}`, 'info')
  }
}

async function handleSwitchInCurrentTab(asset) {
  if (!asset) return
  const session = activeSession.value
  if (!session || session.status === 'closed' || session.status === 'error') {
    await handleEnterAsset(asset)
    return
  }
  const res = await electronAPI?.switchSshBastionAsset?.(
    session.sessionId,
    toPlain(asset),
    { autoExitCurrent: true }
  )
  if (!res?.success) {
    appStore.toast(res?.error || '切换资产失败', 'error')
    return
  }
  upsertSessionById(session.sessionId, {
    pendingAsset: { ...asset },
    authFailedAsset: null
  })
  showRawGateShell.value = false
  appStore.toast(`正在当前窗口切换到 ${asset.name}...`, 'success')
  focusTerminal(session.sessionId)
}

async function handleEnterAsset(asset) {
  if (!asset) return
  // 如果这台机器已经在某个打开的标签页里，直接切到那个窗口！
  const openedTab = findOpenTabForAsset(asset)
  if (openedTab) {
    await selectBastionTab(openedTab.sessionId)
    return
  }

  const session = activeSession.value
  if (session && session.status !== 'closed' && session.status !== 'error') {
    // 如果当前窗口已经进入了一台其他机器，自动新开一个窗口进入这台机器，保留当前窗口不动！
    if (getSessionState(session) === 'in-asset' && session.currentAsset) {
      await handleOpenAssetInNewTab(asset)
      return
    }
    // 当前窗口处于 GateShell 菜单待命，直接在当前窗口进入
    await handleSwitchInCurrentTab(asset)
    return
  }

  // 未激活 GateShell：通过该资产自动启动所属堡垒机并排队进入
  const res = await electronAPI?.connectSshSession?.(toPlain(asset), {})
  if (!res?.success) {
    appStore.toast(res?.error || '启动堡垒机并进入资产失败', 'error')
    return
  }

  const bId = asset.bastionId || selectedBastionId.value
  if (!res.reused) {
    sessionOutputBuffers.set(res.sessionId, '')
    upsertSessionById(res.sessionId, {
      connectionId: bId,
      bastionConnectionId: bId,
      title: selectedBastion.value?.name || 'GateShell',
      target: res.target || formatEndpoint(selectedBastion.value),
      type: 'ssh',
      isMuxChild: false,
      status: 'connecting',
      bastionState: res.bastionState || 'authenticating',
      currentAsset: null,
      pendingAsset: { ...asset },
      authFailedAsset: null,
      bastionConnectedAt: Date.now(),
      message: `正在激活 GateShell，通过短信验证后将自动进入 ${asset.name}...`,
      keepalive: {
        enabled: keepaliveEnabled.value,
        intervalSec: keepaliveIntervalSec.value,
        count: 0,
        lastAt: '',
        lastStatus: '',
        logs: []
      }
    })
    activeSessionId.value = res.sessionId
  } else {
    await syncActiveBastionSessions()
    if (res.sessionId) activeSessionId.value = res.sessionId
  }
  await mountTerminalForActiveSession()
}

async function handleReturnToMenu() {
  const session = activeSession.value
  if (!session) return
  const res = await electronAPI?.returnSshBastionMenu?.(session.sessionId)
  if (!res?.success) {
    appStore.toast(res?.error || '返回菜单失败', 'error')
    return
  }
  appStore.toast('已发送 exit 返回 GateShell 菜单', 'info')
  focusTerminal()
}

async function handleSendManualTotp() {
  const session = activeSession.value
  if (!session) return
  const res = await electronAPI?.sendSshTotpCode?.(session.sessionId)
  if (!res?.success) {
    appStore.toast(res?.error || '发送 TOTP 失败', 'error')
    return
  }
  appStore.toast(`已发送 TOTP 动态码（剩余 ${res.remainingSeconds || 0}s）`, 'success')
  focusTerminal()
}

async function handleDisconnectSession() {
  const session = activeSession.value
  if (!session) return
  await handleCloseTab(session.sessionId)
}

async function handleKeepaliveConfigChange() {
  const session = activeSession.value
  if (!session || session.status === 'closed') return
  const res = await electronAPI?.setBastionKeepalive?.(session.sessionId, {
    enabled: keepaliveEnabled.value,
    intervalSec: keepaliveIntervalSec.value
  })
  if (res?.success && res.keepalive) {
    upsertSessionById(session.sessionId, { keepalive: res.keepalive })
  }
}

async function handleManualKeepalive() {
  const session = activeSession.value
  if (!session) return
  const res = await electronAPI?.triggerBastionKeepalive?.(session.sessionId)
  if (!res?.success) {
    appStore.toast(res?.error || '触发保活失败', 'error')
    return
  }
  if (res.keepalive) {
    upsertSessionById(session.sessionId, { keepalive: res.keepalive })
  }
  appStore.toast('已执行保活并记录日志', 'success')
}

async function handleClearKeepaliveLogs() {
  const session = activeSession.value
  if (!session) return
  const res = await electronAPI?.clearBastionKeepaliveLogs?.(session.sessionId)
  if (res?.success && res.keepalive) {
    upsertSessionById(session.sessionId, { keepalive: res.keepalive })
  }
}

async function copySessionId() {
  const id = activeSession.value?.sessionId
  if (!id) return
  await writeClipboard(id)
  appStore.toast('已复制会话 ID（可用于 MCP 复用）', 'success')
}

function openMfaDialogFromPayload(payload, fallbackTitle = '堡垒机认证') {
  if (!payload?.challengeId) return
  const wasSubmitting = Boolean(mfaDialog.value.visible && mfaDialog.value.submitting && mfaDialog.value.sessionId === String(payload.sessionId || ''))
  const isRetry = Boolean(payload.isRetry || wasSubmitting)
  mfaDialog.value = {
    visible: true,
    challengeId: String(payload.challengeId || ''),
    sessionId: String(payload.sessionId || ''),
    kind: payload.kind || 'sms',
    prompt: String(payload.prompt || '请输入验证码'),
    title: String(payload.title || fallbackTitle || '堡垒机认证'),
    code: '',
    expiresAt: payload.expiresAt || (Date.now() + (Number(payload.timeoutMs) || 180000)),
    submitting: false,
    errorText: isRetry ? '验证码错误或已失效，请重新输入最新收到的验证码' : '',
    needsReconnect: false,
    reconnecting: false
  }
  nextTick(() => {
    mfaInputRef.value?.focus?.()
  })
}

async function reopenPendingMfaDialog() {
  const cur = activeSession.value
  if (cur?.pendingMfa?.challengeId) {
    openMfaDialogFromPayload(cur.pendingMfa, cur.title)
    return
  }
  await syncActiveBastionSessions()
  const refreshed = activeSession.value
  if (refreshed?.pendingMfa?.challengeId) {
    openMfaDialogFromPayload(refreshed.pendingMfa, refreshed.title)
  } else {
    appStore.toast('当前没有挂起的短信验证请求，如已超时请断开后重新激活', 'warning')
  }
}

function closeLocalMfaDialog() {
  mfaDialog.value = {
    visible: false,
    challengeId: '',
    sessionId: '',
    kind: 'sms',
    prompt: '',
    title: '',
    code: '',
    expiresAt: 0,
    submitting: false,
    errorText: '',
    needsReconnect: false,
    reconnecting: false
  }
}

async function submitMfaDialog() {
  if (mfaDialog.value.submitting || mfaDialog.value.reconnecting) return
  const challengeId = mfaDialog.value.challengeId
  const code = String(mfaDialog.value.code || '').trim()
  if (!challengeId) {
    mfaDialog.value.needsReconnect = true
    mfaDialog.value.errorText = '当前验证会话已过期，请点击「重新发起认证」'
    return
  }
  if (!code) {
    mfaDialog.value.errorText = '请输入验证码后再提交'
    nextTick(() => mfaInputRef.value?.focus?.())
    return
  }
  // 保持弹窗打开并进入验证中状态：校验通过后再自动关闭；如验证码错误则直接保留弹窗允许重输！
  mfaDialog.value.submitting = true
  mfaDialog.value.errorText = ''
  const res = await electronAPI?.submitSshMfaCode?.(challengeId, code, { canceled: false })
  if (!res?.success) {
    mfaDialog.value.submitting = false
    mfaDialog.value.code = ''
    mfaDialog.value.needsReconnect = true
    mfaDialog.value.challengeId = ''
    mfaDialog.value.errorText = `${res?.error || '提交验证码失败'}，请点击「重新发起认证」后重新输入`
  }
}

async function retryMfaReconnect() {
  if (mfaDialog.value.reconnecting) return
  const prevSid = mfaDialog.value.sessionId
  mfaDialog.value.reconnecting = true
  mfaDialog.value.needsReconnect = false
  mfaDialog.value.submitting = false
  mfaDialog.value.code = ''
  mfaDialog.value.challengeId = ''
  mfaDialog.value.errorText = ''

  try {
    if (prevSid) {
      await electronAPI?.disconnectSshSession?.(prevSid)
      removeSessionById(prevSid)
    }
    if (currentBastionTabs.value.length > 0) {
      await handleOpenNewBlankTab()
    } else {
      await activateGateShell(false)
    }
    const cur = activeSession.value
    if (cur?.sessionId) {
      mfaDialog.value.sessionId = cur.sessionId
    }
  } catch (err) {
    mfaDialog.value.reconnecting = false
    mfaDialog.value.needsReconnect = true
    mfaDialog.value.errorText = err?.message || '重新连接失败，请重试'
  }
}

async function handleSyncBastionAssets() {
  const session = activeSession.value
  if (!session || syncingAssets.value) return
  if (activeSessionState.value !== 'gateshell-menu') {
    appStore.toast('请先返回 GateShell 菜单后再拉取资产列表', 'warning')
    return
  }
  syncingAssets.value = true
  try {
    const res = await electronAPI?.syncBastionAssets?.(session.sessionId)
    if (!res?.success) {
      appStore.toast(res?.error || '从 GateShell 拉取资产失败', 'error')
      return
    }
    await loadAllData()
    appStore.toast(res.message || `已拉取 ${res.discoveredCount || 0} 台机器`, 'success')
  } finally {
    syncingAssets.value = false
  }
}

async function cancelMfaDialog() {
  const challengeId = mfaDialog.value.challengeId
  closeLocalMfaDialog()
  if (challengeId) {
    await electronAPI?.submitSshMfaCode?.(challengeId, '', { canceled: true })
  }
}

function bindSessionEvents() {
  if (eventBound || !electronAPI?.onSshSessionEvent) return
  eventBound = true

  electronAPI.onSshSessionEvent(async (payload) => {
    if (!payload?.sessionId) return

    // 无论本地会话映射是否完成初始化，收到 mfa-prompt 立刻弹窗，绝不漏掉 SMS 输入框！
    if (payload.type === 'mfa-prompt') {
      const mfaInfo = {
        challengeId: String(payload.challengeId || ''),
        sessionId: String(payload.sessionId || ''),
        kind: payload.kind || 'sms',
        prompt: String(payload.prompt || '请输入验证码'),
        title: String(payload.title || '堡垒机认证'),
        isRetry: Boolean(payload.isRetry),
        expiresAt: Date.now() + (Number(payload.timeoutMs) || 180000)
      }
      openMfaDialogFromPayload(mfaInfo, payload.title)
      const matched = findSessionBySessionId(payload.sessionId)
      if (matched) {
        selectedBastionId.value = matched.bastionConnectionId
        activeSessionId.value = matched.sessionId
        upsertSessionById(matched.sessionId, {
          bastionState: payload.kind === 'sms' ? 'waiting-sms' : matched.bastionState,
          pendingMfa: mfaInfo
        })
      } else {
        await syncActiveBastionSessions()
      }
      return
    }

    if (payload.type === 'mfa-dismiss') {
      const reason = String(payload.reason || '')
      const matchesDialog = !payload.challengeId || mfaDialog.value.challengeId === payload.challengeId || mfaDialog.value.sessionId === payload.sessionId
      if (matchesDialog && mfaDialog.value.visible) {
        if (reason === 'auth-succeeded' || reason === 'gateshell-ready' || reason === 'canceled') {
          closeLocalMfaDialog()
        } else if (reason === 'timeout') {
          mfaDialog.value.submitting = false
          mfaDialog.value.needsReconnect = true
          mfaDialog.value.challengeId = ''
          mfaDialog.value.code = ''
          mfaDialog.value.errorText = '本次验证码等待已超时，请点击「重新发起认证」后重新输入'
        } else if (reason === 'closed' && !mfaDialog.value.reconnecting) {
          mfaDialog.value.submitting = false
          mfaDialog.value.needsReconnect = true
          mfaDialog.value.challengeId = ''
          mfaDialog.value.code = ''
          mfaDialog.value.errorText = '验证码校验未通过或连接已关闭，请点击「重新发起认证」后重新输入'
        }
        // reason === 'submitted' 时故意不关闭弹窗，等待服务端返回成功或重试提示
      }
      const matched = findSessionBySessionId(payload.sessionId)
      if (matched && reason !== 'submitted') {
        upsertSessionById(matched.sessionId, { pendingMfa: null })
      }
      return
    }

    if (payload.type === 'bastion-assets-synced') {
      await loadAllData()
      if (payload.message) {
        appStore.toast(payload.message, 'success')
      }
      return
    }

    let session = findSessionBySessionId(payload.sessionId)

    // 如果是主进程/MCP 刚创建的堡垒机会话，先同步下来
    if (!session && (payload.bastionConnectionId || payload.type === 'bastion-state')) {
      const bId = payload.bastionConnectionId || payload.connectionId
      if (bId && bastionConnections.value.some(b => b.id === bId)) {
        await syncActiveBastionSessions()
        session = findSessionBySessionId(payload.sessionId)
      }
    }

    if (!session) return
    const sid = session.sessionId
    const ctrl = terminalControllers.get(sid)

    if (payload.type === 'data') {
      const chunk = payload.data || ''
      appendOutputBuffer(sid, chunk)
      if (ctrl) {
        ctrl.terminal.write(chunk)
      }
      return
    }

    if (payload.type === 'notice') {
      if (payload.message) {
        const stateNow = session.bastionState || ''
        if (stateNow === 'authenticating' || stateNow === 'waiting-sms' || stateNow === 'error' || stateNow === 'closed') {
          const line = `\r\n[TodoX] ${payload.message}\r\n`
          appendOutputBuffer(sid, line)
          if (ctrl) {
            ctrl.terminal.writeln(`\r\n[TodoX] ${payload.message}`)
          }
        }
        upsertSessionById(sid, { message: payload.message })
        if (payload.level === 'warning' || payload.level === 'error') {
          appStore.toast(payload.message, payload.level)
        }
      }
      return
    }

    if (payload.type === 'status') {
      if (payload.status === 'connected' && mfaDialog.value.visible && mfaDialog.value.sessionId === sid) {
        closeLocalMfaDialog()
      } else if (payload.status === 'error' && mfaDialog.value.visible && mfaDialog.value.sessionId === sid && !mfaDialog.value.reconnecting) {
        mfaDialog.value.submitting = false
        mfaDialog.value.needsReconnect = true
        mfaDialog.value.challengeId = ''
        mfaDialog.value.code = ''
        mfaDialog.value.errorText = `验证码校验失败（${payload.message || '认证未通过'}），请点击「重新发起认证」后重新输入`
      }
      upsertSessionById(sid, {
        status: payload.status || session.status,
        message: payload.message || session.message
      })
      if (payload.message && ctrl) {
        const stateNow = session.bastionState || ''
        if (stateNow !== 'gateshell-menu' && stateNow !== 'switching-asset') {
          ctrl.terminal.writeln(`[TodoX] ${payload.message}`)
        }
      }
      return
    }

    if (payload.type === 'bastion-state') {
      const nextState = payload.bastionState || session.bastionState
      if ((nextState === 'gateshell-menu' || nextState === 'in-asset') && mfaDialog.value.visible && mfaDialog.value.sessionId === sid) {
        closeLocalMfaDialog()
      }
      if (nextState === 'in-asset' && activeSession.value?.sessionId === sid) {
        showRawGateShell.value = false
        nextTick(() => {
          void fitTerminal(sid)
          focusTerminal(sid)
        })
      }
      upsertSessionById(sid, {
        bastionState: nextState,
        currentAsset: payload.currentAsset || null,
        pendingAsset: payload.pendingAsset || null,
        authFailedAsset: payload.authFailed ? (payload.authFailedAsset || null) : (nextState === 'in-asset' || nextState === 'switching-asset' ? null : (payload.authFailedAsset || null)),
        message: payload.message || session.message,
        bastionConnectedAt: session.bastionConnectedAt || Date.now()
      })
      return
    }

    if (payload.type === 'keepalive-log') {
      const prevKa = session.keepalive || { enabled: true, intervalSec: 60, count: 0, lastAt: '', lastStatus: '', logs: [] }
      const nextLogs = payload.record
        ? [...(prevKa.logs || []).slice(-119), payload.record]
        : (prevKa.logs || [])
      upsertSessionById(sid, {
        keepalive: {
          ...prevKa,
          ...(payload.keepalive || {}),
          logs: nextLogs
        }
      })
      if (activeSession.value?.sessionId === sid && payload.keepalive) {
        keepaliveEnabled.value = Boolean(payload.keepalive.enabled)
        keepaliveIntervalSec.value = Number(payload.keepalive.intervalSec) || 60
      }
      return
    }

    if (payload.type === 'upload') {
      upsertUploadTask(payload)
      if (payload.status === 'completed' && payload.message) {
        appStore.toast(payload.message, 'success')
      } else if (payload.status === 'error' && payload.message) {
        appStore.toast(payload.message, 'error')
      }
      return
    }

    if (payload.type === 'closed') {
      if (mfaDialog.value.visible && mfaDialog.value.sessionId === sid && !mfaDialog.value.reconnecting) {
        mfaDialog.value.submitting = false
        mfaDialog.value.needsReconnect = true
        mfaDialog.value.challengeId = ''
        mfaDialog.value.code = ''
        if (!mfaDialog.value.errorText) {
          mfaDialog.value.errorText = '验证码校验未通过，堡垒机已断开本次握手；请点击「重新发起认证」后重新输入'
        }
      }
      if (ctrl) {
        ctrl.terminal.writeln('\r\n[TodoX] GateShell 会话已断开')
      }
      upsertSessionById(sid, {
        status: 'closed',
        bastionState: 'closed',
        currentAsset: null,
        pendingAsset: null,
        message: 'GateShell 会话已断开，请重新激活'
      })
    }
  })
}

// 堡垒机编辑 + TOTP 实时核对
async function refreshTotpPreview() {
  if (!showBastionDialog.value) return
  const secret = String(bastionDraft.value.totpSecret || '').trim()
  if (!secret || !electronAPI?.previewSshTotp) {
    totpPreview.value = { code: '', remainingSeconds: 0, error: '' }
    return
  }
  const res = await electronAPI.previewSshTotp(secret, toPlain(bastionDraft.value.totpConfig || {}))
  if (res?.success) {
    totpPreview.value = { code: res.code, remainingSeconds: res.remainingSeconds, error: '' }
  } else {
    totpPreview.value = { code: '', remainingSeconds: 0, error: res?.error || '密钥无效' }
  }
}

function openBastionEditor(conn) {
  bastionDraft.value = createBastionDraft(conn)
  showDraftPwd.value = false
  showDraftTotp.value = false
  showDraftAssetPwd.value = false
  showBastionDialog.value = true
  if (totpPreviewTimer) clearInterval(totpPreviewTimer)
  void refreshTotpPreview()
  totpPreviewTimer = setInterval(() => void refreshTotpPreview(), 1000)
}

function closeBastionEditor() {
  if (totpPreviewTimer) {
    clearInterval(totpPreviewTimer)
    totpPreviewTimer = null
  }
  totpPreview.value = { code: '', remainingSeconds: 0, error: '' }
  showBastionDialog.value = false
}

async function saveBastion() {
  const d = bastionDraft.value
  if (!String(d.name || '').trim() || !String(d.host || '').trim()) {
    appStore.toast('请填写堡垒机名称和主机地址', 'warning')
    return
  }
  const now = new Date().toISOString()
  if (d.id) {
    const res = await electronAPI.updateSshConnection(d.id, toPlain({ ...d, updatedAt: now }))
    if (!res?.success) {
      appStore.toast(res?.error || '保存失败', 'error')
      return
    }
    appStore.toast('堡垒机配置已更新', 'success')
  } else {
    const newId = `ssh_bastion_${generateId()}`
    const res = await electronAPI.addSshConnection(toPlain({ ...d, id: newId, createdAt: now, updatedAt: now }))
    if (!res?.success) {
      appStore.toast(res?.error || '保存失败', 'error')
      return
    }
    selectedBastionId.value = newId
    appStore.toast('堡垒机已创建', 'success')
  }
  closeBastionEditor()
  await loadAllData()
}

async function deleteCurrentBastion() {
  const id = bastionDraft.value.id
  if (!id) return
  const assetCount = allConnections.value.filter(c => c.connectionType === 'bastion-asset' && c.bastionId === id).length
  const ok = await appStore.confirm(`确定删除堡垒机“${bastionDraft.value.name}”吗？${assetCount > 0 ? `（关联的 ${assetCount} 台资产将一并删除）` : ''}`)
  if (!ok) return

  for (const asset of allConnections.value.filter(c => c.connectionType === 'bastion-asset' && c.bastionId === id)) {
    await electronAPI.deleteSshConnection(asset.id)
  }
  await electronAPI.deleteSshConnection(id)
  closeBastionEditor()
  appStore.toast('堡垒机已删除', 'success')
  await loadAllData()
}

// 单个资产编辑
function openAssetEditor(asset) {
  assetDraft.value = createAssetDraft(asset)
  showAssetDraftPwd.value = false
  showAssetDialog.value = true
}

function closeAssetEditor() {
  showAssetDialog.value = false
  showAssetDraftPwd.value = false
}

async function saveAsset(enterAfterSave = false) {
  const d = assetDraft.value
  if (!String(d.name || '').trim() || !String(d.assetName || '').trim()) {
    appStore.toast('请填写机器别名和 GateShell 完整资产名', 'warning')
    return
  }
  const now = new Date().toISOString()
  const savedId = d.id || `ssh_asset_${generateId()}`
  const payload = {
    ...d,
    id: savedId,
    host: String(d.host || d.assetName).trim(),
    bastionId: d.bastionId || selectedBastionId.value,
    connectionType: 'bastion-asset',
    bastionType: 'gateshell'
  }
  if (d.id) {
    const res = await electronAPI.updateSshConnection(d.id, toPlain({ ...payload, updatedAt: now }))
    if (!res?.success) {
      appStore.toast(res?.error || '更新失败', 'error')
      return
    }
    appStore.toast('机器配置与密码已保存', 'success')
  } else {
    const res = await electronAPI.addSshConnection(toPlain({ ...payload, createdAt: now, updatedAt: now }))
    if (!res?.success) {
      appStore.toast(res?.error || '创建失败', 'error')
      return
    }
    appStore.toast('机器已添加', 'success')
  }
  closeAssetEditor()
  await loadAllData()

  if (enterAfterSave && isGateShellActivated.value) {
    const refreshed = currentBastionAssets.value.find(a => a.id === savedId)
    if (refreshed) {
      showRawGateShell.value = false
      await handleEnterAsset(refreshed)
    }
  }
}

async function handleDeleteAsset(asset) {
  const ok = await appStore.confirm(`确定删除堡垒机机器“${asset.name}”吗？`)
  if (!ok) return
  const res = await electronAPI.deleteSshConnection(asset.id)
  if (!res?.success) {
    appStore.toast(res?.error || '删除失败', 'error')
    return
  }
  appStore.toast('机器已删除', 'success')
  await loadAllData()
}

// 导入 hosts.tsv
function openImportDialog() {
  const d = createImportDraft()
  if (bastionConnections.value.length > 0) {
    d.createBastion = false
    d.bastionId = selectedBastionId.value || bastionConnections.value[0].id
  } else {
    d.createBastion = true
  }
  importDraft.value = d
  showImportDialog.value = true
}

function closeImportDialog() {
  showImportDialog.value = false
}

async function handlePickHostsTsvFile() {
  const res = await electronAPI?.selectAndParseHostsTsv?.()
  if (res?.canceled) return
  if (!res?.success) {
    appStore.toast(res?.error || '解析 hosts.tsv 失败', 'error')
    return
  }
  importDraft.value.filePath = res.filePath || ''
  importDraft.value.fileName = res.fileName || ''
  importDraft.value.assets = Array.isArray(res.assets) ? res.assets : []
  if (importDraft.value.assets.length === 0) {
    appStore.toast('未解析到有效机器记录，请检查 TSV 格式', 'warning')
  } else {
    appStore.toast(`已解析 ${importDraft.value.assets.length} 台机器`, 'success')
  }
}

async function handleConfirmImport() {
  if (importDraft.value.assets.length === 0) {
    appStore.toast('请先选择 hosts.tsv 文件', 'warning')
    return
  }
  if (!importDraft.value.createBastion && !importDraft.value.bastionId) {
    appStore.toast('请选择所属堡垒机，或切换为同时新建堡垒机', 'warning')
    return
  }
  if (importDraft.value.createBastion && (!importDraft.value.newBastion.name.trim() || !importDraft.value.newBastion.host.trim())) {
    appStore.toast('请填写新建堡垒机的名称和主机地址', 'warning')
    return
  }

  importDraft.value.importing = true
  try {
    const res = await electronAPI.importSshBastionAssets(toPlain({
      assets: importDraft.value.assets,
      createBastion: importDraft.value.createBastion,
      bastionId: importDraft.value.bastionId,
      newBastion: importDraft.value.newBastion,
      groupName: String(importDraft.value.groupName || '').trim() || 'SHCA'
    }))
    if (!res?.success) {
      appStore.toast(res?.error || '导入失败', 'error')
      return
    }
    if (res.bastionId) {
      selectedBastionId.value = res.bastionId
    }
    closeImportDialog()
    await loadAllData()
    appStore.toast(`导入完成：新增 ${res.createdCount} 台，更新 ${res.updatedCount} 台机器`, 'success')
  } finally {
    importDraft.value.importing = false
  }
}

watch(selectedBastionId, async (val) => {
  localStorage.setItem('bastion-selected-id', val || '')
  activeFilterChip.value = 'all'
  const firstTab = currentBastionTabs.value[0]
  activeSessionId.value = firstTab?.sessionId || ''
  const cur = activeSession.value
  if (cur?.keepalive) {
    keepaliveEnabled.value = Boolean(cur.keepalive.enabled)
    keepaliveIntervalSec.value = Number(cur.keepalive.intervalSec) || 60
  }
  if (cur?.pendingMfa && !mfaDialog.value.visible) {
    openMfaDialogFromPayload(cur.pendingMfa, cur.title)
  }
  await mountTerminalForActiveSession()
})

watch(themeMode, () => {
  const nextTheme = getTerminalTheme()
  terminalControllers.forEach((ctrl) => {
    if (ctrl?.terminal) {
      ctrl.terminal.options.theme = nextTheme
    }
  })
})

watch(uploadTargetDir, (val) => {
  localStorage.setItem('bastion-upload-dir', String(val || '/tmp'))
})

watch(uploadBackupExisting, (val) => {
  localStorage.setItem('bastion-upload-backup', val ? 'true' : 'false')
})

watch(() => [bastionDraft.value.totpSecret, bastionDraft.value.totpConfig?.encoding, bastionDraft.value.totpConfig?.algorithm], () => {
  if (showBastionDialog.value) void refreshTotpPreview()
})

onActivated(async () => {
  await loadAllData()
  await nextTick()
  await fitTerminal()
})

onMounted(async () => {
  clockTimer = setInterval(() => {
    nowTickMs.value = Date.now()
  }, 1000)

  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      void fitTerminal()
    })
  }

  bindSessionEvents()
  await loadAllData()
  await nextTick()
  if (resizeObserver && terminalStageRef.value) {
    resizeObserver.observe(terminalStageRef.value)
  }
})

watch(terminalStageRef, (el) => {
  if (resizeObserver && el) {
    resizeObserver.disconnect()
    resizeObserver.observe(el)
  }
})

onBeforeUnmount(() => {
  if (clockTimer) clearInterval(clockTimer)
  if (totpPreviewTimer) clearInterval(totpPreviewTimer)
  uploadDismissTimers.forEach((timer) => clearTimeout(timer))
  uploadDismissTimers.clear()
  try { resizeObserver?.disconnect?.() } catch (e) {}
  disposeTerminal()
})
</script>

<style scoped>
.bastion-page {
  --bp-bg: #0c111b;
  --bp-panel: #121927;
  --bp-card: #182235;
  --bp-card-hover: #1f2b42;
  --bp-input: #0e1522;
  --bp-border: #24324a;
  --bp-border-strong: #334768;
  --bp-text: #dce7f7;
  --bp-strong: #f8fafc;
  --bp-muted: #8fa3bf;
  --bp-accent: #3b82f6;
  --bp-accent-hover: #2563eb;
  --bp-green: #16a34a;
  --bp-amber: #d97706;
  --bp-danger: #dc2626;
  --bp-terminal: #090d16;

  width: 100%;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 16px 14px;
  box-sizing: border-box;
  background: var(--bp-bg);
  color: var(--bp-text);
  overflow: hidden;
}

.bastion-page[data-theme='light'] {
  --bp-bg: #f1f5f9;
  --bp-panel: #ffffff;
  --bp-card: #f8fafc;
  --bp-card-hover: #eff6ff;
  --bp-input: #ffffff;
  --bp-border: #cbd5e1;
  --bp-border-strong: #94a3b8;
  --bp-text: #334155;
  --bp-strong: #0f172a;
  --bp-muted: #64748b;
  --bp-accent: #2563eb;
  --bp-accent-hover: #1d4ed8;
  --bp-terminal: #ffffff;
}

.bastion-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.bastion-topbar-left {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}

.bastion-title-block h1 {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  color: var(--bp-strong);
  line-height: 1.2;
}

.bastion-subtitle {
  font-size: 12px;
  color: var(--bp-muted);
}

.bastion-selector-row,
.bastion-topbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
}

.bastion-select {
  height: 32px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--bp-border);
  background: var(--bp-input);
  color: var(--bp-strong);
  font-size: 12px;
  outline: none;
}

.bastion-picker {
  min-width: 240px;
  max-width: 340px;
}

.b-btn {
  height: 32px;
  padding: 0 12px;
  border-radius: 7px;
  border: 1px solid var(--bp-border-strong);
  background: var(--bp-card);
  color: var(--bp-strong);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  white-space: nowrap;
}

.b-btn:hover:not(:disabled) {
  background: var(--bp-card-hover);
  border-color: var(--bp-accent);
}

.b-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.b-btn.mini {
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
}

.b-btn.large {
  height: 38px;
  padding: 0 18px;
  font-size: 13px;
}

.b-btn.primary {
  background: var(--bp-accent);
  border-color: var(--bp-accent);
  color: #ffffff;
}

.b-btn.primary:hover:not(:disabled) {
  background: var(--bp-accent-hover);
  border-color: var(--bp-accent-hover);
}

.b-btn.danger {
  border-color: var(--bp-danger);
  color: #fca5a5;
}

.bastion-page[data-theme='light'] .b-btn.danger {
  color: #dc2626;
}

.b-btn.active {
  border-color: var(--bp-accent);
  color: var(--bp-accent);
}

.bastion-status-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-radius: 10px;
  border: 1px solid var(--bp-border);
  background: var(--bp-panel);
  flex-wrap: wrap;
  flex-shrink: 0;
}

.bastion-status-strip[data-state='gateshell-menu'],
.bastion-status-strip[data-state='in-asset'] {
  border-color: var(--bp-green);
}

.bastion-status-strip[data-state='waiting-sms'] {
  border-color: var(--bp-amber);
}

.bastion-status-main {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1;
}

.bastion-state-dot {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #64748b;
  flex-shrink: 0;
}

.bastion-state-dot[data-state='gateshell-menu'],
.bastion-state-dot[data-state='in-asset'] {
  background: #22c55e;
}

.bastion-state-dot[data-state='waiting-sms'] {
  background: #f59e0b;
}

.bastion-state-dot[data-state='authenticating'],
.bastion-state-dot[data-state='switching-asset'] {
  background: #3b82f6;
}

.bastion-state-dot[data-state='error'] {
  background: #ef4444;
}

.bastion-status-info {
  min-width: 0;
}

.bastion-status-headline {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.bastion-state-title {
  font-size: 13px;
  color: var(--bp-strong);
}

.bastion-uptime-badge {
  padding: 1px 7px;
  border-radius: 5px;
  background: var(--bp-card);
  border: 1px solid var(--bp-border);
  font-family: Consolas, "Courier New", monospace;
  font-size: 11px;
  color: #4ade80;
}

.bastion-page[data-theme='light'] .bastion-uptime-badge {
  color: #15803d;
}

.bastion-asset-pill {
  padding: 1px 8px;
  border-radius: 5px;
  background: #14532d;
  color: #dcfce7;
  font-size: 11px;
  font-weight: 600;
}

.bastion-status-desc {
  font-size: 12px;
  color: var(--bp-muted);
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bastion-status-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.bastion-activate-btn {
  padding: 0 16px;
}

.bastion-keepalive-controls {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding-left: 10px;
  margin-left: 4px;
  border-left: 1px solid var(--bp-border);
}

.bastion-ka-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--bp-strong);
  cursor: pointer;
  user-select: none;
}

.bastion-ka-interval {
  height: 28px;
  padding: 0 6px;
  font-size: 12px;
}

.ka-btn-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #64748b;
}

.ka-btn-dot[data-status='ok'] {
  background: #22c55e;
}

.ka-btn-dot[data-status='error'] {
  background: #ef4444;
}

.bastion-workspace {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 390px minmax(0, 1fr);
  gap: 10px;
}

.bastion-workspace.with-keepalive-panel {
  grid-template-columns: 380px minmax(0, 1fr) 310px;
}

.bastion-asset-panel,
.bastion-terminal-panel,
.bastion-keepalive-panel {
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-radius: 10px;
  border: 1px solid var(--bp-border);
  background: var(--bp-panel);
  overflow: hidden;
}

.bastion-asset-panel {
  padding: 10px;
  gap: 8px;
}

.bastion-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.bastion-panel-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.bastion-panel-head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.bastion-panel-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--bp-strong);
}

.bastion-panel-counter {
  padding: 1px 7px;
  border-radius: 6px;
  background: var(--bp-card);
  border: 1px solid var(--bp-border);
  font-size: 11px;
  color: var(--bp-muted);
}

.bastion-step-hint {
  padding: 7px 9px;
  border-radius: 7px;
  border: 1px solid var(--bp-amber);
  background: var(--bp-card);
  font-size: 11px;
  line-height: 1.45;
  color: var(--bp-text);
}

.bastion-search-wrap {
  position: relative;
  display: flex;
  align-items: center;
}

.bastion-search-input {
  width: 100%;
  height: 32px;
  padding: 0 28px 0 10px;
  border-radius: 7px;
  border: 1px solid var(--bp-border);
  background: var(--bp-input);
  color: var(--bp-strong);
  font-size: 12px;
  outline: none;
  box-sizing: border-box;
}

.bastion-search-input:focus {
  border-color: var(--bp-accent);
}

.bastion-search-clear {
  position: absolute;
  right: 6px;
  border: none;
  background: transparent;
  color: var(--bp-muted);
  font-size: 15px;
  cursor: pointer;
}

.bastion-filter-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.bastion-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 6px;
  border: 1px solid var(--bp-border);
  background: var(--bp-card);
  color: var(--bp-text);
  font-size: 11px;
  cursor: pointer;
}

.bastion-chip.active {
  border-color: var(--bp-accent);
  background: var(--bp-accent);
  color: #ffffff;
}

.bastion-chip-count {
  opacity: 0.8;
  font-size: 10px;
}

.bastion-asset-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-right: 2px;
}

.bastion-asset-empty {
  margin: auto 0;
  padding: 24px 14px;
  text-align: center;
  border-radius: 8px;
  border: 1px dashed var(--bp-border);
  background: var(--bp-card);
}

.empty-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--bp-strong);
  margin-bottom: 6px;
}

.empty-desc {
  font-size: 12px;
  line-height: 1.5;
  color: var(--bp-muted);
}

.bastion-asset-card {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--bp-border);
  background: var(--bp-card);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.bastion-asset-card:hover {
  border-color: var(--bp-border-strong);
  background: var(--bp-card-hover);
}

.bastion-asset-card.current {
  border-color: var(--bp-green);
}

.bastion-asset-card.switching {
  border-color: var(--bp-accent);
}

.asset-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.asset-card-identity {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1;
}

.asset-alias {
  font-size: 13px;
  font-weight: 700;
  color: var(--bp-strong);
  white-space: nowrap;
}

.asset-ip {
  font-size: 11px;
  font-family: Consolas, "Courier New", monospace;
  color: var(--bp-muted);
  white-space: nowrap;
}

.asset-state-badge {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 700;
  flex-shrink: 0;
}

.asset-state-badge.current {
  background: #16a34a;
  color: #ffffff;
}

.asset-state-badge.switching {
  background: #2563eb;
  color: #ffffff;
}

.asset-state-badge.opened {
  background: #0d9488;
  color: #ffffff;
}

.asset-pwd-badge {
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid var(--bp-border-strong);
  background: var(--bp-input);
  color: var(--bp-accent);
  font-size: 10px;
  font-weight: 600;
  flex-shrink: 0;
}

.asset-card-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.asset-enter-btn {
  height: 24px;
  padding: 0 8px;
  font-size: 11px;
}

.b-icon-btn {
  width: 24px;
  height: 24px;
  border-radius: 5px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--bp-muted);
  font-size: 12px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.b-icon-btn:hover {
  border-color: var(--bp-border-strong);
  background: var(--bp-input);
  color: var(--bp-strong);
}

.b-icon-btn.danger:hover {
  color: #f87171;
}

.asset-card-bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
}

.asset-fullname {
  font-family: Consolas, "Courier New", monospace;
  color: var(--bp-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.asset-note {
  color: var(--bp-muted);
  flex-shrink: 0;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bastion-terminal-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.terminal-empty-card {
  max-width: 520px;
  width: 100%;
  padding: 24px;
  border-radius: 12px;
  border: 1px solid var(--bp-border);
  background: var(--bp-card);
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.terminal-empty-badge {
  align-self: flex-start;
  padding: 3px 9px;
  border-radius: 6px;
  background: var(--bp-input);
  border: 1px solid var(--bp-border-strong);
  font-size: 11px;
  font-weight: 700;
  color: var(--bp-accent);
}

.terminal-empty-card h2 {
  margin: 0;
  font-size: 17px;
  color: var(--bp-strong);
}

.terminal-flow-steps {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.flow-step {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.step-num {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--bp-accent);
  color: #ffffff;
  font-size: 12px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.flow-step strong {
  display: block;
  font-size: 13px;
  color: var(--bp-strong);
  margin-bottom: 2px;
}

.flow-step p {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--bp-muted);
}

.terminal-empty-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.bastion-terminal-shell {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.bastion-tabs-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--bp-border);
  background: var(--bp-panel);
}

.bastion-tabs-scroll {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  min-width: 0;
  flex: 1;
}

.bastion-tab-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 8px 0 10px;
  border-radius: 6px;
  border: 1px solid var(--bp-border);
  background: var(--bp-card);
  color: var(--bp-muted);
  font-size: 12px;
  cursor: pointer;
  flex-shrink: 0;
  max-width: 220px;
}

.bastion-tab-item:hover {
  border-color: var(--bp-border-strong);
  color: var(--bp-strong);
}

.bastion-tab-item.active {
  border-color: var(--bp-accent);
  background: var(--bp-input);
  color: var(--bp-strong);
  font-weight: 600;
}

.bastion-tab-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--bp-muted);
  flex-shrink: 0;
}

.bastion-tab-dot[data-state='in-asset'] {
  background: #22c55e;
}

.bastion-tab-dot[data-state='gateshell-menu'] {
  background: #14b8a6;
}

.bastion-tab-dot[data-state='switching-asset'],
.bastion-tab-dot[data-state='authenticating'] {
  background: #3b82f6;
}

.bastion-tab-dot[data-state='waiting-sms'] {
  background: #f59e0b;
}

.bastion-tab-dot[data-state='error'],
.bastion-tab-dot[data-state='inactive'] {
  background: #ef4444;
}

.bastion-tab-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bastion-tab-mux {
  padding: 0 4px;
  border-radius: 3px;
  background: var(--bp-panel);
  border: 1px solid var(--bp-border-strong);
  color: var(--bp-accent);
  font-size: 10px;
  font-weight: 600;
}

.bastion-tab-close {
  width: 18px;
  height: 18px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--bp-muted);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.bastion-tab-close:hover {
  background: var(--bp-danger);
  color: #ffffff;
}

.bastion-new-tab-btn {
  flex-shrink: 0;
}

.bastion-terminal-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 12px;
  border-bottom: 1px solid var(--bp-border);
  background: var(--bp-card);
  font-size: 12px;
}

.terminal-bar-left,
.terminal-bar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.terminal-mode-tag {
  padding: 2px 7px;
  border-radius: 5px;
  background: var(--bp-input);
  border: 1px solid var(--bp-border);
  font-size: 11px;
  color: var(--bp-accent);
  font-weight: 600;
}

.terminal-target,
.terminal-session-id {
  font-family: Consolas, "Courier New", monospace;
  color: var(--bp-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.terminal-current-asset {
  font-weight: 700;
  color: #4ade80;
}

.bastion-page[data-theme='light'] .terminal-current-asset {
  color: #15803d;
}

.bastion-terminal-stage {
  position: relative;
  flex: 1;
  min-height: 0;
  background: var(--bp-terminal);
  padding: 6px;
  box-sizing: border-box;
  overflow: hidden;
}

.bastion-upload-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 6px 12px;
  border-bottom: 1px solid var(--bp-border);
  background: var(--bp-panel);
  font-size: 12px;
}

.upload-bar-left,
.upload-bar-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.upload-bar-label {
  color: var(--bp-muted);
  font-size: 11px;
  font-weight: 600;
}

.upload-dir-input {
  width: 170px;
  height: 24px;
  padding: 0 8px;
  border-radius: 5px;
  border: 1px solid var(--bp-border);
  background: var(--bp-input);
  color: var(--bp-strong);
  font-family: Consolas, "Courier New", monospace;
  font-size: 11px;
  outline: none;
}

.upload-dir-input:focus {
  border-color: var(--bp-accent);
}

.upload-quick-pill {
  height: 22px;
  padding: 0 7px;
  border-radius: 4px;
  border: 1px solid var(--bp-border);
  background: var(--bp-card);
  color: var(--bp-muted);
  font-size: 11px;
  cursor: pointer;
}

.upload-quick-pill:hover {
  border-color: var(--bp-border-strong);
  color: var(--bp-strong);
}

.upload-quick-pill.active {
  border-color: var(--bp-accent);
  background: var(--bp-accent);
  color: #ffffff;
}

.upload-backup-check {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--bp-text);
  cursor: pointer;
  margin-left: 2px;
}

.upload-bar-hint {
  font-size: 11px;
  color: var(--bp-muted);
}

.bastion-drop-overlay {
  position: absolute;
  inset: 8px;
  z-index: 25;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 10px;
  border: 2px dashed var(--bp-accent);
  background: var(--bp-panel);
  pointer-events: none;
}

.bastion-tui-mask {
  position: absolute;
  inset: 0;
  z-index: 15;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--bp-panel);
}

.tui-mask-card {
  max-width: 480px;
  width: 100%;
  padding: 22px 24px;
  border-radius: 12px;
  border: 1px solid var(--bp-border-strong);
  background: var(--bp-card);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.22);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.tui-mask-card.warning {
  border-color: var(--bp-danger);
}

.tui-mask-badge {
  align-self: flex-start;
  padding: 3px 9px;
  border-radius: 6px;
  border: 1px solid var(--bp-border-strong);
  background: var(--bp-input);
  color: var(--bp-accent);
  font-size: 11px;
  font-weight: 700;
}

.tui-mask-badge.ready {
  border-color: var(--bp-green);
  color: #4ade80;
}

.bastion-page[data-theme='light'] .tui-mask-badge.ready {
  color: #15803d;
}

.tui-mask-badge.waiting {
  border-color: var(--bp-amber);
  color: #f59e0b;
}

.tui-mask-badge.warning {
  border-color: var(--bp-danger);
  color: #f87171;
}

.bastion-page[data-theme='light'] .tui-mask-badge.warning {
  color: #dc2626;
}

.tui-mask-card h3 {
  margin: 0;
  font-size: 16px;
  color: var(--bp-strong);
}

.tui-mask-desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--bp-muted);
}

.tui-mask-desc .mono {
  font-family: Consolas, "Courier New", monospace;
  color: var(--bp-text);
}

.tui-mask-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 2px;
}

.bastion-drop-card {
  padding: 20px 28px;
  border-radius: 10px;
  border: 1px solid var(--bp-border-strong);
  background: var(--bp-card);
  text-align: center;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.28);
}

.bastion-drop-title {
  font-size: 15px;
  font-weight: 700;
  color: var(--bp-strong);
  margin-bottom: 6px;
}

.bastion-drop-sub {
  font-size: 12px;
  color: var(--bp-text);
  margin-bottom: 4px;
}

.bastion-drop-sub code {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--bp-input);
  border: 1px solid var(--bp-border);
  font-family: Consolas, "Courier New", monospace;
  color: var(--bp-accent);
}

.bastion-drop-tip {
  font-size: 11px;
  color: var(--bp-muted);
}

.bastion-upload-tray {
  position: absolute;
  right: 14px;
  bottom: 14px;
  z-index: 20;
  width: 340px;
  max-width: calc(100% - 28px);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bastion-upload-card {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--bp-border-strong);
  background: var(--bp-panel);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.bastion-upload-card[data-status='completed'] {
  border-color: var(--bp-green);
}

.bastion-upload-card[data-status='error'] {
  border-color: var(--bp-danger);
}

.upload-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.upload-card-name {
  font-size: 12px;
  font-weight: 700;
  color: var(--bp-strong);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.upload-card-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.upload-card-status {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 700;
  background: var(--bp-accent);
  color: #ffffff;
}

.upload-card-status[data-status='queued'] {
  background: var(--bp-amber);
}

.upload-card-status[data-status='completed'] {
  background: var(--bp-green);
}

.upload-card-status[data-status='error'] {
  background: var(--bp-danger);
}

.upload-card-close {
  width: 18px;
  height: 18px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--bp-muted);
  cursor: pointer;
  font-size: 13px;
  line-height: 1;
}

.upload-card-close:hover {
  background: var(--bp-card);
  color: var(--bp-strong);
}

.upload-card-path {
  font-size: 11px;
  font-family: Consolas, "Courier New", monospace;
  color: var(--bp-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.upload-progress-track {
  width: 100%;
  height: 5px;
  border-radius: 999px;
  background: var(--bp-card);
  overflow: hidden;
}

.upload-progress-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--bp-accent);
  transition: width 0.15s ease;
}

.upload-progress-fill[data-status='completed'] {
  background: var(--bp-green);
}

.upload-progress-fill[data-status='error'] {
  background: var(--bp-danger);
}

.upload-card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--bp-muted);
}

.upload-card-foot > span:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.upload-card-foot .mono {
  font-family: Consolas, "Courier New", monospace;
  flex-shrink: 0;
}

.bastion-terminal-host {
  width: 100%;
  height: 100%;
}

.bastion-terminal-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 12px;
  border-top: 1px solid var(--bp-border);
  background: var(--bp-card);
  font-size: 11px;
  color: var(--bp-muted);
}

/* 保活记录面板 */
.bastion-keepalive-panel {
  padding: 10px;
  gap: 10px;
}

.ka-panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--bp-border);
}

.ka-panel-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--bp-strong);
}

.ka-panel-sub {
  font-size: 11px;
  color: var(--bp-muted);
  margin-top: 2px;
}

.ka-panel-head-actions {
  display: flex;
  gap: 5px;
}

.ka-summary-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
}

.ka-summary-card {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--bp-border);
  background: var(--bp-card);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ka-summary-label {
  font-size: 11px;
  color: var(--bp-muted);
}

.ka-summary-val {
  font-size: 15px;
  color: var(--bp-strong);
}

.ka-summary-val.mono {
  font-family: Consolas, "Courier New", monospace;
  font-size: 13px;
}

.ka-empty {
  margin: auto 0;
  padding: 20px 12px;
  text-align: center;
  border-radius: 8px;
  border: 1px dashed var(--bp-border);
  background: var(--bp-card);
  font-size: 12px;
  line-height: 1.5;
  color: var(--bp-muted);
}

.ka-log-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-right: 2px;
}

.ka-log-item {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--bp-border);
  background: var(--bp-card);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ka-log-item[data-status='error'] {
  border-color: var(--bp-danger);
}

.ka-log-top {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ka-status-tag {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 700;
  background: #334155;
  color: #f8fafc;
}

.ka-status-tag[data-status='ok'] {
  background: #16a34a;
}

.ka-status-tag[data-status='info'] {
  background: #2563eb;
}

.ka-status-tag[data-status='error'] {
  background: #dc2626;
}

.ka-source-tag {
  font-size: 10px;
  color: var(--bp-muted);
}

.ka-time {
  margin-left: auto;
  font-family: Consolas, "Courier New", monospace;
  font-size: 11px;
  color: var(--bp-muted);
}

.ka-log-method {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 12px;
  color: var(--bp-strong);
}

.ka-log-location {
  font-size: 11px;
  color: var(--bp-accent);
}

.ka-log-detail {
  font-size: 11px;
  line-height: 1.45;
  color: var(--bp-muted);
}

/* 弹窗（无 backdrop-filter，实色遮罩+高对比实色卡片） */
.b-dialog-overlay {
  position: fixed;
  inset: 0;
  background: rgba(9, 13, 22, 0.72);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1200;
  padding: 20px;
}

.b-mfa-overlay {
  z-index: 1400;
}

.b-dialog {
  width: min(620px, 92vw);
  max-height: 88vh;
  overflow-y: auto;
  padding: 18px 20px;
  border-radius: 12px;
  border: 1px solid var(--bp-border-strong);
  background: var(--bp-panel);
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.b-dialog.small {
  width: min(460px, 92vw);
}

.b-dialog.import-dialog {
  width: min(760px, 92vw);
}

.b-dialog-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.b-dialog-title {
  font-size: 15px;
  font-weight: 700;
  color: var(--bp-strong);
}

.b-dialog-sub {
  font-size: 12px;
  color: var(--bp-muted);
  margin-top: 2px;
}

.b-dialog-close {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  border: 1px solid var(--bp-border);
  background: var(--bp-card);
  color: var(--bp-text);
  font-size: 16px;
  cursor: pointer;
}

.b-form-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 10px;
}

.b-form-grid.three {
  grid-template-columns: repeat(3, 1fr);
}

.b-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12px;
  color: var(--bp-muted);
}

.b-field input,
.b-field textarea {
  padding: 7px 10px;
  border-radius: 7px;
  border: 1px solid var(--bp-border);
  background: var(--bp-input);
  color: var(--bp-strong);
  font-size: 13px;
  outline: none;
  font-family: inherit;
}

.b-field input:focus,
.b-field textarea:focus {
  border-color: var(--bp-accent);
}

.b-inline-field {
  display: flex;
  gap: 8px;
}

.b-inline-field input {
  flex: 1;
}

.b-default-asset-box {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--bp-border);
  background: var(--bp-card);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.b-default-asset-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--bp-strong);
}

.b-totp-preview {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--bp-border);
  background: var(--bp-card);
  font-size: 12px;
}

.b-totp-code {
  font-family: Consolas, "Courier New", monospace;
  font-size: 16px;
  letter-spacing: 2px;
  color: var(--bp-accent);
}

.b-totp-ttl {
  margin-left: auto;
  color: var(--bp-muted);
}

.b-totp-err {
  color: var(--bp-danger);
}

.b-mfa-box {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--bp-border);
  background: var(--bp-card);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.b-mfa-tag {
  align-self: flex-start;
  padding: 2px 8px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 700;
  background: var(--bp-accent);
  color: #ffffff;
}

.b-mfa-tag[data-kind='sms'] {
  background: var(--bp-amber);
}

.b-mfa-prompt {
  font-family: Consolas, "Courier New", monospace;
  font-size: 13px;
  color: var(--bp-strong);
}

.b-mfa-countdown {
  font-size: 12px;
  color: var(--bp-muted);
}

.b-mfa-error {
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--bp-danger);
  background: var(--bp-card);
  color: #f87171;
  font-size: 12px;
  line-height: 1.5;
}

.bastion-page[data-theme='light'] .b-mfa-error {
  background: #fef2f2;
  color: #b91c1c;
}

.b-mfa-status-info {
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--bp-accent);
  background: var(--bp-card);
  color: var(--bp-accent);
  font-size: 12px;
  line-height: 1.5;
}

.b-import-file-bar {
  display: flex;
  align-items: center;
  gap: 12px;
}

.b-import-file-meta {
  font-size: 12px;
  color: var(--bp-muted);
}

.b-import-mode-row {
  display: flex;
  align-items: center;
  gap: 18px;
}

.b-radio {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--bp-strong);
  cursor: pointer;
}

.b-import-bastion-box {
  padding: 12px;
  border-radius: 8px;
  border: 1px solid var(--bp-border);
  background: var(--bp-card);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.b-import-preview {
  border: 1px solid var(--bp-border);
  border-radius: 8px;
  overflow: hidden;
  max-height: 220px;
  display: flex;
  flex-direction: column;
}

.b-import-preview-head,
.b-import-row {
  display: grid;
  grid-template-columns: 110px minmax(200px, 1.4fr) 125px minmax(110px, 1fr);
  gap: 8px;
  padding: 6px 10px;
  font-size: 12px;
}

.b-import-preview-head {
  background: var(--bp-card);
  border-bottom: 1px solid var(--bp-border);
  font-weight: 700;
  color: var(--bp-strong);
}

.b-import-preview-body {
  overflow-y: auto;
  background: var(--bp-input);
}

.b-import-row {
  border-bottom: 1px solid var(--bp-border);
}

.b-import-row .cell {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.b-import-row .strong {
  font-weight: 600;
  color: var(--bp-strong);
}

.b-import-row .mono {
  font-family: Consolas, "Courier New", monospace;
}

.b-import-row .muted {
  color: var(--bp-muted);
}

.b-dialog-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}
</style>
