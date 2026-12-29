<template>
  <div class="ssh-page" :data-theme="themeMode">
    <header class="ssh-header">
      <div>
        <h1>SSH</h1>
        <p>左侧管理连接，顶部终端 tab 支持拖动排序和多排显示；连接为原生 SSH，SSH2 为兼容模式。</p>
      </div>

      <div class="ssh-header-actions">
        <button
          class="ssh-btn ssh-mcp-btn"
          :data-running="mcpStatus.running ? 'true' : 'false'"
          @click="openMcpDialog"
        >
          <span class="ssh-mcp-dot"></span>
          <span>{{ mcpStatus.running ? `MCP :${mcpStatus.port}` : 'MCP 已停止' }}</span>
        </button>
        <button class="ssh-btn" @click="toggleTheme">{{ themeMode === 'dark' ? '浅色' : '深色' }}</button>
        <button class="ssh-btn" @click="loadConnections">刷新</button>
        <button class="ssh-btn" @click="appStore.currentPage = 'bastion'">堡垒机</button>
        <button class="ssh-btn" @click="createCmdTab">新建 CMD</button>
        <button class="ssh-btn primary" @click="handleCreateConnection">新建连接</button>
      </div>
    </header>

    <section
      class="ssh-layout"
      :class="{ 'mcp-panel-collapsed': isMcpPanelCollapsed }"
      :style="!isMcpPanelCollapsed ? { '--ssh-mcp-panel-width': `${mcpPanelWidth}px` } : undefined"
    >
      <aside class="ssh-sidebar">
        <div class="ssh-sidebar-top">
          <div class="ssh-sidebar-headline">
            <div class="ssh-sidebar-headline-row">
              <div class="sidebar-panel-title">分组</div>
              <button
                class="ssh-plain-icon-btn group-add-btn"
                @click="toggleGroupCreator"
                :title="showGroupCreator ? '关闭新建分组' : '新建分组'"
                :aria-label="showGroupCreator ? '关闭新建分组' : '新建分组'"
              >
                {{ showGroupCreator ? '×' : '+' }}
              </button>
            </div>
            <div v-if="showGroupCreator" class="top-create-row">
              <div class="group-create-card">
                <div class="group-create-card-head">
                  <div class="group-create-card-title">新建分组</div>
                  <div class="group-create-card-desc">把服务器和 CMD 收藏整理到同一个区域里。</div>
                </div>
                <div class="ssh-inline-field group-create-form">
                  <input
                    ref="groupCreateInputRef"
                    v-model="newGroupName"
                    class="ssh-group-create-input"
                    type="text"
                    maxlength="30"
                    placeholder="例如：生产 / 测试 / 常用"
                    @keyup.enter="createGroup"
                  />
                  <button class="ssh-btn mini primary" @click="createGroup">创建</button>
                </div>
              </div>
            </div>
          </div>

          <input
            v-model="searchQuery"
            class="ssh-search-input"
            type="text"
            placeholder="搜索名称、主机、用户名"
          />
        </div>

        <div class="ssh-list-shell">
          <div v-if="loading" class="ssh-list-empty">正在加载连接...</div>
          <div v-else-if="filteredConnections.length === 0 && filteredCmdBookmarks.length === 0" class="ssh-list-empty">还没有保存连接。</div>

          <div v-else class="ssh-group-list">
            <div
              v-for="group in groupedConnections"
              :key="group.key"
              class="ssh-group-section"
            >
              <template v-if="editingGroupId !== null && editingGroupId === String(group.id)">
                <div
                  class="ssh-group-header editing"
                  :class="{
                    'ungrouped-group': group.key === '__ungrouped__',
                    'cmd-group': group.itemType === 'cmd'
                  }"
                >
                  <span class="ssh-group-arrow">✎</span>
                  <input
                    v-model="editingGroupName"
                    class="ssh-group-input"
                    type="text"
                    maxlength="30"
                    @keyup.enter="saveGroupRename"
                    @keyup.esc="cancelGroupRename"
                  />
                  <button class="ssh-btn mini" @click.stop="saveGroupRename">保存</button>
                  <button class="ssh-btn mini" @click.stop="cancelGroupRename">取消</button>
                </div>
              </template>
              <template v-else>
                <div
                  class="ssh-group-header"
                  :class="{
                    'ungrouped-group': group.key === '__ungrouped__',
                    'cmd-group': group.itemType === 'cmd'
                  }"
                  :draggable="!group.locked"
                  @click="toggleGroup(group.key)"
                  @dragstart="!group.locked && handleGroupDragStart(group.id)"
                  @dragend="handleDragEnd"
                  @dragover.prevent="true"
                  @drop.prevent="handleGroupHeaderDrop(group)"
                >
                  <span class="ssh-group-arrow">{{ collapsedGroups[group.key] ? '▸' : '▾' }}</span>
                  <span class="ssh-group-name">{{ group.name }}</span>
                  <span class="ssh-group-count">{{ group.items.length }}</span>
                  <button
                    v-if="!group.locked"
                    class="ssh-group-rename"
                    @click.stop="startGroupRename(group)"
                  >
                    重命名
                  </button>
                  <button
                    v-if="!group.locked"
                    class="ssh-group-delete"
                    @click.stop="deleteGroup(group.id)"
                  >
                    ×
                  </button>
                </div>
              </template>

              <div
                v-if="!collapsedGroups[group.key]"
                class="ssh-connection-list compact"
                @dragover.prevent
                @drop.prevent="handleSectionDrop(group)"
              >
                <div
                  v-for="connection in group.items"
                  :key="connection.id"
                  class="ssh-connection-item compact"
                  :class="{
                    active:
                      (group.itemType === 'ssh' && selectedConnectionId === connection.id) ||
                      (group.itemType === 'cmd' && selectedCmdBookmarkId === connection.id)
                  }"
                  :draggable="true"
                  tabindex="0"
                  @click="group.itemType === 'ssh' ? selectConnection(connection.id) : selectCmdBookmark(connection.id)"
                  @dblclick="group.itemType === 'ssh' ? openConnectionEditor(connection) : openCmdBookmark(connection)"
                  @keydown.enter.prevent="group.itemType === 'ssh' ? selectConnection(connection.id) : selectCmdBookmark(connection.id)"
                  @keydown.space.prevent="group.itemType === 'ssh' ? selectConnection(connection.id) : selectCmdBookmark(connection.id)"
                  @dragstart="handleItemDragStart(group.itemType, connection.id, group.key)"
                  @dragend="handleDragEnd"
                  @dragover.prevent
                  @drop.prevent="handleItemDrop(group, connection.id)"
                >
                  <div class="ssh-connection-line">
                    <span
                      v-if="group.itemType === 'ssh' && connection.connectionType === 'bastion'"
                      class="ssh-conn-badge bastion"
                    >堡垒机</span>
                    <span
                      v-else-if="group.itemType === 'ssh' && connection.connectionType === 'bastion-asset'"
                      class="ssh-conn-badge asset"
                    >资产</span>
                    <span class="ssh-connection-name compact">{{ connection.name }}</span>
                    <span class="ssh-connection-target compact">{{ group.itemType === 'ssh' ? formatTarget(connection) : connection.path }}</span>
                    <div class="ssh-connection-actions-inline">
                      <template v-if="group.itemType === 'ssh'">
                        <template v-if="connection.connectionType === 'bastion-asset'">
                          <button
                            class="ssh-inline-action-btn bastion-go-btn"
                            title="复用或启动堡垒机会话并自动进入该资产"
                            @click.stop="connectBastionOrAsset(connection)"
                          >
                            进入
                          </button>
                        </template>
                        <template v-else-if="connection.connectionType === 'bastion'">
                          <button
                            class="ssh-inline-action-btn bastion-go-btn"
                            title="通过 SSH2 交互认证连接堡垒机（自动填密码+TOTP，SMS 弹窗输入）"
                            @click.stop="connectBastionOrAsset(connection)"
                          >
                            登录
                          </button>
                          <button
                            class="ssh-plain-icon-btn ssh-connect-icon-btn"
                            title="原生 SSH 连接堡垒机"
                            aria-label="原生 SSH 连接堡垒机"
                            @click.stop="connectNativeSession(connection)"
                          >
                            <img :src="connectIcon" alt="" />
                          </button>
                        </template>
                        <template v-else>
                          <button
                            class="ssh-plain-icon-btn ssh-connect-icon-btn"
                            title="原生 SSH 连接"
                            aria-label="原生 SSH 连接"
                            @click.stop="connectNativeSession(connection)"
                          >
                            <img :src="connectIcon" alt="" />
                          </button>
                          <button
                            class="ssh-inline-action-btn"
                            title="SSH2 兼容模式，适合代理、上传下载和兼容性兜底"
                            aria-label="SSH2 兼容模式"
                            @click.stop="connectEmbeddedSession(connection)"
                          >
                            SSH2
                          </button>
                        </template>
                      </template>
                      <button
                        v-else
                        class="ssh-plain-icon-btn ssh-connect-icon-btn"
                        title="打开 CMD"
                        aria-label="打开 CMD"
                        @click.stop="openCmdBookmark(connection)"
                      >
                        <img :src="connectIcon" alt="" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <section
          class="ssh-delete-dropzone"
          :data-active="isDeleteDropActive ? 'true' : 'false'"
          @dragover.prevent="handleDeleteDragOver"
          @dragleave.prevent="handleDeleteDragLeave"
          @drop.prevent="handleDeleteDrop"
        >
          <div class="ssh-delete-drop-title">{{ deleteDropTitle }}</div>
          <div class="ssh-delete-drop-text">将分组、SSH 连接或 CMD 收藏拖动到这里删除</div>
        </section>
      </aside>

      <main class="ssh-workspace">
        <div class="ssh-workspace-top">
          <div class="ssh-tabs-bar">
            <div
              class="ssh-tabs"
              @dragover.prevent="handleSessionTabsDragOver"
              @drop.prevent="handleSessionTabsDrop"
            >
              <div v-if="sessionTabs.length === 0" class="ssh-tabs-empty">暂无终端会话</div>

              <button
                v-for="tab in sessionTabs"
                :key="tab.sessionId"
                class="ssh-tab"
                :class="{ active: activeSessionId === tab.sessionId }"
                :data-dragging="draggingSessionId === tab.sessionId ? 'true' : 'false'"
                :data-drop-target="sessionDropTarget.sessionId === tab.sessionId ? sessionDropTarget.position : ''"
                draggable="true"
                @click="setActiveSession(tab.sessionId)"
                @dragstart="handleSessionTabDragStart(tab.sessionId, $event)"
                @dragover.prevent="handleSessionTabDragOver(tab.sessionId, $event)"
                @drop.stop.prevent="handleSessionTabDrop(tab.sessionId)"
                @dragend="handleSessionTabDragEnd"
              >
                <span
                  class="ssh-tab-indicator"
                  :data-connected="tab.status === 'connected' ? 'true' : 'false'"
                  :title="tab.statusLabel"
                ></span>
                <span class="ssh-tab-title">{{ tab.title }}</span>
                <span class="ssh-tab-close" @click.stop="closeSessionTab(tab.sessionId)">×</span>
              </button>
            </div>

            <div class="ssh-terminal-actions">
              <button
                v-if="activeSession?.type === 'cmd'"
                class="ssh-btn mini"
                @click="saveCurrentCmdSession"
              >
                保存 CMD
              </button>
              <template v-if="activeSession?.type === 'ssh' && !activeSession?.isBastion">
                <button
                  class="ssh-btn mini"
                  :disabled="!canUploadToActiveSession"
                  @click="handleSelectAndUploadFiles"
                >
                  上传文件
                </button>
                <button
                  class="ssh-btn mini"
                  :disabled="!canUploadToActiveSession"
                  @click="openDownloadDialog"
                >
                  远程文件
                </button>
              </template>
            </div>
          </div>

          <div v-if="activeSession?.isBastion" class="ssh-bastion-bar">
            <span class="ssh-bastion-state-pill" :data-state="activeSession.bastionState || 'authenticating'">
              {{ formatBastionStateLabel(activeSession) }}
            </span>
            <select
              v-model="quickSwitchAssetId"
              class="ssh-select ssh-bastion-asset-select"
              :disabled="activeBastionAssets.length === 0"
            >
              <option value="">{{ activeBastionAssets.length ? '选择目标资产快速切换...' : '该堡垒机暂无关联资产' }}</option>
              <option
                v-for="asset in activeBastionAssets"
                :key="asset.id"
                :value="asset.id"
              >
                {{ asset.name }} ({{ asset.host || asset.assetName }})
              </option>
            </select>
            <button
              class="ssh-btn mini primary"
              :disabled="!quickSwitchAssetId"
              @click="handleQuickSwitchBastionAsset"
            >
              切换资产
            </button>
            <button
              class="ssh-btn mini"
              title="从当前目标机器 exit 返回 GateShell 列表"
              @click="handleReturnBastionMenu"
            >
              返回菜单
            </button>
            <button
              class="ssh-btn mini"
              title="手动生成并发送当前 TOTP 验证码"
              @click="handleSendManualTotp"
            >
              发送 TOTP
            </button>
          </div>

          <div v-else-if="activeSession?.type === 'ssh'" class="ssh-upload-target-bar">
            <span class="ssh-upload-target-label">上传目录</span>
            <input
              v-model="uploadDirDraft"
              class="ssh-upload-dir-input"
              type="text"
              :placeholder="activeAutoUploadDir || '默认跟随终端当前目录 / 主目录'"
              :disabled="!canUploadToActiveSession"
              @keyup.enter="applyCustomUploadDirectory"
              @blur="applyCustomUploadDirectory"
            />
            <button
              v-if="activeSession?.customUploadDir"
              class="ssh-btn mini"
              :disabled="!canUploadToActiveSession"
              @click="resetToFollowTerminalCwd"
            >
              跟随终端
            </button>
            <span v-else class="ssh-upload-follow-badge">
              跟随终端: {{ activeAutoUploadDir || '~' }}
            </span>
            <label
              class="ssh-upload-overwrite-toggle"
              title="勾选后上传遇到同名文件将直接覆盖，适合替换升级；取消勾选则自动重命名"
            >
              <input
                v-model="uploadOverwrite"
                type="checkbox"
                @change="persistUploadOverwrite"
              />
              <span>覆盖同名</span>
            </label>
          </div>
        </div>

        <div
          ref="terminalStageRef"
          class="ssh-terminal-stage"
          @dragenter="handleTerminalDragEnter"
          @dragover="handleTerminalDragOver"
          @dragleave="handleTerminalDragLeave"
          @drop="handleTerminalFileDrop"
        >
          <div v-if="sessionTabs.length === 0" class="ssh-terminal-empty">
            <div class="ssh-terminal-empty-title">没有正在运行的终端</div>
            <div class="ssh-terminal-empty-text">从左侧选择连接后点击“连接”即可打开一个终端 tab。</div>
          </div>

          <div
            v-for="tab in sessionTabs"
            v-show="activeSessionId === tab.sessionId"
            :key="`${tab.sessionId}-pane`"
            class="ssh-terminal-pane"
          >
            <div :ref="(el) => setTerminalHostRef(tab.sessionId, el)" class="ssh-terminal-host"></div>
          </div>

          <div
            v-if="isTerminalDropActive"
            class="ssh-terminal-dropzone"
            :data-enabled="canUploadToActiveSession ? 'true' : 'false'"
          >
            <div class="ssh-terminal-drop-title">
              {{ canUploadToActiveSession ? '释放以上传文件' : '当前会话不支持拖动上传' }}
            </div>
            <div class="ssh-terminal-drop-text">
              {{ canUploadToActiveSession ? `文件将上传到 ${activeEffectiveUploadDir || '远程主目录'}（${uploadOverwrite ? '同名直接覆盖' : '同名自动重命名'}）` : '请先连接一个 SSH2 会话（点击连接右侧 SSH2 按钮）' }}
            </div>
          </div>

          <div v-if="activeUploadItems.length > 0" class="ssh-upload-panel">
            <div
              v-for="item in activeUploadItems"
              :key="item.id"
              class="ssh-upload-item"
              :data-status="item.status"
            >
              <div class="ssh-upload-topline">
                <span class="ssh-upload-direction" :data-direction="item.direction">{{ item.directionLabel }}</span>
                <span class="ssh-upload-name" :title="item.fileName">{{ item.fileName }}</span>
                <span class="ssh-upload-percent">{{ item.progressText }}</span>
              </div>
              <div class="ssh-upload-track">
                <div class="ssh-upload-bar" :style="{ width: `${item.progress}%` }"></div>
              </div>
              <div class="ssh-upload-meta" :title="item.detailText">{{ item.detailText }}</div>
            </div>
          </div>
        </div>

        <div class="ssh-status-bar">
          <span>{{ activeSessionStatusText }}</span>
          <span v-if="activeSession">{{ activeSession.target }}</span>
        </div>
      </main>

      <aside
        class="ssh-mcp-exec-panel"
        :class="{ collapsed: isMcpPanelCollapsed }"
      >
        <button
          v-if="isMcpPanelCollapsed"
          class="ssh-mcp-rail-btn"
          title="展开 MCP 命令与执行结果侧边窗"
          @click="toggleMcpExecPanel"
        >
          <span class="ssh-mcp-rail-arrow">‹</span>
          <span
            class="ssh-mcp-rail-dot"
            :data-active="hasRunningMcpExec ? 'true' : 'false'"
          ></span>
          <span class="ssh-mcp-rail-label">MCP 执行</span>
          <span v-if="mcpExecLogs.length > 0" class="ssh-mcp-rail-count">{{ mcpExecLogs.length }}</span>
        </button>

        <template v-else>
          <div
            class="ssh-mcp-resize-handle"
            title="左右拖动调整侧边窗宽度"
            @pointerdown="startMcpPanelResize"
          ></div>
          <div class="ssh-mcp-exec-head">
            <div class="ssh-mcp-exec-title-group">
              <span class="ssh-mcp-exec-title">MCP 命令与结果</span>
              <span class="ssh-mcp-exec-count">{{ mcpExecLogs.length }}</span>
            </div>
            <div class="ssh-mcp-exec-actions">
              <button
                class="ssh-btn mini"
                :disabled="mcpExecLogs.length === 0"
                @click="handleClearMcpExecLogs"
              >
                清空
              </button>
              <button
                class="ssh-btn mini"
                title="折叠侧边窗口"
                @click="toggleMcpExecPanel"
              >
                收起 ›
              </button>
            </div>
          </div>

          <div v-if="appStore.mcpLiveActivity" class="ssh-mcp-inline-activity">
            <span class="ssh-mcp-activity-tag">进行中</span>
            <span class="ssh-mcp-activity-text" :title="appStore.mcpLiveActivity.summary">{{ appStore.mcpLiveActivity.summary }}</span>
          </div>

          <div v-if="mcpExecLogs.length === 0" class="ssh-mcp-exec-empty">
            <div class="ssh-mcp-exec-empty-title">暂无 MCP 执行记录</div>
            <div class="ssh-mcp-exec-empty-desc">
              Agent 通过 MCP 执行的服务器命令与传输结果会独立显示在此侧边窗，不会干扰中间的交互终端。
            </div>
          </div>

          <div v-else ref="mcpExecListRef" class="ssh-mcp-exec-list">
            <div
              v-for="item in mcpExecLogs"
              :key="item.id"
              class="ssh-mcp-exec-card"
              :data-status="item.status"
            >
              <div class="ssh-mcp-card-top" @click="toggleMcpLogItemFold(item.id)">
                <span class="ssh-mcp-card-status" :data-status="item.status">
                  {{ getMcpLogStatusLabel(item) }}
                </span>
                <span class="ssh-mcp-card-target" :title="item.target">{{ item.target || 'SSH' }}</span>
                <span v-if="item.durationMs !== null && item.durationMs !== undefined" class="ssh-mcp-card-duration">
                  {{ formatMcpDuration(item.durationMs) }}
                </span>
                <span class="ssh-mcp-card-fold">{{ foldedMcpLogIds[item.id] ? '▸' : '▾' }}</span>
              </div>

              <div class="ssh-mcp-card-cmd-row">
                <code class="ssh-mcp-card-cmd" :title="item.command || item.title">
                  <span v-if="item.cwd" class="ssh-mcp-card-cwd">[{{ item.cwd }}] </span>$ {{ item.command || item.title }}
                </code>
                <button
                  class="ssh-btn mini ssh-mcp-copy-btn"
                  title="复制命令与执行结果"
                  @click.stop="copyMcpExecItem(item)"
                >
                  复制
                </button>
              </div>

              <pre
                v-if="!foldedMcpLogIds[item.id]"
                class="ssh-mcp-card-output"
              >{{ item.output ? stripMcpOutputAnsi(item.output) : (item.status === 'running' ? '正在执行并等待返回...' : '(无输出内容)') }}</pre>
            </div>
          </div>
        </template>
      </aside>
    </section>

    <div
      v-if="showSaveCmdDialog"
      class="ssh-dialog-overlay"
      @pointerdown.self="armOverlayClose('saveCmd')"
      @pointerup.self="handleOverlayPointerUp('saveCmd', closeSaveCmdDialog)"
    >
      <div class="ssh-dialog small">
        <div class="ssh-dialog-head">
          <div>
            <div class="editor-title">{{ cmdBookmarkDraft.id ? '编辑 CMD' : '保存 CMD' }}</div>
            <div class="editor-target">{{ cmdBookmarkDraft.path }}</div>
          </div>
          <button class="ssh-dialog-close" @click="closeSaveCmdDialog">×</button>
        </div>

        <label class="ssh-field">
          <span>CMD 名称</span>
          <input v-model="cmdBookmarkDraft.name" type="text" placeholder="例如：工作目录" />
        </label>

        <label class="ssh-field">
          <span>CMD 路径</span>
          <input v-model="cmdBookmarkDraft.path" type="text" placeholder="例如：C:\Users\Administrator" />
        </label>

        <div class="ssh-editor-actions">
          <button class="ssh-btn primary" @click="saveCmdBookmark">保存</button>
          <button class="ssh-btn" @click="closeSaveCmdDialog">取消</button>
        </div>
      </div>
    </div>

    <div
      v-if="showDownloadDialog"
      class="ssh-dialog-overlay"
      @pointerdown.self="armOverlayClose('download')"
      @pointerup.self="handleOverlayPointerUp('download', closeDownloadDialog)"
    >
      <div class="ssh-dialog ssh-download-dialog">
        <div class="ssh-dialog-head">
          <div>
            <div class="editor-title">服务器文件管理</div>
            <div class="editor-target">{{ activeSession?.target || '当前 SSH 会话' }}</div>
          </div>
          <button class="ssh-dialog-close" @click="closeDownloadDialog">×</button>
        </div>

        <div class="ssh-download-toolbar">
          <label class="ssh-field ssh-download-path-field">
            <span>当前目录</span>
            <input
              :value="downloadDraft.currentPath || '加载中...'"
              type="text"
              readonly
            />
          </label>
          <div class="ssh-download-toolbar-actions">
            <button class="ssh-btn mini" :disabled="!downloadDraft.parentPath || downloadDraft.loading" @click="navigateDownloadParent">上一级</button>
            <button class="ssh-btn mini" :disabled="downloadDraft.loading" @click="refreshDownloadDirectory()">刷新</button>
            <button class="ssh-btn mini" :disabled="!downloadDraft.currentPath || downloadDraft.loading" @click="useDownloadDirAsUploadTarget">设为上传目录</button>
            <button class="ssh-btn mini primary" :disabled="!downloadDraft.currentPath || downloadDraft.loading" @click="uploadFilesToCurrentBrowseDir">上传到此目录</button>
          </div>
        </div>

        <div class="ssh-download-tip">单击文件立即下载到本地，单击文件夹进入该目录；也可将当前目录设为拖拽上传目标目录。</div>

        <div v-if="downloadDraft.loading" class="ssh-download-empty">正在加载服务器文件...</div>
        <div v-else-if="downloadDialogEntries.length === 0" class="ssh-download-empty">当前目录没有可显示的文件。</div>
        <div v-else class="ssh-download-list">
          <button
            v-for="entry in downloadDialogEntries"
            :key="entry.path"
            class="ssh-download-entry"
            :data-kind="entry.isDirectory ? 'directory' : 'file'"
            @click="handleDownloadEntry(entry)"
          >
            <span class="ssh-download-entry-icon">{{ entry.isDirectory ? 'DIR' : 'FILE' }}</span>
            <span class="ssh-download-entry-name" :title="entry.name">{{ entry.name }}</span>
            <span class="ssh-download-entry-size">{{ entry.sizeText }}</span>
            <span class="ssh-download-entry-time">{{ entry.timeText }}</span>
          </button>
        </div>

        <div class="ssh-editor-actions">
          <button class="ssh-btn" @click="closeDownloadDialog">取消</button>
        </div>
      </div>
    </div>

    <div
      v-if="showEditorDialog"
      class="ssh-dialog-overlay"
      @pointerdown.self="armOverlayClose('editor')"
      @pointerup.self="handleOverlayPointerUp('editor', closeConnectionEditor)"
    >
      <div class="ssh-dialog">
        <div class="ssh-dialog-head">
          <div>
            <div class="editor-title">{{ editingConnectionId ? '编辑连接' : '新建连接' }}</div>
            <div class="editor-target">{{ formatTarget(editorDraft, true) }}</div>
          </div>
          <button class="ssh-dialog-close" @click="closeConnectionEditor">×</button>
        </div>

        <div class="ssh-conn-type-switch">
          <button
            type="button"
            class="ssh-type-pill"
            :class="{ active: editorDraft.connectionType === 'direct' }"
            @click="editorDraft.connectionType = 'direct'"
          >
            普通直连
          </button>
          <button
            type="button"
            class="ssh-type-pill"
            :class="{ active: editorDraft.connectionType === 'bastion' }"
            @click="editorDraft.connectionType = 'bastion'"
          >
            堡垒机 (GateShell)
          </button>
          <button
            type="button"
            class="ssh-type-pill"
            :class="{ active: editorDraft.connectionType === 'bastion-asset' }"
            @click="editorDraft.connectionType = 'bastion-asset'"
          >
            堡垒机资产
          </button>
        </div>

        <div class="ssh-form-grid">
          <label class="ssh-field">
            <span>名称</span>
            <input v-model="editorDraft.name" type="text" placeholder="例如：生产/应用01 或 生产 - 应用01" />
          </label>

          <label class="ssh-field">
            <span>所属分组</span>
            <select v-model="editorDraft.groupId" class="ssh-select">
              <option value="">未分组</option>
              <option v-for="group in groups" :key="group.id" :value="group.id">{{ group.name }}</option>
            </select>
          </label>

          <label class="ssh-field">
            <span>{{ editorDraft.connectionType === 'bastion-asset' ? '资产 IP / 标识' : '主机' }}</span>
            <input
              v-model="editorDraft.host"
              type="text"
              :placeholder="editorDraft.connectionType === 'bastion-asset' ? '192.198.231.68（可选标识）' : '10.0.0.8 / host.example.com'"
            />
          </label>

          <label class="ssh-field">
            <span>用户</span>
            <input v-model="editorDraft.username" type="text" placeholder="为空时使用系统用户名" />
          </label>

          <label class="ssh-field">
            <span>端口</span>
            <input v-model.number="editorDraft.port" type="number" min="1" max="65535" placeholder="22" />
          </label>
        </div>

        <template v-if="editorDraft.connectionType === 'bastion-asset'">
          <div class="ssh-form-grid">
            <label class="ssh-field">
              <span>所属堡垒机</span>
              <select v-model="editorDraft.bastionId" class="ssh-select">
                <option value="">请选择所属堡垒机</option>
                <option v-for="b in bastionConnections" :key="b.id" :value="b.id">
                  {{ b.name }} ({{ formatTarget(b) }})
                </option>
              </select>
            </label>

            <label class="ssh-field">
              <span>GateShell 完整资产名 (asset_name)</span>
              <input v-model="editorDraft.assetName" type="text" placeholder="例如：V_CU_JF_SQZC_CA_I_ZETA_OTH_1" />
            </label>
          </div>
        </template>

        <template v-if="editorDraft.connectionType === 'bastion'">
          <div class="ssh-bastion-config-box">
            <div class="ssh-bastion-config-title">堡垒机 MFA 与默认资产凭据</div>
            <div class="ssh-field">
              <span>TOTP 密钥（支持 Base32 / Base64 / otpauth:// 链接）</span>
              <div class="ssh-inline-field">
                <input
                  v-model="editorDraft.totpSecret"
                  :type="showEditorTotpSecret ? 'text' : 'password'"
                  autocomplete="off"
                  placeholder="填写身份验证器导出的 Base32 密钥或 otpauth:// URI"
                />
                <button
                  type="button"
                  class="ssh-btn mini"
                  :disabled="!editorDraft.totpSecret"
                  @click="showEditorTotpSecret = !showEditorTotpSecret"
                >
                  {{ showEditorTotpSecret ? '隐藏' : '显示' }}
                </button>
              </div>
            </div>

            <div v-if="totpPreview.code || totpPreview.error" class="ssh-totp-preview-bar">
              <template v-if="totpPreview.code">
                <span class="ssh-totp-preview-label">当前动态码核对：</span>
                <strong class="ssh-totp-preview-code">{{ totpPreview.code }}</strong>
                <span class="ssh-totp-preview-ttl">剩余 {{ totpPreview.remainingSeconds }}s</span>
              </template>
              <span v-else class="ssh-totp-preview-error">{{ totpPreview.error }}</span>
            </div>

            <div class="ssh-form-grid">
              <label class="ssh-field">
                <span>TOTP 编码</span>
                <select v-model="editorDraft.totpConfig.encoding" class="ssh-select">
                  <option value="base32">Base32（标准）</option>
                  <option value="base64">Base64</option>
                  <option value="raw">Raw</option>
                  <option value="auto">自动识别</option>
                </select>
              </label>

              <label class="ssh-field">
                <span>TOTP 算法</span>
                <select v-model="editorDraft.totpConfig.algorithm" class="ssh-select">
                  <option value="sha1">SHA1（标准）</option>
                  <option value="sha256">SHA256</option>
                  <option value="sha512">SHA512</option>
                </select>
              </label>

              <label class="ssh-field">
                <span>最小剩余有效期（秒）</span>
                <input v-model.number="editorDraft.totpConfig.minValidity" type="number" min="0" max="25" placeholder="10" />
              </label>
            </div>

            <div class="ssh-field">
              <span>目标资产默认密码（堡垒机未托管目标密码时自动填入）</span>
              <div class="ssh-inline-field">
                <input
                  v-model="editorDraft.assetPassword"
                  :type="showEditorAssetPassword ? 'text' : 'password'"
                  autocomplete="off"
                  placeholder="可选；下属资产单独填写密码时优先用资产自己的密码"
                />
                <button
                  type="button"
                  class="ssh-btn mini"
                  :disabled="!editorDraft.assetPassword"
                  @click="showEditorAssetPassword = !showEditorAssetPassword"
                >
                  {{ showEditorAssetPassword ? '隐藏' : '显示' }}
                </button>
              </div>
            </div>
          </div>
        </template>

        <label v-if="editorDraft.connectionType === 'direct'" class="ssh-field">
          <span>私钥路径</span>
          <div class="ssh-inline-field">
            <input v-model="editorDraft.privateKeyPath" type="text" placeholder="C:\Users\me\.ssh\id_ed25519" />
            <button class="ssh-btn mini" @click="handlePickPrivateKey">选择</button>
          </div>
        </label>

        <div class="ssh-field">
          <span>登录密码</span>
          <div class="ssh-inline-field">
            <input
              v-model="editorDraft.password"
              :type="showEditorPassword ? 'text' : 'password'"
              autocomplete="current-password"
              placeholder="可留空；与私钥二选一，同时填写时优先使用私钥"
            />
            <div class="ssh-inline-field-actions">
              <button
                type="button"
                class="ssh-btn mini"
                :disabled="!editorDraft.password"
                @click="toggleEditorPasswordVisibility"
              >
                {{ showEditorPassword ? '隐藏' : '显示' }}
              </button>
              <button
                type="button"
                class="ssh-btn mini"
                :disabled="!editorDraft.password"
                @click="copyEditorPassword"
              >
                复制
              </button>
            </div>
          </div>
        </div>

        <div class="ssh-form-grid auth-grid" v-if="editorDraft.connectionType !== 'bastion-asset'">
          <label class="ssh-field">
            <span>代理类型</span>
            <select v-model="editorDraft.proxyType" class="ssh-select">
              <option value="none">不使用代理</option>
              <option value="socks5">SOCKS5</option>
            </select>
          </label>

          <label v-if="editorDraft.proxyType === 'socks5'" class="ssh-field">
            <span>代理主机</span>
            <input v-model="editorDraft.proxyHost" type="text" placeholder="例如：127.0.0.1" />
          </label>

          <label v-if="editorDraft.proxyType === 'socks5'" class="ssh-field">
            <span>代理端口</span>
            <input v-model.number="editorDraft.proxyPort" type="number" min="1" max="65535" placeholder="1080" />
          </label>

          <label v-if="editorDraft.proxyType === 'socks5'" class="ssh-field">
            <span>代理用户名</span>
            <input v-model="editorDraft.proxyUsername" type="text" placeholder="没有可留空" />
          </label>
        </div>

        <label v-if="editorDraft.connectionType === 'direct'" class="ssh-field">
          <span>登录后命令</span>
          <textarea v-model="editorDraft.remoteCommand" rows="2" placeholder="例如：tmux attach || tmux"></textarea>
        </label>

        <label class="ssh-field">
          <span>备注</span>
          <textarea v-model="editorDraft.note" rows="2" placeholder="例如：线上环境，只读排查"></textarea>
        </label>

        <div class="ssh-editor-actions">
          <button class="ssh-btn primary" @click="handleSaveConnection">保存</button>
          <template v-if="editorDraft.connectionType === 'bastion-asset'">
            <button class="ssh-btn" @click="handleSaveAndConnectEmbedded">保存并进入资产</button>
          </template>
          <template v-else-if="editorDraft.connectionType === 'bastion'">
            <button class="ssh-btn" @click="handleSaveAndConnectEmbedded">保存并登录堡垒机</button>
            <button class="ssh-btn" @click="handleSaveAndConnect">保存并原生登录</button>
          </template>
          <template v-else>
            <button class="ssh-btn" @click="handleSaveAndConnect">保存并连接</button>
            <button class="ssh-btn" @click="handleSaveAndConnectEmbedded">保存并 SSH2 连接</button>
          </template>
          <button class="ssh-btn" @click="closeConnectionEditor">取消</button>
        </div>
      </div>
    </div>

    <div
      v-if="showMcpDialog"
      class="ssh-dialog-overlay"
      @pointerdown.self="armOverlayClose('mcp')"
      @pointerup.self="handleOverlayPointerUp('mcp', closeMcpDialog)"
    >
      <div class="ssh-dialog ssh-mcp-dialog">
        <div class="ssh-dialog-head">
          <div>
            <div class="editor-title">TodoX 本地 MCP 服务（SSH 模块）</div>
            <div class="editor-target">外部 LLM Agent 可通过本地 MCP 驱动 TodoX 新建连接、操作终端和定向上传替换文件</div>
          </div>
          <button class="ssh-dialog-close" @click="closeMcpDialog">×</button>
        </div>

        <div class="ssh-mcp-status-card">
          <div class="ssh-mcp-status-row">
            <div class="ssh-mcp-status-badge" :data-running="mcpStatus.running ? 'true' : 'false'">
              <span class="ssh-mcp-dot"></span>
              <span>{{ mcpStatus.running ? '运行中' : '已停止' }}</span>
            </div>
            <span class="ssh-mcp-meta">工具数: {{ mcpStatus.toolCount || 12 }} · 累计调用: {{ mcpStatus.totalCalls || 0 }}</span>
          </div>

          <div class="ssh-mcp-port-row">
            <label class="ssh-field ssh-mcp-port-field">
              <span>监听地址（仅限本机访问）</span>
              <input :value="mcpStatus.host || '127.0.0.1'" type="text" readonly />
            </label>
            <label class="ssh-field ssh-mcp-port-field">
              <span>端口</span>
              <input v-model.number="mcpPortDraft" type="number" min="1024" max="65535" />
            </label>
            <div class="ssh-mcp-port-actions">
              <button class="ssh-btn mini" :disabled="mcpSaving" @click="handleSaveMcpPort">保存端口</button>
              <button
                class="ssh-btn mini"
                :class="{ primary: !mcpStatus.running }"
                :disabled="mcpSaving"
                @click="handleToggleMcpServer"
              >
                {{ mcpStatus.running ? '停止服务' : '启动服务' }}
              </button>
            </div>
          </div>

          <div v-if="mcpStatus.lastError" class="ssh-mcp-error">
            启动异常：{{ mcpStatus.lastError }}
          </div>
          <div v-if="mcpStatus.lastActivity" class="ssh-mcp-last-call">
            最近调用：{{ mcpStatus.lastActivity.summary }}（{{ mcpStatus.lastActivity.toolName }}）
          </div>
        </div>

        <div class="ssh-mcp-config-block">
          <div class="ssh-mcp-config-head">
            <span>方式一：Streamable HTTP 配置（推荐，支持 Cursor / Claude Code / Antigravity 等）</span>
            <div class="ssh-mcp-config-btns">
              <button class="ssh-btn mini" @click="copyMcpUrl">复制 URL</button>
              <button class="ssh-btn mini primary" @click="copyMcpHttpConfig">复制 JSON</button>
            </div>
          </div>
          <pre class="ssh-mcp-code">{{ mcpHttpConfigJson }}</pre>
        </div>

        <div class="ssh-mcp-config-block">
          <div class="ssh-mcp-config-head">
            <span>方式二：Stdio 桥接配置（兼容仅支持 command/args 的客户端）</span>
            <div class="ssh-mcp-config-btns">
              <button class="ssh-btn mini primary" @click="copyMcpStdioConfig">复制 JSON</button>
            </div>
          </div>
          <pre class="ssh-mcp-code">{{ mcpStdioConfigJson }}</pre>
        </div>

        <div class="ssh-editor-actions">
          <button class="ssh-btn" @click="closeMcpDialog">关闭</button>
        </div>
      </div>
    </div>

    <div
      v-if="mfaDialog.visible"
      class="ssh-dialog-overlay ssh-mfa-overlay"
    >
      <div class="ssh-dialog small ssh-mfa-dialog">
        <div class="ssh-dialog-head">
          <div>
            <div class="editor-title">{{ mfaDialogTitle }}</div>
            <div class="editor-target">{{ mfaDialog.title }}</div>
          </div>
          <button class="ssh-dialog-close" @click="cancelMfaDialog">×</button>
        </div>

        <div class="ssh-mfa-prompt-box">
          <span class="ssh-mfa-kind-tag" :data-kind="mfaDialog.kind">{{ mfaDialogKindTag }}</span>
          <div class="ssh-mfa-prompt-text">{{ mfaDialog.prompt }}</div>
          <div v-if="mfaRemainingSeconds > 0" class="ssh-mfa-countdown">
            请在 {{ mfaRemainingSeconds }} 秒内完成输入，认证成功后将复用当前 GateShell 会话。
          </div>
        </div>

        <label class="ssh-field">
          <span>{{ mfaDialog.kind === 'password' ? '密码' : '验证码' }}</span>
          <input
            ref="mfaInputRef"
            v-model="mfaDialog.code"
            :type="mfaDialog.kind === 'password' ? 'password' : 'text'"
            autocomplete="one-time-code"
            :placeholder="mfaDialog.kind === 'sms' ? '输入收到的 6 位短信验证码' : '请输入验证码'"
            @keyup.enter="submitMfaDialog"
          />
        </label>

        <div class="ssh-editor-actions">
          <button class="ssh-btn primary" @click="submitMfaDialog">提交验证</button>
          <button class="ssh-btn" @click="cancelMfaDialog">取消</button>
        </div>
      </div>
    </div>

    <div
      v-if="showImportDialog"
      class="ssh-dialog-overlay"
      @pointerdown.self="armOverlayClose('importAssets')"
      @pointerup.self="handleOverlayPointerUp('importAssets', closeImportAssetsDialog)"
    >
      <div class="ssh-dialog ssh-import-dialog">
        <div class="ssh-dialog-head">
          <div>
            <div class="editor-title">导入堡垒机资产清单 (hosts.tsv)</div>
            <div class="editor-target">兼容 SHCA config/hosts.tsv（列：alias / asset_name / host / port / user / note）</div>
          </div>
          <button class="ssh-dialog-close" @click="closeImportAssetsDialog">×</button>
        </div>

        <div class="ssh-import-file-bar">
          <button class="ssh-btn primary" @click="handlePickHostsTsvFile">选择 hosts.tsv 文件</button>
          <span class="ssh-import-file-meta">
            {{ importDraft.fileName ? `${importDraft.fileName}（已解析 ${importDraft.assets.length} 台资产）` : '尚未选择文件' }}
          </span>
        </div>

        <div class="ssh-import-section">
          <div class="ssh-import-mode-row">
            <label class="ssh-radio-label">
              <input v-model="importDraft.createBastion" type="radio" :value="false" />
              <span>关联已有堡垒机</span>
            </label>
            <label class="ssh-radio-label">
              <input v-model="importDraft.createBastion" type="radio" :value="true" />
              <span>同时新建堡垒机</span>
            </label>
          </div>

          <div v-if="!importDraft.createBastion" class="ssh-form-grid">
            <label class="ssh-field">
              <span>选择堡垒机</span>
              <select v-model="importDraft.bastionId" class="ssh-select">
                <option value="">请选择已有堡垒机</option>
                <option v-for="b in bastionConnections" :key="b.id" :value="b.id">
                  {{ b.name }} ({{ formatTarget(b) }})
                </option>
              </select>
            </label>

            <label class="ssh-field">
              <span>导入到分组（可填新分组名）</span>
              <input v-model="importDraft.groupName" type="text" placeholder="例如：SHCA" />
            </label>
          </div>

          <div v-else class="ssh-bastion-config-box">
            <div class="ssh-form-grid">
              <label class="ssh-field">
                <span>堡垒机名称</span>
                <input v-model="importDraft.newBastion.name" type="text" placeholder="例如：SHCA 堡垒机" />
              </label>
              <label class="ssh-field">
                <span>导入到分组</span>
                <input v-model="importDraft.groupName" type="text" placeholder="例如：SHCA" />
              </label>
              <label class="ssh-field">
                <span>堡垒机主机</span>
                <input v-model="importDraft.newBastion.host" type="text" placeholder="例如：169.98.160.211" />
              </label>
              <label class="ssh-field">
                <span>端口</span>
                <input v-model.number="importDraft.newBastion.port" type="number" min="1" max="65535" placeholder="60022" />
              </label>
              <label class="ssh-field">
                <span>用户名</span>
                <input v-model="importDraft.newBastion.username" type="text" placeholder="堡垒机账号" />
              </label>
              <label class="ssh-field">
                <span>堡垒机密码</span>
                <input v-model="importDraft.newBastion.password" type="password" placeholder="堡垒机登录密码" />
              </label>
            </div>
            <div class="ssh-form-grid">
              <label class="ssh-field">
                <span>TOTP 密钥 (Base32)</span>
                <input v-model="importDraft.newBastion.totpSecret" type="password" placeholder="Base32 密钥或 otpauth://" />
              </label>
              <label class="ssh-field">
                <span>目标资产默认密码</span>
                <input v-model="importDraft.newBastion.assetPassword" type="password" placeholder="可选，未托管时自动填入" />
              </label>
            </div>
          </div>
        </div>

        <div v-if="importDraft.assets.length > 0" class="ssh-import-preview-wrap">
          <div class="ssh-import-preview-head">
            <span>别名</span>
            <span>资产名 (asset_name)</span>
            <span>IP</span>
            <span>备注</span>
          </div>
          <div class="ssh-import-preview-list">
            <div
              v-for="(item, idx) in importDraft.assets"
              :key="`${item.assetName}-${idx}`"
              class="ssh-import-preview-row"
            >
              <span class="ssh-import-cell strong">{{ item.alias }}</span>
              <span class="ssh-import-cell mono" :title="item.assetName">{{ item.assetName }}</span>
              <span class="ssh-import-cell mono">{{ item.host }}</span>
              <span class="ssh-import-cell muted" :title="item.note">{{ item.note || '-' }}</span>
            </div>
          </div>
        </div>

        <div class="ssh-editor-actions">
          <button
            class="ssh-btn primary"
            :disabled="importDraft.importing || importDraft.assets.length === 0"
            @click="handleConfirmImportAssets"
          >
            {{ importDraft.importing ? '正在导入...' : `导入 ${importDraft.assets.length} 台资产` }}
          </button>
          <button class="ssh-btn" @click="closeImportAssetsDialog">取消</button>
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
import connectIcon from '../icon/connect.svg'
import { useAppStore } from '../stores/app'
import { generateId } from '../utils/tools'

const appStore = useAppStore()
const electronAPI = window.electronAPI

const connections = ref([])
const loading = ref(false)
const searchQuery = ref('')
const selectedConnectionId = ref('')
const selectedCmdBookmarkId = ref('')
const draft = ref(createDraft())
const themeMode = ref(localStorage.getItem('ssh-theme-mode') || 'dark')
const groups = ref([])
const connectionGroupMap = ref({})
const connectionOrderMap = ref({})
const collapsedGroups = ref({})
const newGroupName = ref('')
const showGroupCreator = ref(false)
const groupCreateInputRef = ref(null)
const draggingGroupId = ref('')
const draggingItem = ref(null)
const isDeleteDropActive = ref(false)
const editingGroupId = ref(null)
const editingGroupName = ref('')
const cmdBookmarks = ref([])
const showEditorDialog = ref(false)
const editingConnectionId = ref('')
const editorDraft = ref(createDraft())
const showEditorPassword = ref(false)
const showEditorTotpSecret = ref(false)
const showEditorAssetPassword = ref(false)
const totpPreview = ref({
  code: '',
  remainingSeconds: 0,
  error: ''
})
const quickSwitchAssetId = ref('')
const mfaInputRef = ref(null)
const mfaDialog = ref({
  visible: false,
  challengeId: '',
  sessionId: '',
  kind: 'sms',
  prompt: '',
  title: '',
  code: '',
  expiresAt: 0
})
const mfaNowMs = ref(Date.now())
let mfaCountdownTimer = null
let totpPreviewTimer = null
const showImportDialog = ref(false)
const importDraft = ref(createImportDraft())
const showSaveCmdDialog = ref(false)
const cmdBookmarkDraft = ref({
  id: '',
  name: '',
  path: ''
})
const showDownloadDialog = ref(false)
const downloadDraft = ref({
  currentPath: '',
  parentPath: '',
  loading: false,
  entries: []
})
const overlayCloseArmed = ref({
  saveCmd: false,
  download: false,
  editor: false,
  mcp: false,
  importAssets: false
})

const showMcpDialog = ref(false)
const mcpSaving = ref(false)
const mcpPortDraft = ref(18924)
const mcpStatus = ref({
  running: false,
  enabled: true,
  host: '127.0.0.1',
  port: 18924,
  httpUrl: 'http://127.0.0.1:18924/mcp',
  sseUrl: 'http://127.0.0.1:18924/sse',
  stdioScriptPath: '',
  lastError: '',
  lastActivity: null,
  totalCalls: 0,
  toolCount: 12
})
const uploadDirDraft = ref('')
const uploadOverwrite = ref(localStorage.getItem('ssh-upload-overwrite') !== 'false')
const mcpExecLogs = ref([])
const isMcpPanelCollapsed = ref(localStorage.getItem('ssh-mcp-panel-collapsed') !== 'false')
const mcpPanelWidth = ref(Math.min(780, Math.max(380, Number(localStorage.getItem('ssh-mcp-panel-width')) || 480)))
const foldedMcpLogIds = ref({})
const mcpExecListRef = ref(null)
let userManuallyCollapsedMcpPanel = false
let mcpExecEventBound = false
let activeMcpResizeCleanup = null

const sessionTabs = ref([])
const activeSessionId = ref('')
const draggingSessionId = ref('')
const sessionDropTarget = ref({
  sessionId: '',
  position: ''
})
const terminalStageRef = ref(null)
const isTerminalDropActive = ref(false)
const terminalDragDepth = ref(0)
const uploadTasks = ref({})

const terminalControllers = new Map()
const terminalHostRefs = new Map()
const pendingSessionEvents = new Map()
const ignoredSessionIds = new Set()
const uploadCleanupTimers = new Map()
let resizeObserver = null
let sshSessionEventBound = false
let mcpStatusEventBound = false

const filteredConnections = computed(() => {
  const directConnections = connections.value.filter(
    connection => connection.connectionType !== 'bastion' && connection.connectionType !== 'bastion-asset'
  )
  const query = String(searchQuery.value || '').trim().toLowerCase()
  if (!query) return directConnections

  return directConnections.filter((connection) => {
    return [connection.name, connection.assetName, connection.host, connection.username, connection.note]
      .filter(Boolean)
      .some(value => String(value).toLowerCase().includes(query))
  })
})

const filteredCmdBookmarks = computed(() => {
  const query = String(searchQuery.value || '').trim().toLowerCase()
  if (!query) return cmdBookmarks.value

  return cmdBookmarks.value.filter((item) => {
    return [item.name, item.path]
      .filter(Boolean)
      .some(value => String(value).toLowerCase().includes(query))
  })
})

const groupedConnections = computed(() => {
  const groupMap = new Map()
  const availableGroups = [...groups.value].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))

  availableGroups.forEach((group) => {
    groupMap.set(group.id, {
      key: group.id,
      id: group.id,
      name: group.name,
      items: []
    })
  })

  const orderedConnections = [...filteredConnections.value].sort((a, b) => {
    const aOrder = Number.isFinite(connectionOrderMap.value[a.id]) ? connectionOrderMap.value[a.id] : Number.MAX_SAFE_INTEGER
    const bOrder = Number.isFinite(connectionOrderMap.value[b.id]) ? connectionOrderMap.value[b.id] : Number.MAX_SAFE_INTEGER
    if (aOrder !== bOrder) return aOrder - bOrder
    return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN')
  })

  const ungroupedItems = []
  orderedConnections.forEach((connection) => {
    const groupId = connectionGroupMap.value[connection.id] || ''
    if (groupId && groupMap.has(groupId)) {
      groupMap.get(groupId).items.push(connection)
    } else {
      ungroupedItems.push(connection)
    }
  })

  const sections = Array.from(groupMap.values())
  if (ungroupedItems.length > 0 || sections.length === 0) {
    sections.push({
      key: '__ungrouped__',
      id: '',
      name: '未分组',
      locked: true,
      itemType: 'ssh',
      items: ungroupedItems
    })
  }

  sections.forEach((section) => {
    if (!section.itemType) {
      section.itemType = 'ssh'
    }
  })

  sections.push({
    key: '__cmd__',
    id: '__cmd__',
    name: 'CMD',
    locked: true,
    itemType: 'cmd',
    items: [...filteredCmdBookmarks.value].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  })

  return sections
})

const activeSession = computed(() => {
  return sessionTabs.value.find(item => item.sessionId === activeSessionId.value) || null
})

const bastionConnections = computed(() => {
  return connections.value.filter(item => item.connectionType === 'bastion')
})

const activeBastionAssets = computed(() => {
  const bastionId = activeSession.value?.bastionConnectionId || ''
  if (!bastionId) return []
  return connections.value.filter(item => item.connectionType === 'bastion-asset' && item.bastionId === bastionId)
})

const mfaDialogTitle = computed(() => {
  if (mfaDialog.value.kind === 'sms') return '堡垒机短信验证码 (SMS)'
  if (mfaDialog.value.kind === 'totp') return '堡垒机动态验证码 (TOTP)'
  if (mfaDialog.value.kind === 'password') return '输入 SSH 登录密码'
  return 'SSH 交互式身份验证'
})

const mfaDialogKindTag = computed(() => {
  if (mfaDialog.value.kind === 'sms') return 'SMS 短信验证'
  if (mfaDialog.value.kind === 'totp') return 'TOTP 动态码'
  if (mfaDialog.value.kind === 'password') return '密码认证'
  return '交互验证'
})

const mfaRemainingSeconds = computed(() => {
  if (!mfaDialog.value.visible || !mfaDialog.value.expiresAt) return 0
  return Math.max(0, Math.ceil((mfaDialog.value.expiresAt - mfaNowMs.value) / 1000))
})

const canUploadToActiveSession = computed(() => {
  return activeSession.value?.type === 'ssh' && !activeSession.value?.isBastion && activeSession.value?.status === 'connected'
})

const hasRunningMcpExec = computed(() => {
  return mcpExecLogs.value.some(item => item.status === 'running')
})

const activeAutoUploadDir = computed(() => {
  return activeSession.value?.terminalCwd || activeSession.value?.homeDir || ''
})

const activeEffectiveUploadDir = computed(() => {
  return activeSession.value?.customUploadDir || activeAutoUploadDir.value || ''
})

const mcpHttpConfigJson = computed(() => {
  const url = mcpStatus.value.httpUrl || `http://${mcpStatus.value.host || '127.0.0.1'}:${mcpStatus.value.port || 18924}/mcp`
  return JSON.stringify({
    mcpServers: {
      'todox-ssh': {
        url
      }
    }
  }, null, 2)
})

const mcpStdioConfigJson = computed(() => {
  const scriptPath = mcpStatus.value.stdioScriptPath || 'mcp-stdio.js'
  const port = String(mcpStatus.value.port || 18924)
  return JSON.stringify({
    mcpServers: {
      'todox-ssh': {
        command: 'node',
        args: [scriptPath, '--port', port]
      }
    }
  }, null, 2)
})

const deleteDropTitle = computed(() => {
  if (draggingGroupId.value) return isDeleteDropActive.value ? '释放以删除分组' : '拖动到此删除分组'
  if (draggingItem.value?.itemType === 'ssh') return isDeleteDropActive.value ? '释放以删除 SSH 连接' : '拖动到此删除 SSH 连接'
  if (draggingItem.value?.itemType === 'cmd') return isDeleteDropActive.value ? '释放以删除 CMD 收藏' : '拖动到此删除 CMD 收藏'
  return '拖动到此删除'
})

const activeUploadItems = computed(() => {
  return Object.values(uploadTasks.value)
    .filter(item => item.sessionId === activeSessionId.value)
    .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0))
    .slice(0, 6)
    .map((item) => {
      const progress = clampNumber(Number(item.progress) || 0, 0, 100)
      const transferredText = item.totalBytes > 0
        ? `${formatByteSize(item.transferredBytes || 0)} / ${formatByteSize(item.totalBytes || 0)}`
        : getUploadStatusLabel(item)
      const direction = item.direction === 'download' ? 'download' : 'upload'
      const isInProgress = item.status === 'queued' || item.status === 'uploading' || item.status === 'downloading'
      const detailText = isInProgress
        ? (item.message || transferredText || item.remotePath || item.localPath || '')
        : (item.message || item.localPath || item.remotePath || transferredText)
      return {
        ...item,
        direction,
        directionLabel: direction === 'download' ? '下载' : '上传',
        progress,
        progressText: item.status === 'completed' ? '100%' : `${progress.toFixed(progress % 1 === 0 ? 0 : 1)}%`,
        detailText
      }
    })
})

const downloadDialogEntries = computed(() => {
  return (Array.isArray(downloadDraft.value.entries) ? downloadDraft.value.entries : []).map((entry) => {
    return {
      ...entry,
      typeLabel: entry.isDirectory ? '文件夹' : '文件',
      sizeText: entry.isDirectory ? '文件夹' : formatByteSize(entry.size || 0),
      timeText: formatTime(entry.mtime) || '--'
    }
  })
})

const activeSessionStatusText = computed(() => {
  if (!activeSession.value) return '未连接'
  return activeSession.value.message || activeSession.value.statusLabel
})

function createDefaultTotpConfig(source = null) {
  let parsed = source
  if (typeof parsed === 'string') {
    try {
      parsed = parsed.trim() ? JSON.parse(parsed) : {}
    } catch (error) {
      parsed = {}
    }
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
      host: '',
      port: 60022,
      username: '',
      password: '',
      totpSecret: '',
      assetPassword: ''
    }
  }
}

function createDraft(connection = null) {
  return {
    id: connection?.id || '',
    name: connection?.name || '',
    groupId: connection?.groupId || '',
    connectionType: connection?.connectionType || 'direct',
    bastionType: connection?.bastionType || 'gateshell',
    bastionId: connection?.bastionId || '',
    assetName: connection?.assetName || '',
    totpSecret: connection?.totpSecret || '',
    totpConfig: createDefaultTotpConfig(connection?.totpConfig),
    assetPassword: connection?.assetPassword || '',
    host: connection?.host || '',
    port: connection?.port ?? 22,
    username: connection?.username || '',
    proxyType: connection?.proxyType || 'none',
    proxyHost: connection?.proxyHost || '',
    proxyPort: connection?.proxyPort ?? 1080,
    proxyUsername: connection?.proxyUsername || '',
    privateKeyPath: connection?.privateKeyPath || '',
    password: connection?.password || '',
    remoteCommand: connection?.remoteCommand || '',
    note: connection?.note || '',
    createdAt: connection?.createdAt || '',
    updatedAt: connection?.updatedAt || '',
    lastConnectedAt: connection?.lastConnectedAt || ''
  }
}

function normalizeConnection(connection) {
  if (!connection) return null
  return {
    id: String(connection.id || ''),
    name: String(connection.name || '').trim(),
    connectionType: ['direct', 'bastion', 'bastion-asset'].includes(String(connection.connectionType || connection.connection_type || 'direct'))
      ? String(connection.connectionType || connection.connection_type || 'direct')
      : 'direct',
    bastionType: String(connection.bastionType || connection.bastion_type || 'gateshell').trim() || 'gateshell',
    bastionId: String(connection.bastionId || connection.bastion_id || '').trim(),
    assetName: String(connection.assetName || connection.asset_name || '').trim(),
    totpSecret: String(connection.totpSecret || connection.totp_secret || '').trim(),
    totpConfig: createDefaultTotpConfig(connection.totpConfig ?? connection.totp_config),
    assetPassword: connection.assetPassword === undefined || connection.assetPassword === null
      ? String(connection.asset_password || '')
      : String(connection.assetPassword),
    host: String(connection.host || '').trim(),
    port: clampNumber(parseInt(connection.port, 10) || 22, 1, 65535),
    username: String(connection.username || '').trim(),
    proxyType: String(connection.proxyType || connection.proxy_type || 'none').trim() || 'none',
    proxyHost: String(connection.proxyHost || connection.proxy_host || '').trim(),
    proxyPort: clampNumber(parseInt(connection.proxyPort ?? connection.proxy_port, 10) || 1080, 1, 65535),
    proxyUsername: String(connection.proxyUsername || connection.proxy_username || '').trim(),
    privateKeyPath: String(connection.privateKeyPath || connection.private_key_path || '').trim(),
    password: connection.password === undefined || connection.password === null ? '' : String(connection.password),
    remoteCommand: String(connection.remoteCommand || connection.remote_command || '').trim(),
    note: String(connection.note || '').trim(),
    createdAt: connection.createdAt || connection.created_at || '',
    updatedAt: connection.updatedAt || connection.updated_at || '',
    lastConnectedAt: connection.lastConnectedAt || connection.last_connected_at || ''
  }
}

function sortConnections(list) {
  return [...list].sort((a, b) => {
    const aLast = a.lastConnectedAt ? new Date(a.lastConnectedAt).getTime() : 0
    const bLast = b.lastConnectedAt ? new Date(b.lastConnectedAt).getTime() : 0
    if (aLast !== bLast) return bLast - aLast

    const aUpdated = a.updatedAt ? new Date(a.updatedAt).getTime() : 0
    const bUpdated = b.updatedAt ? new Date(b.updatedAt).getTime() : 0
    if (aUpdated !== bUpdated) return bUpdated - aUpdated

    return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN')
  })
}

function formatTarget(connection, withPlaceholder = false) {
  const host = String(connection?.host || '').trim()
  const username = String(connection?.username || '').trim()
  const port = clampNumber(parseInt(connection?.port, 10) || 22, 1, 65535)

  if (!host) {
    if (!withPlaceholder) return ''
    return username ? `${username}@example.com` : 'example.com'
  }

  const target = username ? `${username}@${host}` : host
  return port === 22 ? target : `${target}:${port}`
}

function quoteArg(value) {
  const text = String(value ?? '')
  if (!text) return '""'
  if (/[\s"'`$\\]/.test(text)) {
    return `"${text.replace(/(["\\$`])/g, '\\$1')}"`
  }
  return text
}

function buildCommandPreview(connection) {
  const normalized = normalizeConnection(connection || {})
  const args = ['ssh']

  if (normalized.port !== 22) args.push('-p', String(normalized.port))
  if (normalized.privateKeyPath) args.push('-i', normalized.privateKeyPath)
  if (normalized.remoteCommand) args.push('-t')

  args.push(formatTarget(normalized, true))
  if (normalized.remoteCommand) args.push(normalized.remoteCommand)

  return args.map(quoteArg).join(' ')
}

function clampNumber(value, min, max) {
  if (Number.isNaN(value)) return min
  return Math.min(Math.max(value, min), max)
}

function formatTime(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString()
}

function formatByteSize(bytes) {
  const value = Number(bytes || 0)
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let unitIndex = 0
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024
    unitIndex += 1
  }
  const precision = size >= 100 || unitIndex === 0 ? 0 : 1
  return `${size.toFixed(precision)} ${units[unitIndex]}`
}

function getUploadStatusLabel(task) {
  if (!task) return ''
  const isDownload = task.direction === 'download'
  if (task.status === 'queued') return isDownload ? '等待下载' : '等待上传'
  if (task.status === 'uploading') {
    if (task.totalBytes > 0) {
      return `${formatByteSize(task.transferredBytes || 0)} / ${formatByteSize(task.totalBytes || 0)}`
    }
    return '上传中'
  }
  if (task.status === 'downloading') {
    if (task.totalBytes > 0) {
      return `${formatByteSize(task.transferredBytes || 0)} / ${formatByteSize(task.totalBytes || 0)}`
    }
    return '下载中'
  }
  if (task.status === 'completed') return task.remotePath || (isDownload ? '下载完成' : '上传完成')
  if (task.status === 'error') return task.message || (isDownload ? '下载失败' : '上传失败')
  return task.message || ''
}

function buildSavePayload(source, options = {}) {
  const normalized = normalizeConnection(source)
  if (options.requireName !== false && !normalized.name) {
    appStore.toast('请填写连接名称', 'warning')
    return null
  }
  if (normalized.connectionType === 'bastion-asset') {
    if (!normalized.bastionId) {
      appStore.toast('请选择所属堡垒机', 'warning')
      return null
    }
    if (!normalized.assetName) {
      appStore.toast('请填写堡垒机资产名 (asset_name)', 'warning')
      return null
    }
    if (!normalized.host) {
      normalized.host = normalized.assetName
    }
  } else if (!normalized.host) {
    appStore.toast('请填写主机地址', 'warning')
    return null
  }
  if (!normalized.port || normalized.port < 1 || normalized.port > 65535) {
    appStore.toast('端口必须在 1-65535 之间', 'warning')
    return null
  }
  if (normalized.proxyType !== 'none' && normalized.proxyType !== 'socks5') {
    appStore.toast('当前仅支持 SOCKS5 代理', 'warning')
    return null
  }
  if (normalized.proxyType === 'socks5') {
    if (!normalized.proxyHost) {
      appStore.toast('请填写代理主机', 'warning')
      return null
    }
    if (!normalized.proxyPort || normalized.proxyPort < 1 || normalized.proxyPort > 65535) {
      appStore.toast('代理端口必须在 1-65535 之间', 'warning')
      return null
    }
  }
  return normalized
}

function buildSessionPayload(source) {
  const payload = buildSavePayload(source, { requireName: false })
  if (!payload) return null
  return payload
}

function toPlainData(value) {
  return JSON.parse(JSON.stringify(value))
}

function isPasteShortcut(event) {
  const key = String(event?.key || '').toLowerCase()
  return (
    (((event?.ctrlKey || event?.metaKey) && !event?.altKey && key === 'v')) ||
    (!event?.ctrlKey && !event?.metaKey && !event?.altKey && event?.shiftKey && key === 'insert')
  )
}

function isCopyShortcut(event) {
  const key = String(event?.key || '').toLowerCase()
  const isMac = /mac|iphone|ipad|ipod/i.test(String(navigator?.platform || '').toLowerCase())
  if (isMac) {
    return (
      (event?.metaKey && !event?.ctrlKey && !event?.altKey && !event?.shiftKey && key === 'c') ||
      (event?.metaKey && !event?.ctrlKey && !event?.altKey && event?.shiftKey && key === 'c')
    )
  }

  return (
    (event?.ctrlKey && !event?.metaKey && !event?.altKey && !event?.shiftKey && key === 'c') ||
    (event?.ctrlKey && !event?.metaKey && !event?.altKey && event?.shiftKey && key === 'c') ||
    (event?.ctrlKey && !event?.metaKey && !event?.altKey && !event?.shiftKey && key === 'insert')
  )
}

async function readClipboardText() {
  if (typeof electronAPI?.readClipboardText === 'function') {
    try {
      return String(await electronAPI.readClipboardText() || '')
    } catch (error) {}
  }

  if (navigator?.clipboard?.readText) {
    return String(await navigator.clipboard.readText())
  }

  throw new Error('当前环境不支持读取剪贴板')
}

async function writeClipboardText(text = '') {
  const normalizedText = String(text || '')
  if (!normalizedText) return false

  if (typeof electronAPI?.writeClipboardText === 'function') {
    try {
      const result = await electronAPI.writeClipboardText(normalizedText)
      if (result?.success) {
        return true
      }
    } catch (error) {}
  }

  if (navigator?.clipboard?.writeText) {
    await navigator.clipboard.writeText(normalizedText)
    return true
  }

  throw new Error('当前环境不支持写入剪贴板')
}

async function writeSessionInput(sessionId, data, options = {}) {
  const normalizedSessionId = String(sessionId || '').trim()
  const normalizedData = String(data || '')
  if (!normalizedSessionId || !normalizedData) {
    return false
  }

  if (!electronAPI?.writeSshSession) {
    if (options.showError !== false) {
      appStore.toast('当前环境不支持终端输入', 'warning')
    }
    return false
  }

  const result = await electronAPI.writeSshSession(normalizedSessionId, normalizedData)
  if (!result?.success) {
    if (options.showError !== false) {
      appStore.toast(result?.error || '写入终端失败', 'error')
    }
    return false
  }

  return true
}

async function pasteTextToSession(sessionId, text = '') {
  let content = String(text || '')

  if (!content) {
    try {
      content = await readClipboardText()
    } catch (error) {
      appStore.toast(error?.message || '读取剪贴板失败', 'error')
      return false
    }
  }

  if (!content) return false

  const success = await writeSessionInput(sessionId, content)
  if (success && activeSessionId.value === sessionId) {
    focusActiveTerminal()
  }
  return success
}

async function copyTerminalSelection(sessionId, options = {}) {
  const controller = terminalControllers.get(String(sessionId || ''))
  const text = String(controller?.terminal?.getSelection?.() || '')
  if (!text) {
    if (options.showWarning !== false) {
      appStore.toast('请先在终端中选中文本', 'warning')
    }
    return false
  }

  try {
    await writeClipboardText(text)
    if (options.showToast !== false) {
      appStore.toast('终端内容已复制', 'success')
    }
    return true
  } catch (error) {
    appStore.toast(error?.message || '复制失败', 'error')
    return false
  }
}

function hasDraggedFiles(event) {
  const types = Array.from(event?.dataTransfer?.types || [])
  return types.includes('Files')
}

function resetTerminalDragState() {
  terminalDragDepth.value = 0
  isTerminalDropActive.value = false
}

function resetDeleteDropState() {
  isDeleteDropActive.value = false
}

function clearDragState() {
  draggingGroupId.value = ''
  draggingItem.value = null
  resetDeleteDropState()
}

function resetOverlayCloseState() {
  overlayCloseArmed.value.saveCmd = false
  overlayCloseArmed.value.download = false
  overlayCloseArmed.value.editor = false
  overlayCloseArmed.value.mcp = false
  overlayCloseArmed.value.importAssets = false
}

function armOverlayClose(key) {
  if (!overlayCloseArmed.value[key]) {
    overlayCloseArmed.value[key] = true
  }
}

function handleOverlayPointerUp(key, closeHandler) {
  const shouldClose = Boolean(overlayCloseArmed.value[key])
  resetOverlayCloseState()
  if (shouldClose) {
    closeHandler()
  }
}

function extractDroppedLocalPaths(event) {
  const fileList = Array.from(event?.dataTransfer?.files || [])
  return Array.from(new Set(fileList
    .map(file => String(file?.path || '').trim())
    .filter(Boolean)))
}

function clearUploadCleanupTimer(uploadId) {
  const timer = uploadCleanupTimers.get(uploadId)
  if (timer) {
    clearTimeout(timer)
    uploadCleanupTimers.delete(uploadId)
  }
}

function removeUploadTask(uploadId) {
  clearUploadCleanupTimer(uploadId)
  const nextTasks = { ...uploadTasks.value }
  delete nextTasks[uploadId]
  uploadTasks.value = nextTasks
}

function scheduleUploadTaskCleanup(uploadId, delay = 5000) {
  clearUploadCleanupTimer(uploadId)
  const timer = setTimeout(() => {
    removeUploadTask(uploadId)
  }, delay)
  uploadCleanupTimers.set(uploadId, timer)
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
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = canUploadToActiveSession.value ? 'copy' : 'none'
  }
  isTerminalDropActive.value = true
}

function handleTerminalDragLeave(event) {
  if (!hasDraggedFiles(event)) return
  event.preventDefault()
  terminalDragDepth.value = Math.max(terminalDragDepth.value - 1, 0)
  if (terminalDragDepth.value === 0) {
    isTerminalDropActive.value = false
  }
}

async function handleTerminalFileDrop(event) {
  if (!hasDraggedFiles(event)) return
  event.preventDefault()
  event.stopPropagation()
  resetTerminalDragState()

  if (!canUploadToActiveSession.value) {
    appStore.toast('请先连接一个 SSH 会话再拖动上传', 'warning')
    return
  }

  const localPaths = extractDroppedLocalPaths(event)
  if (!localPaths.length) {
    appStore.toast('未识别到可上传的本地文件', 'warning')
    return
  }

  if (!electronAPI?.uploadSshSessionFiles) {
    appStore.toast('当前环境不支持拖动上传文件', 'warning')
    return
  }

  const result = await electronAPI.uploadSshSessionFiles(activeSessionId.value, localPaths, {
    targetDirectory: activeEffectiveUploadDir.value,
    overwrite: uploadOverwrite.value
  })
  if (!result?.success) {
    appStore.toast(result?.error || '开始上传失败', 'error')
    return
  }

  const targetHint = activeEffectiveUploadDir.value ? ` 到 ${activeEffectiveUploadDir.value}` : ''
  appStore.toast(`已开始上传 ${result.acceptedCount || localPaths.length} 个文件${targetHint}`, 'success')
}

function persistUploadOverwrite() {
  localStorage.setItem('ssh-upload-overwrite', uploadOverwrite.value ? 'true' : 'false')
}

async function applyCustomUploadDirectory() {
  if (!activeSession.value || activeSession.value.type !== 'ssh') return
  if (!electronAPI?.setSshSessionUploadDir) return

  const trimmed = String(uploadDirDraft.value || '').trim()
  const currentCustom = String(activeSession.value.customUploadDir || '').trim()
  if (trimmed === currentCustom) return

  const result = await electronAPI.setSshSessionUploadDir(activeSession.value.sessionId, trimmed)
  if (!result?.success) {
    appStore.toast(result?.error || '设置上传目录失败', 'error')
    uploadDirDraft.value = currentCustom
    return
  }

  activeSession.value.customUploadDir = result.remoteUploadDir || ''
  uploadDirDraft.value = activeSession.value.customUploadDir
  if (activeSession.value.customUploadDir) {
    appStore.toast(`上传目标目录已设为 ${activeSession.value.customUploadDir}`, 'success')
  }
}

async function resetToFollowTerminalCwd() {
  uploadDirDraft.value = ''
  await applyCustomUploadDirectory()
  appStore.toast('已恢复自动跟随终端当前目录', 'info')
}

async function handleSelectAndUploadFiles(overrideDirectory = '') {
  if (!canUploadToActiveSession.value) {
    appStore.toast('请先连接一个 SSH2 会话再上传文件', 'warning')
    return
  }
  if (!electronAPI?.selectAndUploadSshFiles) {
    appStore.toast('当前环境不支持选择文件上传', 'warning')
    return
  }

  const targetDirectory = typeof overrideDirectory === 'string' && overrideDirectory.trim()
    ? overrideDirectory.trim()
    : activeEffectiveUploadDir.value

  const result = await electronAPI.selectAndUploadSshFiles(activeSessionId.value, {
    targetDirectory,
    overwrite: uploadOverwrite.value
  })
  if (result?.canceled) return
  if (!result?.success) {
    appStore.toast(result?.error || '开始上传失败', 'error')
    return
  }

  appStore.toast(`已开始上传 ${result.acceptedCount || 1} 个文件${targetDirectory ? ` 到 ${targetDirectory}` : ''}`, 'success')
}

async function useDownloadDirAsUploadTarget() {
  const dir = String(downloadDraft.value.currentPath || '').trim()
  if (!dir) return
  uploadDirDraft.value = dir
  await applyCustomUploadDirectory()
}

async function uploadFilesToCurrentBrowseDir() {
  const dir = String(downloadDraft.value.currentPath || '').trim()
  if (!dir) return
  await handleSelectAndUploadFiles(dir)
}

function getStatusLabel(status) {
  if (status === 'connected') return '已连接'
  if (status === 'connecting') return '连接中'
  if (status === 'error') return '失败'
  if (status === 'closed') return '已断开'
  return '空闲'
}

function toggleTheme() {
  themeMode.value = themeMode.value === 'dark' ? 'light' : 'dark'
  localStorage.setItem('ssh-theme-mode', themeMode.value)
}

function toggleGroup(groupKey) {
  collapsedGroups.value = {
    ...collapsedGroups.value,
    [groupKey]: !collapsedGroups.value[groupKey]
  }
}

function toggleGroupCreator() {
  showGroupCreator.value = !showGroupCreator.value
  if (!showGroupCreator.value) {
    newGroupName.value = ''
    return
  }

  nextTick(() => {
    groupCreateInputRef.value?.focus?.()
  })
}

async function loadGroupSettings() {
  if (!electronAPI?.loadSshGroupSettings) return

  const result = await electronAPI.loadSshGroupSettings()
  if (!result?.success) return

  groups.value = Array.isArray(result.groups) ? result.groups : []
  connectionGroupMap.value = result.connectionGroupMap && typeof result.connectionGroupMap === 'object'
    ? result.connectionGroupMap
    : {}
  connectionOrderMap.value = result.connectionOrderMap && typeof result.connectionOrderMap === 'object'
    ? result.connectionOrderMap
    : {}
  cmdBookmarks.value = Array.isArray(result.cmdBookmarks) ? result.cmdBookmarks : []
  if (selectedCmdBookmarkId.value && !cmdBookmarks.value.some(item => item.id === selectedCmdBookmarkId.value)) {
    selectedCmdBookmarkId.value = ''
  }
}

async function persistGroupSettings() {
  if (!electronAPI?.saveSshGroupSettings) return

  const result = await electronAPI.saveSshGroupSettings(
    toPlainData(groups.value),
    toPlainData(connectionGroupMap.value),
    toPlainData(connectionOrderMap.value),
    toPlainData(cmdBookmarks.value)
  )
  if (result?.success) {
    groups.value = Array.isArray(result.groups) ? result.groups : groups.value
    connectionGroupMap.value = result.connectionGroupMap && typeof result.connectionGroupMap === 'object'
      ? result.connectionGroupMap
      : connectionGroupMap.value
    connectionOrderMap.value = result.connectionOrderMap && typeof result.connectionOrderMap === 'object'
      ? result.connectionOrderMap
      : connectionOrderMap.value
    cmdBookmarks.value = Array.isArray(result.cmdBookmarks) ? result.cmdBookmarks : cmdBookmarks.value
    if (selectedCmdBookmarkId.value && !cmdBookmarks.value.some(item => item.id === selectedCmdBookmarkId.value)) {
      selectedCmdBookmarkId.value = ''
    }
  }
}

async function createGroup() {
  const name = String(newGroupName.value || '').trim()
  if (!name) {
    appStore.toast('请填写分组名称', 'warning')
    return
  }

  const exists = groups.value.some(group => group.name.trim().toLowerCase() === name.toLowerCase())
  if (exists) {
    appStore.toast('分组名称已存在', 'warning')
    return
  }

  groups.value = [
    ...groups.value,
    {
      id: generateId(),
      name,
      order: groups.value.length
    }
  ]
  newGroupName.value = ''
  showGroupCreator.value = false
  await persistGroupSettings()
  appStore.toast('分组已创建', 'success')
}

function startGroupRename(group) {
  if (!group || group.locked) return
  editingGroupId.value = String(group.id)
  editingGroupName.value = group.name
}

function cancelGroupRename() {
  editingGroupId.value = null
  editingGroupName.value = ''
}

async function saveGroupRename() {
  const groupId = editingGroupId.value
  const name = String(editingGroupName.value || '').trim()
  if (!groupId) return
  if (!name) {
    appStore.toast('分组名称不能为空', 'warning')
    return
  }

  const exists = groups.value.some(group => group.id !== groupId && group.name.trim().toLowerCase() === name.toLowerCase())
  if (exists) {
    appStore.toast('分组名称已存在', 'warning')
    return
  }

  groups.value = groups.value.map((group) => {
    if (group.id !== groupId) return group
    return {
      ...group,
      name
    }
  })

  await persistGroupSettings()
  cancelGroupRename()
  appStore.toast('分组已重命名', 'success')
}

async function deleteGroup(groupId) {
  const group = groups.value.find(item => item.id === groupId)
  if (!group) return

  const confirmed = await appStore.confirm(`确定删除分组“${group.name}”吗？该分组下的连接会移动到未分组。`)
  if (!confirmed) return

  groups.value = groups.value
    .filter(item => item.id !== groupId)
    .map((item, index) => ({
      ...item,
      order: index
    }))

  const nextMap = { ...connectionGroupMap.value }
  Object.keys(nextMap).forEach((connectionId) => {
    if (nextMap[connectionId] === groupId) {
      delete nextMap[connectionId]
    }
  })
  connectionGroupMap.value = nextMap
  await persistGroupSettings()
  appStore.toast('分组已删除', 'success')
}

async function deleteConnectionById(connectionId) {
  if (!electronAPI?.deleteSshConnection) {
    appStore.toast('当前环境不支持删除 SSH 连接', 'warning')
    return false
  }

  const normalizedId = String(connectionId || '').trim()
  if (!normalizedId) {
    appStore.toast('请先选择要删除的连接', 'warning')
    return false
  }

  const connection = connections.value.find(item => item.id === normalizedId)
  if (!connection) return false

  const confirmed = await appStore.confirm(`确定删除 SSH 连接“${connection.name}”吗？`)
  if (!confirmed) return false

  const result = await electronAPI.deleteSshConnection(connection.id)
  if (!result?.success) {
    appStore.toast(result?.error || '删除失败', 'error')
    return false
  }

  connections.value = connections.value.filter(item => item.id !== connection.id)
  const nextMap = { ...connectionGroupMap.value }
  delete nextMap[connection.id]
  connectionGroupMap.value = nextMap
  await persistGroupSettings()

  if (selectedConnectionId.value === connection.id) {
    const nextConnectionId = connections.value[0]?.id || ''
    if (nextConnectionId) {
      selectConnection(nextConnectionId)
    } else {
      selectedConnectionId.value = ''
      draft.value = createDraft()
    }
  }

  appStore.toast('SSH 连接已删除', 'success')
  return true
}

async function deleteCmdBookmarkById(bookmarkId) {
  const normalizedId = String(bookmarkId || '').trim()
  if (!normalizedId) {
    appStore.toast('请先选择要删除的 CMD 收藏', 'warning')
    return false
  }

  const bookmark = cmdBookmarks.value.find(item => item.id === normalizedId)
  if (!bookmark) {
    if (selectedCmdBookmarkId.value === normalizedId) {
      selectedCmdBookmarkId.value = ''
    }
    return false
  }

  const confirmed = await appStore.confirm(`确定删除 CMD 收藏“${bookmark.name}”吗？`)
  if (!confirmed) return false

  const remainingBookmarks = cmdBookmarks.value
    .filter(item => item.id !== bookmark.id)
    .map((item, index) => ({
      ...item,
      order: index
    }))

  cmdBookmarks.value = remainingBookmarks
  if (selectedCmdBookmarkId.value === bookmark.id) {
    selectedCmdBookmarkId.value = remainingBookmarks[0]?.id || ''
  }
  await persistGroupSettings()
  appStore.toast('CMD 收藏已删除', 'success')
  return true
}

function handleGroupDragStart(groupId) {
  draggingGroupId.value = groupId
  draggingItem.value = null
  isDeleteDropActive.value = false
}

function getNormalizedGroupId(groupKey) {
  return groupKey === '__ungrouped__' ? '' : groupKey
}

function getOrderedSshIdsByGroup(groupKey) {
  const normalizedGroupId = getNormalizedGroupId(groupKey)
  return [...connections.value]
    .filter(connection => (connectionGroupMap.value[connection.id] || '') === normalizedGroupId)
    .sort((a, b) => {
      const aOrder = Number.isFinite(connectionOrderMap.value[a.id]) ? connectionOrderMap.value[a.id] : Number.MAX_SAFE_INTEGER
      const bOrder = Number.isFinite(connectionOrderMap.value[b.id]) ? connectionOrderMap.value[b.id] : Number.MAX_SAFE_INTEGER
      if (aOrder !== bOrder) return aOrder - bOrder
      return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN')
    })
    .map(connection => connection.id)
}

async function handleGroupDrop(targetGroupId) {
  if (!draggingGroupId.value || draggingGroupId.value === targetGroupId) return

  const currentGroups = [...groups.value].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const sourceIndex = currentGroups.findIndex(group => group.id === draggingGroupId.value)
  const targetIndex = currentGroups.findIndex(group => group.id === targetGroupId)
  if (sourceIndex === -1 || targetIndex === -1) return

  const [moved] = currentGroups.splice(sourceIndex, 1)
  currentGroups.splice(targetIndex, 0, moved)
  groups.value = currentGroups.map((group, index) => ({
    ...group,
    order: index
  }))
  clearDragState()
  await persistGroupSettings()
}

function handleGroupHeaderDrop(group) {
  if (draggingGroupId.value && !group.locked) {
    handleGroupDrop(group.id)
    return
  }

  if (draggingItem.value) {
    handleSectionDrop(group)
  }
}

function handleItemDragStart(itemType, itemId, groupKey) {
  draggingGroupId.value = ''
  draggingItem.value = {
    itemType,
    itemId,
    groupKey
  }
  isDeleteDropActive.value = false
}

function handleDragEnd() {
  clearDragState()
}

function handleDeleteDragOver() {
  if (!draggingGroupId.value && !draggingItem.value) return
  isDeleteDropActive.value = true
}

function handleDeleteDragLeave(event) {
  const nextTarget = event?.relatedTarget
  if (nextTarget && event?.currentTarget?.contains?.(nextTarget)) return
  resetDeleteDropState()
}

async function handleDeleteDrop() {
  const draggingGroup = draggingGroupId.value
  const draggingPayload = draggingItem.value ? { ...draggingItem.value } : null
  clearDragState()

  if (draggingGroup) {
    await deleteGroup(draggingGroup)
    return
  }

  if (!draggingPayload) return

  if (draggingPayload.itemType === 'ssh') {
    await deleteConnectionById(draggingPayload.itemId)
    return
  }

  if (draggingPayload.itemType === 'cmd') {
    await deleteCmdBookmarkById(draggingPayload.itemId)
  }
}

async function handleItemDrop(section, targetItemId) {
  if (!draggingItem.value) return
  if (draggingItem.value.itemType !== section.itemType) return
  if (draggingItem.value.itemId === targetItemId) return

  if (section.itemType === 'ssh') {
    const sourceKey = draggingItem.value.groupKey
    const targetKey = section.key
    const sourceIds = getOrderedSshIdsByGroup(sourceKey).filter(itemId => itemId !== draggingItem.value.itemId)
    const targetIds = sourceKey === targetKey ? sourceIds : getOrderedSshIdsByGroup(targetKey).filter(itemId => itemId !== draggingItem.value.itemId)
    const targetIndex = targetIds.indexOf(targetItemId)
    if (targetIndex === -1) return

    targetIds.splice(targetIndex, 0, draggingItem.value.itemId)

    const nextGroupMap = { ...connectionGroupMap.value }
    const normalizedTargetGroupId = getNormalizedGroupId(targetKey)
    if (normalizedTargetGroupId) {
      nextGroupMap[draggingItem.value.itemId] = normalizedTargetGroupId
    } else {
      delete nextGroupMap[draggingItem.value.itemId]
    }
    connectionGroupMap.value = nextGroupMap

    const nextOrderMap = { ...connectionOrderMap.value }
    sourceIds.forEach((itemId, index) => {
      nextOrderMap[itemId] = index
    })
    targetIds.forEach((itemId, index) => {
      nextOrderMap[itemId] = index
    })
    connectionOrderMap.value = nextOrderMap
  } else if (section.itemType === 'cmd') {
    if (draggingItem.value.groupKey !== section.key) return
    const itemIds = section.items.map(item => item.id)
    const sourceIndex = itemIds.indexOf(draggingItem.value.itemId)
    const targetIndex = itemIds.indexOf(targetItemId)
    if (sourceIndex === -1 || targetIndex === -1) return

    const reordered = [...itemIds]
    const [moved] = reordered.splice(sourceIndex, 1)
    reordered.splice(targetIndex, 0, moved)

    const bookmarkMap = new Map(cmdBookmarks.value.map(item => [item.id, item]))
    cmdBookmarks.value = reordered.map((itemId, index) => ({
      ...bookmarkMap.get(itemId),
      order: index
    }))
  }

  clearDragState()
  await persistGroupSettings()
}

async function handleSectionDrop(section) {
  if (!draggingItem.value) return
  if (draggingItem.value.itemType !== section.itemType) return

  if (section.itemType === 'ssh') {
    const sourceKey = draggingItem.value.groupKey
    const targetKey = section.key
    const sourceIds = getOrderedSshIdsByGroup(sourceKey).filter(itemId => itemId !== draggingItem.value.itemId)
    const targetIds = sourceKey === targetKey ? sourceIds : getOrderedSshIdsByGroup(targetKey).filter(itemId => itemId !== draggingItem.value.itemId)

    targetIds.push(draggingItem.value.itemId)

    const nextGroupMap = { ...connectionGroupMap.value }
    const normalizedTargetGroupId = getNormalizedGroupId(targetKey)
    if (normalizedTargetGroupId) {
      nextGroupMap[draggingItem.value.itemId] = normalizedTargetGroupId
    } else {
      delete nextGroupMap[draggingItem.value.itemId]
    }
    connectionGroupMap.value = nextGroupMap

    const nextOrderMap = { ...connectionOrderMap.value }
    sourceIds.forEach((itemId, index) => {
      nextOrderMap[itemId] = index
    })
    targetIds.forEach((itemId, index) => {
      nextOrderMap[itemId] = index
    })
    connectionOrderMap.value = nextOrderMap
  } else if (section.itemType === 'cmd') {
    if (draggingItem.value.groupKey !== section.key) return
    const reordered = section.items
      .map(item => item.id)
      .filter(itemId => itemId !== draggingItem.value.itemId)
    reordered.push(draggingItem.value.itemId)

    const bookmarkMap = new Map(cmdBookmarks.value.map(item => [item.id, item]))
    cmdBookmarks.value = reordered.map((itemId, index) => ({
      ...bookmarkMap.get(itemId),
      order: index
    }))
  }

  clearDragState()
  await persistGroupSettings()
}

function openSaveCmdDialog(path = '', bookmark = null) {
  const normalizedPath = String(bookmark?.path || path || '').trim()
  const defaultName = String(bookmark?.name || '').trim() || (normalizedPath ? normalizedPath.split(/[\\/]/).filter(Boolean).pop() || 'CMD' : 'CMD')
  cmdBookmarkDraft.value = {
    id: String(bookmark?.id || ''),
    name: defaultName,
    path: normalizedPath
  }
  showSaveCmdDialog.value = true
}

function openCmdBookmarkEditor(bookmark) {
  if (!bookmark) return
  selectedConnectionId.value = ''
  selectedCmdBookmarkId.value = String(bookmark.id)
  openSaveCmdDialog(bookmark.path, bookmark)
}

function openDownloadDialog() {
  if (!canUploadToActiveSession.value) {
    appStore.toast('请先连接一个 SSH 会话', 'warning')
    return
  }

  downloadDraft.value = {
    currentPath: '',
    parentPath: '',
    loading: true,
    entries: []
  }
  showDownloadDialog.value = true
  void refreshDownloadDirectory(activeEffectiveUploadDir.value || '')
}

function closeDownloadDialog() {
  resetOverlayCloseState()
  showDownloadDialog.value = false
  downloadDraft.value = {
    currentPath: '',
    parentPath: '',
    loading: false,
    entries: []
  }
}

function closeSaveCmdDialog() {
  resetOverlayCloseState()
  showSaveCmdDialog.value = false
  cmdBookmarkDraft.value = {
    id: '',
    name: '',
    path: ''
  }
}

async function saveCmdBookmark() {
  const bookmarkId = String(cmdBookmarkDraft.value.id || '').trim()
  const name = String(cmdBookmarkDraft.value.name || '').trim()
  const path = String(cmdBookmarkDraft.value.path || '').trim()
  if (!name) {
    appStore.toast('请填写 CMD 名称', 'warning')
    return
  }
  if (!path) {
    appStore.toast('请填写 CMD 路径', 'warning')
    return
  }

  if (bookmarkId) {
    cmdBookmarks.value = cmdBookmarks.value.map((item, index) => {
      if (item.id !== bookmarkId) {
        return {
          ...item,
          order: Number.isFinite(item.order) ? item.order : index
        }
      }
      return {
        ...item,
        id: bookmarkId,
        name,
        path,
        order: Number.isFinite(item.order) ? item.order : index
      }
    })
    selectedCmdBookmarkId.value = bookmarkId
  } else {
    const newBookmarkId = generateId()
    cmdBookmarks.value = [
      ...cmdBookmarks.value,
      {
        id: newBookmarkId,
        name,
        path,
        order: cmdBookmarks.value.length
      }
    ]
    selectedConnectionId.value = ''
    selectedCmdBookmarkId.value = newBookmarkId
  }

  await persistGroupSettings()
  closeSaveCmdDialog()
  appStore.toast(bookmarkId ? 'CMD 收藏已更新' : 'CMD 收藏已保存', 'success')
}

async function saveCurrentCmdSession() {
  if (!activeSession.value || activeSession.value.type !== 'cmd') return
  if (!electronAPI?.resolveCmdSessionPath) return

  const result = await electronAPI.resolveCmdSessionPath(activeSession.value.sessionId)
  if (!result?.success) {
    appStore.toast(result?.error || '读取当前 CMD 路径失败', 'error')
    return
  }

  openSaveCmdDialog(result.path)
}

async function refreshDownloadDirectory(targetPath = downloadDraft.value.currentPath || '') {
  if (!canUploadToActiveSession.value) {
    return false
  }

  if (!electronAPI?.listSshSessionFiles) {
    appStore.toast('当前环境不支持读取服务器文件列表', 'warning')
    return false
  }

  downloadDraft.value = {
    ...downloadDraft.value,
    loading: true
  }

  const result = await electronAPI.listSshSessionFiles(activeSessionId.value, targetPath)
  if (!result?.success) {
    downloadDraft.value = {
      ...downloadDraft.value,
      loading: false
    }
    appStore.toast(result?.error || '读取服务器文件列表失败', 'error')
    return false
  }

  downloadDraft.value = {
    currentPath: String(result.currentPath || ''),
    parentPath: String(result.parentPath || ''),
    loading: false,
    entries: Array.isArray(result.entries) ? result.entries : []
  }
  return true
}

async function navigateDownloadParent() {
  if (!downloadDraft.value.parentPath) return
  await refreshDownloadDirectory(downloadDraft.value.parentPath)
}

async function handleDownloadEntry(entry) {
  if (!entry) return
  if (entry.isDirectory) {
    await refreshDownloadDirectory(entry.path)
    return
  }

  if (!electronAPI?.downloadSshSessionFile) {
    appStore.toast('当前环境不支持下载服务器文件', 'warning')
    return
  }

  const result = await electronAPI.downloadSshSessionFile(activeSessionId.value, entry.path)
  if (result?.canceled) return
  if (!result?.success) {
    appStore.toast(result?.error || '启动下载失败', 'error')
    return
  }

  appStore.toast(`已开始下载 ${result.fileName}`, 'success')
}

function getTerminalTheme() {
  if (themeMode.value === 'light') {
    return {
      background: '#ffffff',
      foreground: '#1f2937',
      cursor: '#5568d3',
      selectionBackground: 'rgba(85, 104, 211, 0.18)',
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
    background: '#06080f',
    foreground: '#e8f4ff',
    cursor: '#7ad8ff',
    selectionBackground: 'rgba(90, 160, 255, 0.28)',
    black: '#06080f',
    red: '#ff7c9d',
    green: '#73f0a2',
    yellow: '#ffd166',
    blue: '#69c9ff',
    magenta: '#ff7ae6',
    cyan: '#6ee7ff',
    white: '#e8f4ff',
    brightBlack: '#5a6b80',
    brightRed: '#ff96b0',
    brightGreen: '#9af6bc',
    brightYellow: '#ffe29a',
    brightBlue: '#8bd9ff',
    brightMagenta: '#ff9bf0',
    brightCyan: '#9af1ff',
    brightWhite: '#ffffff'
  }
}

function selectConnection(connectionId) {
  const connection = connections.value.find(item => item.id === String(connectionId))
  if (!connection) return
  selectedCmdBookmarkId.value = ''
  selectedConnectionId.value = connection.id
  draft.value = createDraft(connection)
}

function selectCmdBookmark(bookmarkId) {
  const bookmark = cmdBookmarks.value.find(item => item.id === String(bookmarkId))
  if (!bookmark) return
  selectedConnectionId.value = ''
  selectedCmdBookmarkId.value = bookmark.id
}

function resetSelection() {
  selectedConnectionId.value = ''
  selectedCmdBookmarkId.value = ''
  draft.value = createDraft()
}

function handleCreateConnection() {
  editingConnectionId.value = ''
  editorDraft.value = createDraft()
  showEditorTotpSecret.value = false
  showEditorAssetPassword.value = false
  startTotpPreviewLoop()
  showEditorPassword.value = false
  showEditorDialog.value = true
}

function openConnectionEditor(connection) {
  if (!connection) return
  selectedCmdBookmarkId.value = ''
  editingConnectionId.value = String(connection.id)
  editorDraft.value = createDraft({
    ...connection,
    groupId: connectionGroupMap.value[connection.id] || ''
  })
  showEditorPassword.value = false
  showEditorTotpSecret.value = false
  showEditorAssetPassword.value = false
  showEditorDialog.value = true
  startTotpPreviewLoop()
}

function closeConnectionEditor() {
  stopTotpPreviewLoop()
  resetOverlayCloseState()
  showEditorDialog.value = false
  editingConnectionId.value = ''
  showEditorPassword.value = false
  showEditorTotpSecret.value = false
  showEditorAssetPassword.value = false
}

function toggleEditorPasswordVisibility() {
  if (!editorDraft.value.password) return
  showEditorPassword.value = !showEditorPassword.value
}

async function copyEditorPassword() {
  const password = String(editorDraft.value.password || '')
  if (!password) return

  try {
    const copied = await writeClipboardText(password)
    if (copied) {
      appStore.toast('密码已复制', 'success')
    }
  } catch (error) {
    appStore.toast(error?.message || '复制密码失败', 'error')
  }
}

function upsertConnection(connection) {
  const normalized = normalizeConnection(connection)
  const index = connections.value.findIndex(item => item.id === normalized.id)
  if (index === -1) {
    connections.value.push(normalized)
  } else {
    connections.value.splice(index, 1, normalized)
  }
  connections.value = sortConnections(connections.value)
  return normalized
}

function getSessionTab(sessionId) {
  return sessionTabs.value.find(item => item.sessionId === sessionId) || null
}

function resetSessionTabDragState() {
  draggingSessionId.value = ''
  sessionDropTarget.value = {
    sessionId: '',
    position: ''
  }
}

function moveSessionTab(sessionId, targetSessionId, position = 'before') {
  const sourceId = String(sessionId || '')
  if (!sourceId) return

  const sourceIndex = sessionTabs.value.findIndex(item => item.sessionId === sourceId)
  if (sourceIndex < 0) return

  const nextTabs = [...sessionTabs.value]
  const [movedTab] = nextTabs.splice(sourceIndex, 1)
  if (!movedTab) return

  const normalizedTargetId = String(targetSessionId || '')
  if (!normalizedTargetId) {
    nextTabs.push(movedTab)
    sessionTabs.value = nextTabs
    return
  }

  let targetIndex = nextTabs.findIndex(item => item.sessionId === normalizedTargetId)
  if (targetIndex < 0) {
    nextTabs.push(movedTab)
    sessionTabs.value = nextTabs
    return
  }

  if (position === 'after') {
    targetIndex += 1
  }

  nextTabs.splice(targetIndex, 0, movedTab)
  sessionTabs.value = nextTabs
}

function handleSessionTabDragStart(sessionId, event) {
  draggingSessionId.value = String(sessionId || '')
  sessionDropTarget.value = {
    sessionId: '',
    position: ''
  }

  if (event?.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', draggingSessionId.value)
  }
}

function handleSessionTabDragOver(targetSessionId, event) {
  if (!draggingSessionId.value || draggingSessionId.value === targetSessionId) return

  const rect = event?.currentTarget?.getBoundingClientRect?.()
  const position = rect && Number.isFinite(event?.clientX)
    ? (event.clientX >= rect.left + rect.width / 2 ? 'after' : 'before')
    : 'before'

  sessionDropTarget.value = {
    sessionId: String(targetSessionId || ''),
    position
  }
}

function handleSessionTabDrop(targetSessionId) {
  if (!draggingSessionId.value || draggingSessionId.value === targetSessionId) {
    resetSessionTabDragState()
    return
  }

  moveSessionTab(
    draggingSessionId.value,
    targetSessionId,
    sessionDropTarget.value.position || 'before'
  )
  resetSessionTabDragState()
}

function handleSessionTabsDragOver(event) {
  if (!draggingSessionId.value) return

  const targetTab = event?.target?.closest?.('.ssh-tab')
  if (targetTab) return

  sessionDropTarget.value = {
    sessionId: '',
    position: 'append'
  }
}

function handleSessionTabsDrop() {
  if (!draggingSessionId.value) return
  moveSessionTab(draggingSessionId.value, '', 'append')
  resetSessionTabDragState()
}

function handleSessionTabDragEnd() {
  resetSessionTabDragState()
}

function appendPendingSessionEvent(payload) {
  if (ignoredSessionIds.has(payload.sessionId)) return
  const list = pendingSessionEvents.get(payload.sessionId) || []
  list.push(payload)
  pendingSessionEvents.set(payload.sessionId, list)
}

function flushPendingSessionEvents(sessionId) {
  const list = pendingSessionEvents.get(sessionId)
  if (!list?.length) return
  pendingSessionEvents.delete(sessionId)
  list.forEach((payload) => applySessionEvent(payload))
}

async function resizeSession(sessionId, cols, rows) {
  if (!electronAPI?.resizeSshSession) return
  await electronAPI.resizeSshSession(sessionId, cols, rows)
}

async function fitSessionTerminal(sessionId) {
  const controller = terminalControllers.get(String(sessionId || ''))
  if (!controller) return

  controller.fitAddon.fit()
  await resizeSession(sessionId, controller.terminal.cols, controller.terminal.rows)
}

async function fitActiveTerminal() {
  if (!activeSessionId.value) return
  await fitSessionTerminal(activeSessionId.value)
}

function createTerminalController(sessionId, hostElement) {
  const fitAddon = new FitAddon()
  const terminal = new Terminal({
    cursorBlink: true,
    fontFamily: 'Consolas, "Courier New", monospace',
    fontSize: 13,
    lineHeight: 1.25,
    allowTransparency: false,
    scrollback: 3000,
    theme: getTerminalTheme()
  })

  terminal.loadAddon(fitAddon)
  terminal.open(hostElement)
  fitAddon.fit()

  const copyListener = (event) => {
    const selectedText = String(terminal.getSelection?.() || '')
    if (!selectedText) return

    event.preventDefault()
    event.stopPropagation()

    if (event.clipboardData?.setData) {
      event.clipboardData.setData('text/plain', selectedText)
    }
    void copyTerminalSelection(sessionId, { showToast: false, showWarning: false })
  }

  const pasteListener = (event) => {
    event.preventDefault()
    event.stopPropagation()
    void pasteTextToSession(sessionId, event.clipboardData?.getData('text/plain') || '')
  }

  const contextMenuListener = (event) => {
    event.preventDefault()
    event.stopPropagation()
    void pasteTextToSession(sessionId)
  }

  const clipboardTargets = [hostElement, hostElement.querySelector('.xterm-helper-textarea')].filter(Boolean)
  clipboardTargets.forEach((target) => {
    target.addEventListener('copy', copyListener, true)
    target.addEventListener('paste', pasteListener, true)
    target.addEventListener('contextmenu', contextMenuListener, true)
  })

  terminal.attachCustomKeyEventHandler((event) => {
    if (event.type !== 'keydown') return true

    if (isCopyShortcut(event) && terminal.hasSelection?.()) {
      event.preventDefault()
      event.stopPropagation()
      void copyTerminalSelection(sessionId, { showToast: false, showWarning: false })
      return false
    }

    if (isPasteShortcut(event)) {
      event.preventDefault()
      event.stopPropagation()
      void pasteTextToSession(sessionId)
      return false
    }

    return true
  })

  const dataDisposable = terminal.onData(async (data) => {
    await writeSessionInput(sessionId, data, { showError: false })
  })

  const resizeDisposable = terminal.onResize(async ({ cols, rows }) => {
    await resizeSession(sessionId, cols, rows)
  })

  terminalControllers.set(sessionId, {
    terminal,
    fitAddon,
    dataDisposable,
    resizeDisposable,
    detachClipboardListeners: () => {
      clipboardTargets.forEach((target) => {
        target.removeEventListener('copy', copyListener, true)
        target.removeEventListener('paste', pasteListener, true)
        target.removeEventListener('contextmenu', contextMenuListener, true)
      })
    }
  })

  flushPendingSessionEvents(sessionId)
}

function ensureTerminalController(sessionId) {
  if (terminalControllers.has(sessionId)) return
  const hostElement = terminalHostRefs.get(sessionId)
  if (!hostElement) return
  createTerminalController(sessionId, hostElement)
}

function disposeTerminalController(sessionId) {
  const controller = terminalControllers.get(sessionId)
  if (!controller) return

  try { controller.dataDisposable?.dispose() } catch (error) {}
  try { controller.resizeDisposable?.dispose() } catch (error) {}
  try { controller.detachClipboardListeners?.() } catch (error) {}
  try { controller.terminal?.dispose() } catch (error) {}

  terminalControllers.delete(sessionId)
}

function setTerminalHostRef(sessionId, element) {
  if (element) {
    terminalHostRefs.set(sessionId, element)
    ensureTerminalController(sessionId)
    return
  }
  terminalHostRefs.delete(sessionId)
}

function focusActiveTerminal() {
  terminalControllers.get(activeSessionId.value)?.terminal?.focus()
}

function setActiveSession(sessionId) {
  activeSessionId.value = sessionId
}

async function closeSessionTab(sessionId) {
  const tab = getSessionTab(sessionId)
  if (!tab) return
  ignoredSessionIds.add(sessionId)
  if (tab.status === 'connected' || tab.status === 'connecting') {
    await electronAPI?.disconnectSshSession?.(sessionId)
  }

  sessionTabs.value = sessionTabs.value.filter(item => item.sessionId !== sessionId)
  pendingSessionEvents.delete(sessionId)
  disposeTerminalController(sessionId)
  terminalHostRefs.delete(sessionId)

  if (activeSessionId.value === sessionId) {
    activeSessionId.value = sessionTabs.value[0]?.sessionId || ''
  }

  await nextTick()
  await fitActiveTerminal()
}

function applySessionEvent(payload) {
  if (ignoredSessionIds.has(payload.sessionId)) return
  const tab = getSessionTab(payload.sessionId)
  if (!tab) {
    appendPendingSessionEvent(payload)
    return
  }

  const controller = terminalControllers.get(payload.sessionId)

  if (payload.type === 'mfa-prompt') {
    if (payload.sessionId && getSessionTab(payload.sessionId)) {
      activeSessionId.value = payload.sessionId
    }
    mfaDialog.value = {
      visible: true,
      challengeId: String(payload.challengeId || ''),
      sessionId: String(payload.sessionId || ''),
      kind: payload.kind || 'sms',
      prompt: String(payload.prompt || '请输入验证码'),
      title: String(payload.title || tab?.title || 'SSH 身份验证'),
      code: '',
      expiresAt: Date.now() + (Number(payload.timeoutMs) || 180000)
    }
    mfaNowMs.value = Date.now()
    if (mfaCountdownTimer) clearInterval(mfaCountdownTimer)
    mfaCountdownTimer = setInterval(() => {
      mfaNowMs.value = Date.now()
    }, 1000)
    nextTick(() => {
      mfaInputRef.value?.focus?.()
    })
    return
  }

  if (payload.type === 'mfa-dismiss') {
    if (!payload.challengeId || mfaDialog.value.challengeId === payload.challengeId) {
      closeLocalMfaDialog()
    }
    return
  }

  if (payload.type === 'notice') {
    if (payload.message && controller?.terminal) {
      controller.terminal.writeln(`\r\n[TodoX] ${payload.message}`)
    }
    if (payload.message) {
      tab.message = payload.message
    }
    return
  }

  if (payload.type === 'bastion-state') {
    tab.isBastion = true
    if (payload.bastionConnectionId) {
      tab.bastionConnectionId = payload.bastionConnectionId
    }
    tab.bastionState = payload.bastionState || tab.bastionState
    tab.currentAsset = payload.currentAsset || null
    if (payload.message) {
      tab.message = payload.message
    }
    const baseTitle = tab.bastionBaseTitle || tab.title
    tab.bastionBaseTitle = baseTitle
    tab.title = tab.currentAsset?.name
      ? `${baseTitle} · ${tab.currentAsset.name}`
      : baseTitle
    return
  }

  if (payload.type === 'status') {
    tab.status = payload.status || tab.status
    tab.statusLabel = getStatusLabel(tab.status)
    tab.message = payload.message || tab.message

    if (payload.status === 'connected' && payload.connectionId) {
      const existing = connections.value.find(item => item.id === payload.connectionId)
      if (existing) {
        const connectedAt = new Date().toISOString()
        const updated = upsertConnection({
          ...existing,
          lastConnectedAt: connectedAt,
          updatedAt: connectedAt
        })
        if (selectedConnectionId.value === updated.id) {
          draft.value = createDraft(updated)
        }
      }
    }

    if (payload.message && controller?.terminal) {
      controller.terminal.writeln(`[TodoX] ${payload.message}`)
    }
    return
  }

  if (payload.type === 'data') {
    if (controller?.terminal) {
      controller.terminal.write(payload.data || '')
    } else {
      appendPendingSessionEvent(payload)
    }
    return
  }

  if (payload.type === 'cwd') {
    if (payload.cwd) {
      tab.terminalCwd = payload.cwd
    }
    if (payload.customUploadDir !== undefined) {
      tab.customUploadDir = payload.customUploadDir
    }
    if (tab.sessionId === activeSessionId.value) {
      uploadDirDraft.value = tab.customUploadDir || ''
    }
    return
  }

  if (payload.type === 'upload' || payload.type === 'download') {
    const transferId = String(payload.uploadId || payload.downloadId || '')
    if (!transferId) return

    const direction = payload.type === 'download' ? 'download' : 'upload'
    const previousTask = uploadTasks.value[transferId] || {}
    const nextTask = {
      ...previousTask,
      id: transferId,
      direction,
      sessionId: payload.sessionId,
      fileName: payload.fileName || previousTask.fileName || 'file',
      remotePath: payload.remotePath || previousTask.remotePath || '',
      localPath: payload.localPath || previousTask.localPath || '',
      message: payload.message || previousTask.message || '',
      status: payload.status || previousTask.status || 'queued',
      totalBytes: Number(payload.totalBytes ?? previousTask.totalBytes ?? 0),
      transferredBytes: Number(payload.transferredBytes ?? previousTask.transferredBytes ?? 0),
      progress: clampNumber(Number(payload.progress ?? previousTask.progress ?? 0), 0, 100),
      updatedAt: Date.now()
    }

    uploadTasks.value = {
      ...uploadTasks.value,
      [transferId]: nextTask
    }

    if (nextTask.status === 'uploading' || nextTask.status === 'downloading' || nextTask.status === 'queued') {
      clearUploadCleanupTimer(transferId)
    } else {
      scheduleUploadTaskCleanup(transferId, nextTask.status === 'completed' ? 4500 : 7000)
    }

    if (payload.source !== 'mcp' && payload.message && controller?.terminal && (nextTask.status === 'completed' || nextTask.status === 'error')) {
      controller.terminal.writeln(`\r\n[TodoX] ${payload.message}`)
    }
    return
  }

  if (payload.type === 'closed') {
    tab.status = 'closed'
    tab.statusLabel = getStatusLabel('closed')
    tab.message = '会话已断开'
    if (controller?.terminal) {
      controller.terminal.writeln('\r\n[TodoX] 会话已断开')
    }

    const nextTasks = { ...uploadTasks.value }
    Object.values(nextTasks).forEach((task) => {
      if (task.sessionId !== payload.sessionId) return
      if (task.status !== 'queued' && task.status !== 'uploading' && task.status !== 'downloading') return
      nextTasks[task.id] = {
        ...task,
        status: 'error',
        message: '会话已断开，传输已中止',
        updatedAt: Date.now()
      }
      scheduleUploadTaskCleanup(task.id, 7000)
    })
    uploadTasks.value = nextTasks
  }
}

function bindSshSessionEvent() {
  if (sshSessionEventBound || !electronAPI?.onSshSessionEvent) return
  sshSessionEventBound = true

  electronAPI.onSshSessionEvent(async (payload) => {
    if (!payload) return
    applySessionEvent(payload)

    if (payload.type === 'status' && payload.status === 'connected' && payload.sessionId === activeSessionId.value) {
      await nextTick()
      await fitActiveTerminal()
      focusActiveTerminal()
    }
  })
}

async function loadConnections() {
  if (!electronAPI?.loadSshConnections) {
    appStore.toast('当前环境不支持 SSH 连接器', 'warning')
    return
  }

  loading.value = true
  try {
    const result = await electronAPI.loadSshConnections()
    if (!result?.success) {
      throw new Error(result?.error || '加载 SSH 连接失败')
    }

    connections.value = sortConnections((result.connections || []).map(normalizeConnection).filter(Boolean))

    if (selectedConnectionId.value) {
      const selected = connections.value.find(item => item.id === selectedConnectionId.value)
      if (selected) {
        draft.value = createDraft(selected)
      } else {
        resetSelection()
      }
    } else if (!draft.value.name && !draft.value.host && connections.value[0]) {
      selectConnection(connections.value[0].id)
    }
  } catch (error) {
    console.error('加载 SSH 连接失败:', error)
    appStore.toast(error.message || '加载 SSH 连接失败', 'error')
  } finally {
    loading.value = false
  }
}

async function handleSaveConnection() {
  if (!electronAPI?.addSshConnection || !electronAPI?.updateSshConnection) {
    appStore.toast('当前环境不支持保存 SSH 连接', 'warning')
    return null
  }

  const payload = buildSavePayload(editorDraft.value)
  if (!payload) return null

  const now = new Date().toISOString()

  if (editingConnectionId.value) {
    const existing = connections.value.find(item => item.id === editingConnectionId.value)
    const savedConnection = {
      ...(existing || {}),
      ...payload,
      id: editingConnectionId.value,
      createdAt: existing?.createdAt || payload.createdAt || now,
      updatedAt: now,
      lastConnectedAt: existing?.lastConnectedAt || payload.lastConnectedAt || ''
    }

    const result = await electronAPI.updateSshConnection(savedConnection.id, toPlainData(savedConnection))
    if (!result?.success) {
      appStore.toast(result?.error || '保存失败', 'error')
      return null
    }

    const normalized = upsertConnection(savedConnection)
    selectedConnectionId.value = normalized.id
    draft.value = createDraft({
      ...normalized,
      groupId: editorDraft.value.groupId || ''
    })
    if (editorDraft.value.groupId) {
      connectionGroupMap.value = {
        ...connectionGroupMap.value,
        [normalized.id]: editorDraft.value.groupId
      }
    } else {
      const nextMap = { ...connectionGroupMap.value }
      delete nextMap[normalized.id]
      connectionGroupMap.value = nextMap
    }
    await persistGroupSettings()
    closeConnectionEditor()
    appStore.toast('SSH 连接已更新', 'success')
    return normalized
  }

  const newConnection = {
    ...payload,
    id: generateId(),
    createdAt: now,
    updatedAt: now,
    lastConnectedAt: ''
  }

  const result = await electronAPI.addSshConnection(toPlainData(newConnection))
  if (!result?.success) {
    appStore.toast(result?.error || '保存失败', 'error')
    return null
  }

  const normalized = upsertConnection(newConnection)
  selectedConnectionId.value = normalized.id
  draft.value = createDraft({
    ...normalized,
    groupId: editorDraft.value.groupId || ''
  })
  if (editorDraft.value.groupId) {
    connectionGroupMap.value = {
      ...connectionGroupMap.value,
      [normalized.id]: editorDraft.value.groupId
    }
    await persistGroupSettings()
  }
  closeConnectionEditor()
  appStore.toast('SSH 连接已保存', 'success')
  return normalized
}

async function handleSaveAndConnect() {
  const savedConnection = await handleSaveConnection()
  if (!savedConnection) return
  await connectNativeSession(savedConnection)
}

async function handleSaveAndConnectEmbedded() {
  const savedConnection = await handleSaveConnection()
  if (!savedConnection) return
  await connectEmbeddedSession(savedConnection)
}

async function handlePickPrivateKey() {
  if (!electronAPI?.selectSshPrivateKey) {
    appStore.toast('当前环境不支持选择私钥文件', 'warning')
    return
  }

  const result = await electronAPI.selectSshPrivateKey()
  if (result?.success && result.path) {
    if (showEditorDialog.value) {
      editorDraft.value.privateKeyPath = result.path
    } else {
      draft.value.privateKeyPath = result.path
    }
  }
}

async function connectEmbeddedSession(connection, options = {}) {
  if (!electronAPI?.connectSshSession) {
    appStore.toast('当前环境不支持 SSH2 兼容连接', 'warning')
    return
  }

  const payload = buildSessionPayload(connection)
  if (!payload) return

  const isBastionFlow = payload.connectionType === 'bastion' || payload.connectionType === 'bastion-asset'
  if (!isBastionFlow && !payload.privateKeyPath && !payload.password) {
    appStore.toast('SSH2 连接需要先配置密码或私钥', 'warning')
    return
  }

  const result = await electronAPI.connectSshSession(toPlainData(payload), options.forceNew ? { forceNew: true } : {})
  if (!result?.success) {
    appStore.toast(result?.error || options.errorMessage || 'SSH2 连接失败', 'error')
    return
  }

  if (result.reused) {
    let existingTab = getSessionTab(result.sessionId)
    if (!existingTab) {
      await syncActiveSessionsFromMain({ activateSessionId: result.sessionId })
      existingTab = getSessionTab(result.sessionId)
    }
    if (existingTab) {
      activeSessionId.value = existingTab.sessionId
    }
    const switchedName = result.switched?.assetTitle || (payload.connectionType === 'bastion-asset' ? payload.name : '')
    appStore.toast(
      switchedName ? `已复用堡垒机会话，正在切换至 ${switchedName}` : '已切换到当前存活的堡垒机会话',
      'success'
    )
    await nextTick()
    await fitActiveTerminal()
    focusActiveTerminal()
    return
  }

  const isProxyConnection = payload.proxyType === 'socks5'
  const baseTitle = result.title || payload.name || payload.host
  const tab = {
    sessionId: result.sessionId,
    connectionId: result.connectionId || payload.id || '',
    title: baseTitle,
    bastionBaseTitle: baseTitle,
    target: result.target || formatTarget(payload, true),
    type: 'ssh',
    isBastion: Boolean(result.isBastion || isBastionFlow),
    bastionConnectionId: result.bastionConnectionId || (payload.connectionType === 'bastion' ? payload.id : payload.bastionId || ''),
    bastionState: result.bastionState || (isBastionFlow ? 'authenticating' : ''),
    currentAsset: result.currentAsset || null,
    status: 'connecting',
    statusLabel: getStatusLabel('connecting'),
    homeDir: '',
    terminalCwd: '',
    customUploadDir: '',
    message: options.message || (isBastionFlow
      ? `正在连接堡垒机 ${result.target || baseTitle}...`
      : (isProxyConnection
        ? `正在通过 SOCKS5 代理连接 ${formatTarget(payload, true)}...`
        : `正在通过 SSH2 兼容模式连接 ${formatTarget(payload, true)}...`))
  }

  sessionTabs.value.push(tab)
  activeSessionId.value = tab.sessionId

  await nextTick()
  ensureTerminalController(tab.sessionId)
  const controller = terminalControllers.get(tab.sessionId)
  if (controller) {
    controller.terminal.writeln(`[TodoX] ${tab.message}`)
  }
  await fitActiveTerminal()
  focusActiveTerminal()
}

async function connectBastionOrAsset(connection) {
  await connectEmbeddedSession(connection)
}

function formatBastionStateLabel(session) {
  if (!session) return '堡垒机'
  if (session.bastionState === 'waiting-sms') return '等待短信验证码 (SMS)'
  if (session.bastionState === 'gateshell-menu') return 'GateShell 菜单（会话复用中）'
  if (session.bastionState === 'switching-asset') return '正在切换目标资产...'
  if (session.bastionState === 'in-asset') {
    const assetLabel = session.currentAsset?.name || session.currentAsset?.assetName || '目标资产'
    return `已进入资产：${assetLabel}`
  }
  if (session.bastionState === 'error') return '认证异常'
  return '堡垒机认证中...'
}

async function handleQuickSwitchBastionAsset() {
  if (!activeSession.value?.isBastion || !quickSwitchAssetId.value) return
  const asset = connections.value.find(item => item.id === quickSwitchAssetId.value)
  if (!asset) return

  const result = await electronAPI?.switchSshBastionAsset?.(
    activeSession.value.sessionId,
    toPlainData(asset),
    { autoExitCurrent: true }
  )
  if (!result?.success) {
    appStore.toast(result?.error || '切换资产失败', 'error')
    return
  }

  appStore.toast(`正在切换到资产：${asset.name}`, 'success')
  focusActiveTerminal()
}

async function handleReturnBastionMenu() {
  if (!activeSession.value?.isBastion) return
  const result = await electronAPI?.returnSshBastionMenu?.(activeSession.value.sessionId)
  if (!result?.success) {
    appStore.toast(result?.error || '返回菜单失败', 'error')
    return
  }
  appStore.toast('已发送退出指令返回 GateShell 菜单', 'info')
  focusActiveTerminal()
}

async function handleSendManualTotp() {
  if (!activeSession.value) return
  const result = await electronAPI?.sendSshTotpCode?.(activeSession.value.sessionId)
  if (!result?.success) {
    appStore.toast(result?.error || '发送 TOTP 失败', 'error')
    return
  }
  appStore.toast(`已发送 TOTP 动态码（剩余 ${result.remainingSeconds || 0}s）`, 'success')
  focusActiveTerminal()
}

function closeLocalMfaDialog() {
  if (mfaCountdownTimer) {
    clearInterval(mfaCountdownTimer)
    mfaCountdownTimer = null
  }
  mfaDialog.value = {
    visible: false,
    challengeId: '',
    sessionId: '',
    kind: 'sms',
    prompt: '',
    title: '',
    code: '',
    expiresAt: 0
  }
}

async function submitMfaDialog() {
  const challengeId = mfaDialog.value.challengeId
  const code = String(mfaDialog.value.code || '').trim()
  if (!challengeId) {
    closeLocalMfaDialog()
    return
  }
  if (!code) {
    appStore.toast('请输入验证码', 'warning')
    return
  }

  const result = await electronAPI?.submitSshMfaCode?.(challengeId, code, { canceled: false })
  closeLocalMfaDialog()
  if (!result?.success) {
    appStore.toast(result?.error || '提交验证码失败', 'error')
    return
  }
  focusActiveTerminal()
}

async function cancelMfaDialog() {
  const challengeId = mfaDialog.value.challengeId
  closeLocalMfaDialog()
  if (challengeId) {
    await electronAPI?.submitSshMfaCode?.(challengeId, '', { canceled: true })
  }
}

async function refreshEditorTotpPreview() {
  if (!showEditorDialog.value || editorDraft.value.connectionType !== 'bastion') {
    totpPreview.value = { code: '', remainingSeconds: 0, error: '' }
    return
  }
  const secret = String(editorDraft.value.totpSecret || '').trim()
  if (!secret || !electronAPI?.previewSshTotp) {
    totpPreview.value = { code: '', remainingSeconds: 0, error: '' }
    return
  }
  const result = await electronAPI.previewSshTotp(secret, toPlainData(editorDraft.value.totpConfig || {}))
  if (result?.success) {
    totpPreview.value = {
      code: result.code,
      remainingSeconds: result.remainingSeconds,
      error: ''
    }
  } else {
    totpPreview.value = {
      code: '',
      remainingSeconds: 0,
      error: result?.error || '密钥格式无效'
    }
  }
}

function startTotpPreviewLoop() {
  stopTotpPreviewLoop()
  void refreshEditorTotpPreview()
  totpPreviewTimer = setInterval(() => {
    void refreshEditorTotpPreview()
  }, 1000)
}

function stopTotpPreviewLoop() {
  if (totpPreviewTimer) {
    clearInterval(totpPreviewTimer)
    totpPreviewTimer = null
  }
  totpPreview.value = { code: '', remainingSeconds: 0, error: '' }
}

function openImportAssetsDialog() {
  const defaultDraft = createImportDraft()
  if (bastionConnections.value.length > 0) {
    defaultDraft.createBastion = false
    defaultDraft.bastionId = bastionConnections.value[0].id
  } else {
    defaultDraft.createBastion = true
  }
  importDraft.value = defaultDraft
  showImportDialog.value = true
}

function closeImportAssetsDialog() {
  resetOverlayCloseState()
  showImportDialog.value = false
}

async function handlePickHostsTsvFile() {
  if (!electronAPI?.selectAndParseHostsTsv) {
    appStore.toast('当前环境不支持导入资产清单', 'warning')
    return
  }

  const result = await electronAPI.selectAndParseHostsTsv()
  if (result?.canceled) return
  if (!result?.success) {
    appStore.toast(result?.error || '读取 hosts.tsv 失败', 'error')
    return
  }

  importDraft.value.filePath = result.filePath || ''
  importDraft.value.fileName = result.fileName || ''
  importDraft.value.assets = Array.isArray(result.assets) ? result.assets : []
  if (importDraft.value.assets.length === 0) {
    appStore.toast('未从文件中解析到有效资产条目，请检查 TSV 列格式', 'warning')
  } else {
    appStore.toast(`已解析 ${importDraft.value.assets.length} 台资产`, 'success')
  }
}

async function handleConfirmImportAssets() {
  if (!electronAPI?.importSshBastionAssets) {
    appStore.toast('当前环境不支持导入资产', 'warning')
    return
  }

  if (importDraft.value.assets.length === 0) {
    appStore.toast('请先选择 hosts.tsv 文件', 'warning')
    return
  }

  if (!importDraft.value.createBastion && !importDraft.value.bastionId) {
    appStore.toast('请选择所属堡垒机，或切换为同时新建堡垒机', 'warning')
    return
  }

  if (importDraft.value.createBastion) {
    if (!String(importDraft.value.newBastion.name || '').trim() || !String(importDraft.value.newBastion.host || '').trim()) {
      appStore.toast('请填写新建堡垒机的名称和主机地址', 'warning')
      return
    }
  }

  importDraft.value.importing = true
  try {
    const result = await electronAPI.importSshBastionAssets(toPlainData({
      assets: importDraft.value.assets,
      createBastion: importDraft.value.createBastion,
      bastionId: importDraft.value.bastionId,
      newBastion: importDraft.value.newBastion,
      groupName: String(importDraft.value.groupName || '').trim() || 'SHCA'
    }))

    if (!result?.success) {
      appStore.toast(result?.error || '导入资产失败', 'error')
      return
    }

    await Promise.all([loadGroupSettings(), loadConnections()])
    if (result.bastionId) {
      expandGroupForConnection(result.bastionId)
      selectConnection(result.bastionId)
    }
    closeImportAssetsDialog()
    appStore.toast(`导入完成：新增 ${result.createdCount} 台，更新 ${result.updatedCount} 台资产`, 'success')
  } finally {
    importDraft.value.importing = false
  }
}

async function connectNativeSession(connection) {
  const payload = buildSessionPayload(connection)
  if (!payload) return

  if (payload.proxyType === 'socks5') {
    await connectEmbeddedSession(payload, {
      message: `正在通过 SOCKS5 代理连接 ${formatTarget(payload, true)}...`,
      errorMessage: '通过 SOCKS5 代理连接失败'
    })
    return
  }

  if (!electronAPI?.connectSshNativeSession) {
    appStore.toast('当前环境不支持原生 SSH', 'warning')
    return
  }

  const result = await electronAPI.connectSshNativeSession(toPlainData(payload))
  if (!result?.success) {
    appStore.toast(result?.error || '原生 SSH 连接失败', 'error')
    return
  }

  if (result.reused) {
    let existingTab = getSessionTab(result.sessionId)
    if (!existingTab) {
      await syncActiveSessionsFromMain({ activateSessionId: result.sessionId })
      existingTab = getSessionTab(result.sessionId)
    }
    if (existingTab) {
      activeSessionId.value = existingTab.sessionId
    }
    appStore.toast('已复用当前堡垒机会话', 'success')
    await nextTick()
    await fitActiveTerminal()
    focusActiveTerminal()
    return
  }

  const isBastionFlow = Boolean(result.isBastion || payload.connectionType === 'bastion' || payload.connectionType === 'bastion-asset')
  const baseTitle = result.title || payload.name || payload.host

  const tab = {
    sessionId: result.sessionId,
    connectionId: result.connectionId || payload.id || '',
    title: baseTitle,
    bastionBaseTitle: baseTitle,
    target: result.target || formatTarget(payload, true),
    type: 'ssh-native',
    isBastion: isBastionFlow,
    bastionConnectionId: result.bastionConnectionId || (payload.connectionType === 'bastion' ? payload.id : payload.bastionId || ''),
    bastionState: result.bastionState || (isBastionFlow ? 'authenticating' : ''),
    currentAsset: result.currentAsset || null,
    status: 'connected',
    statusLabel: getStatusLabel('connected'),
    message: `原生 SSH 已启动：${formatTarget(payload, true)}`
  }

  sessionTabs.value.push(tab)
  activeSessionId.value = tab.sessionId

  const existing = connections.value.find(item => item.id === payload.id)
  if (existing) {
    const connectedAt = new Date().toISOString()
    const updated = upsertConnection({
      ...existing,
      ...payload,
      lastConnectedAt: connectedAt,
      updatedAt: connectedAt
    })
    if (selectedConnectionId.value === updated.id) {
      draft.value = createDraft(updated)
    }
  }

  await nextTick()
  ensureTerminalController(tab.sessionId)
  const controller = terminalControllers.get(tab.sessionId)
  if (controller) {
    controller.terminal.writeln(`[TodoX] ${tab.message}`)
  }
  await fitActiveTerminal()
  focusActiveTerminal()
}

async function connectInSystemTerminal(connection) {
  if (!electronAPI?.connectSsh) {
    appStore.toast('当前环境不支持系统终端 SSH', 'warning')
    return false
  }

  const payload = buildSessionPayload(connection)
  if (!payload) return false

  const result = await electronAPI.connectSsh(payload)
  if (!result?.success) {
    appStore.toast(result?.error || '启动系统终端 SSH 失败', 'error')
    return false
  }

  const existing = connections.value.find(item => item.id === payload.id)
  if (existing) {
    const connectedAt = result.lastConnectedAt || new Date().toISOString()
    const updated = upsertConnection({
      ...existing,
      ...payload,
      lastConnectedAt: connectedAt,
      updatedAt: connectedAt
    })
    if (selectedConnectionId.value === updated.id) {
      draft.value = createDraft(updated)
    }
  }

  appStore.toast('SSH 会话已在系统终端中打开，vi/vim 建议使用此方式', 'success')
  return true
}

async function createCmdTab(options = {}) {
  if (!electronAPI?.createCmdSession) {
    appStore.toast('当前环境不支持本地 CMD', 'warning')
    return
  }

  const path = String(options.path || '').trim()

  const result = await electronAPI.createCmdSession({
    cwd: path
  })
  if (!result?.success) {
    appStore.toast(result?.error || '创建 CMD 失败', 'error')
    return
  }

  const tab = {
    sessionId: result.sessionId,
    connectionId: '',
    title: options.name || result.title || 'CMD',
    target: result.cwd || path || '本地命令行',
    type: 'cmd',
    status: 'connected',
    statusLabel: getStatusLabel('connected'),
    message: `本地 CMD 已启动：${result.cwd || path || ''}`
  }

  sessionTabs.value.push(tab)
  activeSessionId.value = tab.sessionId

  await nextTick()
  ensureTerminalController(tab.sessionId)
  const controller = terminalControllers.get(tab.sessionId)
  if (controller) {
    controller.terminal.writeln('[TodoX] 本地 CMD 已启动')
  }
  await fitActiveTerminal()
  focusActiveTerminal()
}

async function openCmdBookmark(bookmark) {
  if (!bookmark) return
  await createCmdTab({
    name: bookmark.name,
    path: bookmark.path
  })
}

async function handleCopyCommand(connection) {
  if (!String(connection?.host || '').trim()) {
    appStore.toast('请先填写主机地址', 'warning')
    return
  }

  try {
    await navigator.clipboard.writeText(buildCommandPreview(connection))
    appStore.toast('已复制 SSH 命令', 'success')
  } catch (error) {
    appStore.toast('复制失败', 'error')
  }
}

watch(
  () => [
    showEditorDialog.value,
    editorDraft.value.connectionType,
    editorDraft.value.totpSecret,
    editorDraft.value.totpConfig?.encoding,
    editorDraft.value.totpConfig?.algorithm
  ],
  () => {
    if (showEditorDialog.value && editorDraft.value.connectionType === 'bastion') {
      void refreshEditorTotpPreview()
    }
  }
)

watch(activeSessionId, async () => {
  quickSwitchAssetId.value = ''
  uploadDirDraft.value = activeSession.value?.customUploadDir || ''
  await nextTick()
  await fitActiveTerminal()
  focusActiveTerminal()
})

watch(themeMode, () => {
  terminalControllers.forEach((controller) => {
    if (controller?.terminal) {
      controller.terminal.options.theme = getTerminalTheme()
    }
  })
})

async function loadMcpStatus() {
  if (!electronAPI?.getMcpStatus) return
  try {
    const result = await electronAPI.getMcpStatus()
    if (result?.success) {
      mcpStatus.value = {
        ...mcpStatus.value,
        ...result
      }
      mcpPortDraft.value = Number(result.configuredPort || result.port || 18924)
    }
  } catch (error) {
    console.error('加载 MCP 状态失败:', error)
  }
}

function bindMcpStatusEvent() {
  if (mcpStatusEventBound || !electronAPI?.onMcpStatusChanged) return
  mcpStatusEventBound = true
  electronAPI.onMcpStatusChanged((status) => {
    if (!status) return
    mcpStatus.value = {
      ...mcpStatus.value,
      ...status
    }
  })
}

function stripMcpOutputAnsi(text = '') {
  return String(text || '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
}

function getMcpLogStatusLabel(item) {
  if (!item) return '空闲'
  if (item.status === 'running') return '执行中'
  if (item.status === 'success') {
    return item.exitCode !== null && item.exitCode !== undefined
      ? `成功 (${item.exitCode})`
      : '成功'
  }
  return item.exitCode !== null && item.exitCode !== undefined
    ? `失败 (${item.exitCode})`
    : '失败'
}

function formatMcpDuration(durationMs) {
  const ms = Number(durationMs) || 0
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function scrollMcpExecListToBottom() {
  nextTick(() => {
    const container = mcpExecListRef.value
    if (container) {
      container.scrollTop = container.scrollHeight
    }
  })
}

async function toggleMcpExecPanel() {
  isMcpPanelCollapsed.value = !isMcpPanelCollapsed.value
  userManuallyCollapsedMcpPanel = isMcpPanelCollapsed.value
  localStorage.setItem('ssh-mcp-panel-collapsed', isMcpPanelCollapsed.value ? 'true' : 'false')
  await nextTick()
  await fitActiveTerminal()
  if (!isMcpPanelCollapsed.value) {
    scrollMcpExecListToBottom()
  }
}

function startMcpPanelResize(event) {
  if (isMcpPanelCollapsed.value) return
  event.preventDefault()
  const startX = event.clientX
  const startWidth = mcpPanelWidth.value

  const handleMove = (moveEvent) => {
    const delta = startX - moveEvent.clientX
    const maxAllowed = Math.min(780, Math.max(420, window.innerWidth - 520))
    const nextWidth = Math.round(Math.min(maxAllowed, Math.max(380, startWidth + delta)))
    mcpPanelWidth.value = nextWidth
  }

  const handleUp = () => {
    window.removeEventListener('pointermove', handleMove)
    window.removeEventListener('pointerup', handleUp)
    window.removeEventListener('pointercancel', handleUp)
    activeMcpResizeCleanup = null
    localStorage.setItem('ssh-mcp-panel-width', String(mcpPanelWidth.value))
    nextTick(() => {
      fitActiveTerminal()
    })
  }

  if (activeMcpResizeCleanup) {
    activeMcpResizeCleanup()
  }
  activeMcpResizeCleanup = handleUp

  window.addEventListener('pointermove', handleMove)
  window.addEventListener('pointerup', handleUp)
  window.addEventListener('pointercancel', handleUp)
}

function toggleMcpLogItemFold(logId) {
  if (!logId) return
  foldedMcpLogIds.value = {
    ...foldedMcpLogIds.value,
    [logId]: !foldedMcpLogIds.value[logId]
  }
}

async function copyMcpExecItem(item) {
  if (!item) return
  const header = `${item.cwd ? `[${item.cwd}] ` : ''}$ ${item.command || item.title}`
  const body = stripMcpOutputAnsi(item.output || '').trim()
  const combined = body ? `${header}\n${body}` : header
  try {
    await writeClipboardText(combined)
    appStore.toast('已复制命令与执行结果', 'success')
  } catch (error) {
    appStore.toast('复制失败', 'error')
  }
}

async function loadMcpExecLogs() {
  if (!electronAPI?.getMcpExecLogs) return
  try {
    const result = await electronAPI.getMcpExecLogs()
    if (result?.success && Array.isArray(result.logs)) {
      mcpExecLogs.value = result.logs
      if (result.logs.length > 0) {
        scrollMcpExecListToBottom()
      }
    }
  } catch (error) {
    console.error('加载 MCP 执行日志失败:', error)
  }
}

async function handleClearMcpExecLogs() {
  if (electronAPI?.clearMcpExecLogs) {
    await electronAPI.clearMcpExecLogs()
  }
  mcpExecLogs.value = []
  foldedMcpLogIds.value = {}
}

function bindMcpExecEvent() {
  if (mcpExecEventBound || !electronAPI?.onMcpExecEvent) return
  mcpExecEventBound = true

  electronAPI.onMcpExecEvent(async (payload) => {
    if (!payload) return

    if (payload.type === 'clear') {
      mcpExecLogs.value = []
      foldedMcpLogIds.value = {}
      return
    }

    if (payload.type === 'start' && payload.entry) {
      const exists = mcpExecLogs.value.some(item => item.id === payload.entry.id)
      if (!exists) {
        mcpExecLogs.value = [...mcpExecLogs.value.slice(-99), { ...payload.entry }]
      }
      if (isMcpPanelCollapsed.value && !userManuallyCollapsedMcpPanel) {
        isMcpPanelCollapsed.value = false
        localStorage.setItem('ssh-mcp-panel-collapsed', 'false')
        await nextTick()
        await fitActiveTerminal()
      }
      scrollMcpExecListToBottom()
      return
    }

    if (payload.type === 'output' && payload.id) {
      const target = mcpExecLogs.value.find(item => item.id === payload.id)
      if (target) {
        target.output = `${target.output || ''}${payload.chunk || ''}`
        scrollMcpExecListToBottom()
      }
      return
    }

    if (payload.type === 'finish' && payload.id) {
      const target = mcpExecLogs.value.find(item => item.id === payload.id)
      if (target && payload.patch) {
        if (payload.patch.status) target.status = payload.patch.status
        if (payload.patch.exitCode !== undefined) target.exitCode = payload.patch.exitCode
        if (payload.patch.durationMs !== undefined) target.durationMs = payload.patch.durationMs
        if (payload.patch.output !== undefined) target.output = payload.patch.output
        scrollMcpExecListToBottom()
      }
    }
  })
}

async function openMcpDialog() {
  await loadMcpStatus()
  showMcpDialog.value = true
}

function closeMcpDialog() {
  resetOverlayCloseState()
  showMcpDialog.value = false
}

async function handleToggleMcpServer() {
  if (!electronAPI?.startMcpServer || !electronAPI?.stopMcpServer) {
    appStore.toast('当前环境不支持管理 MCP 服务', 'warning')
    return
  }

  mcpSaving.value = true
  try {
    if (mcpStatus.value.running) {
      const result = await electronAPI.stopMcpServer()
      if (!result?.success) {
        appStore.toast(result?.error || '停止 MCP 服务失败', 'error')
        return
      }
      mcpStatus.value = { ...mcpStatus.value, ...result }
      appStore.toast('本地 MCP 服务已停止', 'info')
    } else {
      const port = Number.parseInt(mcpPortDraft.value, 10) || 18924
      const result = await electronAPI.startMcpServer({ port })
      if (!result?.success) {
        mcpStatus.value = { ...mcpStatus.value, ...result }
        appStore.toast(result?.error || '启动 MCP 服务失败', 'error')
        return
      }
      mcpStatus.value = { ...mcpStatus.value, ...result }
      appStore.toast(`本地 MCP 服务已启动 (${result.httpUrl})`, 'success')
    }
  } finally {
    mcpSaving.value = false
  }
}

async function handleSaveMcpPort() {
  if (!electronAPI?.saveMcpSettings) return
  const port = Number.parseInt(mcpPortDraft.value, 10)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    appStore.toast('端口范围必须在 1024 - 65535 之间', 'warning')
    return
  }

  mcpSaving.value = true
  try {
    const result = await electronAPI.saveMcpSettings({
      port,
      enabled: Boolean(mcpStatus.value.running || mcpStatus.value.enabled)
    })
    if (!result?.success) {
      mcpStatus.value = { ...mcpStatus.value, ...result }
      appStore.toast(result?.error || '保存 MCP 端口失败', 'error')
      return
    }
    mcpStatus.value = { ...mcpStatus.value, ...result }
    appStore.toast('MCP 端口设置已更新', 'success')
  } finally {
    mcpSaving.value = false
  }
}

async function copyMcpUrl() {
  const url = mcpStatus.value.httpUrl || `http://${mcpStatus.value.host || '127.0.0.1'}:${mcpStatus.value.port || 18924}/mcp`
  try {
    await writeClipboardText(url)
    appStore.toast('已复制 MCP HTTP 地址', 'success')
  } catch (error) {
    appStore.toast('复制失败', 'error')
  }
}

async function copyMcpHttpConfig() {
  try {
    await writeClipboardText(mcpHttpConfigJson.value)
    appStore.toast('已复制 Streamable HTTP 配置 JSON', 'success')
  } catch (error) {
    appStore.toast('复制失败', 'error')
  }
}

async function copyMcpStdioConfig() {
  try {
    await writeClipboardText(mcpStdioConfigJson.value)
    appStore.toast('已复制 Stdio 桥接配置 JSON', 'success')
  } catch (error) {
    appStore.toast('复制失败', 'error')
  }
}

function expandGroupForConnection(connectionId) {
  const normalizedId = String(connectionId || '').trim()
  if (!normalizedId) return
  const groupId = connectionGroupMap.value[normalizedId] || '__ungrouped__'
  if (collapsedGroups.value[groupId]) {
    collapsedGroups.value = {
      ...collapsedGroups.value,
      [groupId]: false
    }
  }
}

async function syncActiveSessionsFromMain(options = {}) {
  if (!electronAPI?.getActiveSshSessions) return
  try {
    const result = await electronAPI.getActiveSshSessions({ includeRecentOutput: true })
    if (!result?.success || !Array.isArray(result.sessions)) return

    const newlyAddedIds = []
    for (const remote of result.sessions) {
      if (!remote?.sessionId || remote.isBastion || ignoredSessionIds.has(remote.sessionId)) continue
      const existingTab = getSessionTab(remote.sessionId)
      if (existingTab) {
        existingTab.status = remote.status || existingTab.status
        existingTab.statusLabel = getStatusLabel(existingTab.status)
        existingTab.message = remote.message || existingTab.message
        existingTab.homeDir = remote.homeDir || existingTab.homeDir || ''
        existingTab.terminalCwd = remote.terminalCwd || existingTab.terminalCwd || ''
        existingTab.customUploadDir = remote.remoteUploadDir || existingTab.customUploadDir || ''
        existingTab.isBastion = Boolean(remote.isBastion || existingTab.isBastion)
        existingTab.bastionConnectionId = remote.bastionConnectionId || existingTab.bastionConnectionId || ''
        existingTab.bastionState = remote.bastionState || existingTab.bastionState || ''
        existingTab.currentAsset = remote.currentAsset || existingTab.currentAsset || null
        continue
      }

      const hadPendingEvents = pendingSessionEvents.has(remote.sessionId)
      const tab = {
        sessionId: remote.sessionId,
        connectionId: remote.connectionId || '',
        title: remote.currentAsset?.name ? `${remote.title || remote.host || 'SSH'} · ${remote.currentAsset.name}` : (remote.title || remote.host || 'SSH'),
        bastionBaseTitle: remote.title || remote.host || 'SSH',
        target: remote.target || '',
        type: remote.type || 'ssh',
        isBastion: Boolean(remote.isBastion),
        bastionConnectionId: remote.bastionConnectionId || '',
        bastionState: remote.bastionState || '',
        currentAsset: remote.currentAsset || null,
        status: remote.status || 'connected',
        statusLabel: getStatusLabel(remote.status || 'connected'),
        message: remote.message || '',
        homeDir: remote.homeDir || '',
        terminalCwd: remote.terminalCwd || '',
        customUploadDir: remote.remoteUploadDir || ''
      }
      sessionTabs.value.push(tab)
      newlyAddedIds.push({
        sessionId: tab.sessionId,
        recentOutput: !hadPendingEvents ? (remote.recentOutput || '') : '',
        message: tab.message
      })
    }

    if (options.activateSessionId && getSessionTab(options.activateSessionId)) {
      activeSessionId.value = options.activateSessionId
    } else if (!activeSessionId.value && sessionTabs.value.length > 0) {
      activeSessionId.value = sessionTabs.value[sessionTabs.value.length - 1].sessionId
    }

    if (newlyAddedIds.length > 0) {
      await nextTick()
      for (const added of newlyAddedIds) {
        ensureTerminalController(added.sessionId)
        const controller = terminalControllers.get(added.sessionId)
        if (controller?.terminal) {
          if (added.recentOutput) {
            controller.terminal.write(added.recentOutput)
          } else if (added.message) {
            controller.terminal.writeln(`[TodoX] ${added.message}`)
          }
        }
      }
      await fitActiveTerminal()
    }
  } catch (error) {
    console.error('同步活动 SSH 会话失败:', error)
  }
}

async function handleMcpUiEvent(eventPayload) {
  if (!eventPayload || eventPayload.page !== 'ssh') return

  if (eventPayload.action === 'connections-changed') {
    await Promise.all([loadGroupSettings(), loadConnections()])
    if (eventPayload.selectedConnectionId) {
      expandGroupForConnection(eventPayload.selectedConnectionId)
      selectConnection(eventPayload.selectedConnectionId)
    }
    return
  }

  if (eventPayload.action === 'session-opened' || eventPayload.action === 'session-activated') {
    if (eventPayload.selectedConnectionId) {
      if (!connections.value.some(item => item.id === eventPayload.selectedConnectionId)) {
        await Promise.all([loadGroupSettings(), loadConnections()])
      }
      expandGroupForConnection(eventPayload.selectedConnectionId)
      selectConnection(eventPayload.selectedConnectionId)
    }

    await syncActiveSessionsFromMain({
      activateSessionId: eventPayload.sessionId || ''
    })

    if (eventPayload.sessionId && getSessionTab(eventPayload.sessionId)) {
      activeSessionId.value = eventPayload.sessionId
    }

    uploadDirDraft.value = activeSession.value?.customUploadDir || ''
    await nextTick()
    await fitActiveTerminal()
    return
  }

  if (eventPayload.action === 'session-closed' && eventPayload.sessionId) {
    const tab = getSessionTab(eventPayload.sessionId)
    if (tab) {
      tab.status = 'closed'
      tab.statusLabel = getStatusLabel('closed')
      tab.message = '会话已由 MCP 断开'
    }
  }
}

watch(() => appStore.lastMcpUiEvent?.seq, (seq) => {
  if (!seq) return
  void handleMcpUiEvent(appStore.lastMcpUiEvent)
})

onActivated(async () => {
  await nextTick()
  await fitActiveTerminal()
})

onMounted(async () => {
  window.addEventListener('pointerup', resetOverlayCloseState)
  window.addEventListener('pointercancel', resetOverlayCloseState)
  window.addEventListener('blur', resetOverlayCloseState)

  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      fitActiveTerminal()
    })
    if (terminalStageRef.value) {
      resizeObserver.observe(terminalStageRef.value)
    }
  }

  bindSshSessionEvent()
  bindMcpStatusEvent()
  bindMcpExecEvent()
  await Promise.all([
    loadGroupSettings(),
    loadConnections(),
    loadMcpStatus(),
    loadMcpExecLogs()
  ])
  await syncActiveSessionsFromMain()
  if (appStore.lastMcpUiEvent?.seq) {
    await handleMcpUiEvent(appStore.lastMcpUiEvent)
  }
})

onBeforeUnmount(async () => {
  window.removeEventListener('pointerup', resetOverlayCloseState)
  window.removeEventListener('pointercancel', resetOverlayCloseState)
  window.removeEventListener('blur', resetOverlayCloseState)
  stopTotpPreviewLoop()
  closeLocalMfaDialog()
  if (activeMcpResizeCleanup) {
    activeMcpResizeCleanup()
  }
  try { resizeObserver?.disconnect() } catch (error) {}
  uploadCleanupTimers.forEach((timer) => clearTimeout(timer))
  uploadCleanupTimers.clear()

  for (const tab of [...sessionTabs.value]) {
    if (tab.status === 'connected' || tab.status === 'connecting') {
      await electronAPI?.disconnectSshSession?.(tab.sessionId)
    }
    disposeTerminalController(tab.sessionId)
  }
})
</script>

<style scoped>
.ssh-page {
  width: 100%;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 14px 16px 18px;
  box-sizing: border-box;
  background: var(--ssh-page-bg);
  color: var(--ssh-text-main);
  overflow: hidden;
  --ssh-page-bg: linear-gradient(180deg, #060910 0%, #0a101a 100%);
  --ssh-surface: rgba(9, 14, 24, 0.98);
  --ssh-border: rgba(60, 88, 132, 0.7);
  --ssh-border-soft: rgba(66, 97, 146, 0.58);
  --ssh-input-border: rgba(66, 97, 146, 0.72);
  --ssh-input-bg: #0b1220;
  --ssh-input-placeholder: #5f7797;
  --ssh-input-focus: rgba(98, 178, 255, 0.72);
  --ssh-text-main: #e6f2ff;
  --ssh-text-strong: #f2fbff;
  --ssh-text-muted: #8ba1bf;
  --ssh-text-soft: #8298b5;
  --ssh-accent: #87e0ff;
  --ssh-accent-strong: #8ad9ff;
  --ssh-danger: #ff9ec2;
  --ssh-item-bg: #0a1120;
  --ssh-terminal-bg: #05080f;
  --ssh-shadow: 0 0 16px rgba(98, 178, 255, 0.08);
  --ssh-group-header-bg: linear-gradient(90deg, rgba(17, 39, 68, 0.96) 0%, rgba(9, 21, 38, 0.98) 100%);
  --ssh-group-header-border: rgba(92, 136, 196, 0.38);
  --ssh-group-header-accent: #7edcff;
  --ssh-group-header-edit-bg: linear-gradient(90deg, rgba(24, 54, 91, 0.98) 0%, rgba(11, 26, 46, 1) 100%);
  --ssh-group-header-ungrouped-bg: linear-gradient(90deg, rgba(48, 60, 82, 0.96) 0%, rgba(20, 28, 42, 0.98) 100%);
  --ssh-group-header-ungrouped-accent: #9fb5d1;
  --ssh-group-header-cmd-bg: linear-gradient(90deg, rgba(70, 42, 18, 0.96) 0%, rgba(35, 21, 9, 0.98) 100%);
  --ssh-group-header-cmd-accent: #ffbf69;
}

.ssh-page[data-theme='light'] {
  --ssh-page-bg: linear-gradient(180deg, #f7fafc 0%, #edf2f7 100%);
  --ssh-surface: rgba(255, 255, 255, 0.98);
  --ssh-border: rgba(203, 213, 224, 0.95);
  --ssh-border-soft: rgba(226, 232, 240, 1);
  --ssh-input-border: rgba(203, 213, 224, 1);
  --ssh-input-bg: #ffffff;
  --ssh-input-placeholder: #94a3b8;
  --ssh-input-focus: rgba(102, 126, 234, 0.55);
  --ssh-text-main: #2d3748;
  --ssh-text-strong: #1a202c;
  --ssh-text-muted: #718096;
  --ssh-text-soft: #718096;
  --ssh-accent: #5568d3;
  --ssh-accent-strong: #5568d3;
  --ssh-danger: #d53f8c;
  --ssh-item-bg: #ffffff;
  --ssh-terminal-bg: #ffffff;
  --ssh-shadow: 0 8px 18px rgba(15, 23, 42, 0.06);
  --ssh-group-header-bg: linear-gradient(90deg, rgba(225, 238, 255, 0.98) 0%, rgba(243, 248, 255, 1) 100%);
  --ssh-group-header-border: rgba(170, 192, 224, 0.75);
  --ssh-group-header-accent: #4d7dce;
  --ssh-group-header-edit-bg: linear-gradient(90deg, rgba(214, 231, 255, 1) 0%, rgba(238, 246, 255, 1) 100%);
  --ssh-group-header-ungrouped-bg: linear-gradient(90deg, rgba(234, 239, 247, 1) 0%, rgba(246, 248, 252, 1) 100%);
  --ssh-group-header-ungrouped-accent: #7f93ad;
  --ssh-group-header-cmd-bg: linear-gradient(90deg, rgba(255, 239, 214, 1) 0%, rgba(255, 247, 233, 1) 100%);
  --ssh-group-header-cmd-accent: #d18b2d;
}

.ssh-header,
.ssh-sidebar,
.ssh-workspace,
.ssh-mcp-exec-panel {
  border: 1px solid var(--ssh-border);
  border-radius: 14px;
  background: var(--ssh-surface);
}

.ssh-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  margin-bottom: 12px;
  flex-shrink: 0;
}

.ssh-header h1 {
  margin: 0;
  font-size: 20px;
  line-height: 1.2;
  font-family: 'Consolas', 'Courier New', monospace;
}

.ssh-header p {
  margin: 4px 0 0;
  color: var(--ssh-text-muted);
  font-size: 12px;
}

.ssh-header-actions,
.ssh-editor-actions,
.ssh-terminal-actions,
.ssh-connection-actions,
.panel-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.ssh-layout {
  flex: 1;
  display: grid;
  grid-template-columns: 280px minmax(0, 1fr) var(--ssh-mcp-panel-width, 480px);
  gap: 12px;
  height: auto;
  min-height: 0;
  overflow: hidden;
}

.ssh-layout.mcp-panel-collapsed {
  grid-template-columns: 310px minmax(0, 1fr) 42px;
}

.ssh-sidebar {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  padding: 12px;
}

.ssh-sidebar-top {
  flex-shrink: 0;
  margin-bottom: 12px;
}

.ssh-sidebar-headline {
  margin-bottom: 10px;
}

.ssh-sidebar-headline-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.ssh-search-input,
.ssh-group-create-input,
.ssh-field input,
.ssh-field textarea,
.ssh-select {
  width: 100%;
  box-sizing: border-box;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--ssh-input-border);
  background: var(--ssh-input-bg);
  color: var(--ssh-text-main);
  font-size: 13px;
  line-height: 1.5;
}

.ssh-search-input::placeholder,
.ssh-group-create-input::placeholder,
.ssh-field input::placeholder,
.ssh-field textarea::placeholder,
.ssh-select::placeholder {
  color: var(--ssh-input-placeholder);
}

.ssh-search-input:focus,
.ssh-group-create-input:focus,
.ssh-field input:focus,
.ssh-field textarea:focus,
.ssh-select:focus {
  outline: none;
  border-color: var(--ssh-input-focus);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--ssh-input-focus) 25%, transparent);
}

.ssh-field textarea {
  resize: vertical;
  font-family: 'Consolas', 'Courier New', monospace;
}

.ssh-list-shell {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  border: 1px solid color-mix(in srgb, var(--ssh-border-soft) 82%, transparent);
  border-radius: 12px;
  background: color-mix(in srgb, var(--ssh-item-bg) 72%, transparent);
  overflow: hidden;
}

.ssh-group-list {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  padding: 6px;
  overflow-y: auto;
}

.ssh-group-section {
  flex-shrink: 0;
  border: 1px solid var(--ssh-border-soft);
  border-radius: 10px;
  background: var(--ssh-item-bg);
  overflow: hidden;
}

.ssh-group-header {
  width: 100%;
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 10px 9px 14px;
  border: none;
  background: var(--ssh-group-header-bg);
  box-shadow: inset 0 -1px 0 var(--ssh-group-header-border);
  color: var(--ssh-text-strong);
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  text-align: left;
}

.ssh-group-header::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 4px;
  background: var(--ssh-group-header-accent);
}

.ssh-group-header[draggable='true'] {
  cursor: grab;
}

.ssh-group-header.editing {
  background: var(--ssh-group-header-edit-bg);
  cursor: default;
}

.ssh-group-header.ungrouped-group {
  background: var(--ssh-group-header-ungrouped-bg);
}

.ssh-group-header.ungrouped-group::before {
  background: var(--ssh-group-header-ungrouped-accent);
}

.ssh-group-header.cmd-group {
  background: var(--ssh-group-header-cmd-bg);
}

.ssh-group-header.cmd-group::before {
  background: var(--ssh-group-header-cmd-accent);
}

.ssh-group-arrow {
  color: var(--ssh-text-muted);
}

.ssh-group-name {
  flex: 1;
}

.ssh-group-count {
  padding: 2px 8px;
  border: 1px solid color-mix(in srgb, var(--ssh-group-header-border) 88%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--ssh-item-bg) 36%, transparent);
  color: var(--ssh-text-muted);
  font-size: 11px;
}

.ssh-group-input {
  flex: 1;
  min-width: 0;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid var(--ssh-input-border);
  background: var(--ssh-input-bg);
  color: var(--ssh-text-main);
  font-size: 12px;
}

.ssh-group-rename {
  padding: 0 8px;
  height: 24px;
  border: 1px solid var(--ssh-border-soft);
  border-radius: 8px;
  background: var(--ssh-item-bg);
  color: var(--ssh-text-muted);
  font-size: 11px;
  cursor: pointer;
}

.ssh-group-delete {
  width: 24px;
  height: 24px;
  border: 1px solid var(--ssh-border-soft);
  border-radius: 8px;
  background: var(--ssh-item-bg);
  color: var(--ssh-text-muted);
  cursor: pointer;
}

.ssh-list-empty {
  padding: 14px 4px;
  color: var(--ssh-text-muted);
  font-size: 13px;
}

.ssh-connection-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ssh-connection-list.compact {
  gap: 0;
}

.ssh-connection-item {
  padding: 12px;
  border: 1px solid var(--ssh-border-soft);
  border-radius: 12px;
  background: var(--ssh-item-bg);
  cursor: pointer;
  transition: border-color 0.18s ease, box-shadow 0.18s ease;
}

.ssh-connection-item:hover {
  border-color: var(--ssh-input-focus);
  box-shadow: var(--ssh-shadow);
}

.ssh-connection-item.active {
  border-color: color-mix(in srgb, var(--ssh-danger) 65%, var(--ssh-border-soft));
  box-shadow: var(--ssh-shadow);
}

.ssh-connection-item:focus-visible {
  outline: none;
  border-color: var(--ssh-input-focus);
}

.ssh-connection-item.compact {
  position: relative;
  padding: 8px 10px;
  border: none;
  border-top: 1px solid color-mix(in srgb, var(--ssh-border-soft) 70%, transparent);
  border-radius: 0;
  box-shadow: none;
}

.ssh-connection-item.compact:first-child {
  border-top: none;
}

.ssh-connection-item.compact.active {
  background: color-mix(in srgb, var(--ssh-input-focus) 18%, var(--ssh-item-bg));
  border-top-color: color-mix(in srgb, var(--ssh-input-focus) 55%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ssh-input-focus) 42%, transparent);
}

.ssh-connection-item.compact.active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 6px;
  bottom: 6px;
  width: 3px;
  border-radius: 0 999px 999px 0;
  background: var(--ssh-accent-strong);
}

.ssh-connection-item.compact.active .ssh-connection-name.compact {
  color: var(--ssh-accent-strong);
}

.ssh-connection-line {
  display: grid;
  grid-template-columns: minmax(0, 112px) minmax(0, 1fr) auto;
  gap: 10px;
  align-items: center;
}

.ssh-connection-actions-inline {
  display: flex;
  align-items: center;
  gap: 6px;
  justify-content: flex-end;
}

.ssh-plain-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--ssh-accent-strong);
  cursor: pointer;
  transition: transform 0.16s ease, opacity 0.16s ease;
}

.ssh-plain-icon-btn:hover {
  opacity: 0.82;
  transform: translateY(-1px);
}

.ssh-plain-icon-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--ssh-input-focus) 28%, transparent);
  border-radius: 8px;
}

.ssh-inline-action-btn {
  height: 28px;
  padding: 0 9px;
  border: 1px solid color-mix(in srgb, var(--ssh-border-soft) 88%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--ssh-item-bg) 88%, transparent);
  color: var(--ssh-text-muted);
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
  transition: border-color 0.16s ease, color 0.16s ease, transform 0.16s ease;
}

.ssh-inline-action-btn:hover {
  color: var(--ssh-accent-strong);
  border-color: color-mix(in srgb, var(--ssh-input-focus) 58%, transparent);
  transform: translateY(-1px);
}

.ssh-inline-action-btn:focus-visible {
  outline: none;
  border-color: var(--ssh-input-focus);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--ssh-input-focus) 24%, transparent);
}

.ssh-connect-icon-btn {
  width: 28px;
  min-width: 28px;
  height: 28px;
}

.ssh-connect-icon-btn img {
  display: block;
  width: 18px;
  height: 18px;
}

.group-add-btn {
  width: 28px;
  min-width: 28px;
  height: 28px;
  font-size: 24px;
  line-height: 1;
  color: var(--ssh-accent);
}

.ssh-connection-name,
.editor-title,
.ssh-tab-title {
  font-size: 14px;
  font-weight: 700;
  color: var(--ssh-text-strong);
}

.ssh-connection-name.compact {
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ssh-connection-target,
.editor-target,
.panel-subtitle {
  margin-top: 4px;
  color: var(--ssh-accent-strong);
  font-size: 12px;
  line-height: 1.5;
  font-family: 'Consolas', 'Courier New', monospace;
  word-break: break-all;
}

.ssh-connection-target.compact {
  margin-top: 0;
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  word-break: normal;
}

.ssh-connection-meta {
  margin-top: 8px;
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  color: var(--ssh-text-soft);
  font-size: 11px;
}

.ssh-connection-meta.compact {
  margin-top: 4px;
  padding-left: 122px;
  font-size: 10px;
}

.sidebar-panel-title {
  margin-bottom: 10px;
  font-size: 13px;
  font-weight: 700;
  color: var(--ssh-text-strong);
}

.ssh-path-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
}

.ssh-path-chip {
  max-width: 100%;
  padding: 4px 8px;
  border: 1px solid var(--ssh-border-soft);
  border-radius: 999px;
  background: var(--ssh-item-bg);
  color: var(--ssh-text-soft);
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ssh-path-chip.active {
  border-color: var(--ssh-input-focus);
  color: var(--ssh-accent);
}

.ssh-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.ssh-form-grid.auth-grid {
  margin-top: 10px;
}

.ssh-form-grid.compact {
  grid-template-columns: 1fr;
}

.ssh-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ssh-field span {
  color: var(--ssh-text-muted);
  font-size: 12px;
  font-weight: 700;
}

.ssh-inline-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
  align-items: center;
}

.ssh-inline-field-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ssh-editor-actions {
  margin-top: 12px;
}

.ssh-dialog-overlay {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(5, 8, 15, 0.72);
  z-index: 1200;
  padding: 20px;
}

.ssh-dialog {
  width: min(760px, 100%);
  max-height: calc(100vh - 40px);
  overflow-y: auto;
  padding: 16px;
  border: 1px solid var(--ssh-border);
  border-radius: 14px;
  background: var(--ssh-surface);
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.38);
}

.ssh-download-dialog {
  width: min(900px, 100%);
}

.ssh-dialog-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.ssh-download-toolbar {
  display: flex;
  align-items: end;
  gap: 10px;
}

.ssh-download-path-field {
  flex: 1;
  min-width: 0;
}

.ssh-download-toolbar-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.ssh-download-tip {
  margin-top: 10px;
  color: var(--ssh-text-muted);
  font-size: 12px;
}

.ssh-download-empty {
  padding: 18px 6px;
  color: var(--ssh-text-muted);
  font-size: 13px;
}

.ssh-download-list {
  margin-top: 12px;
  border: 1px solid color-mix(in srgb, var(--ssh-border-soft) 80%, transparent);
  border-radius: 12px;
  overflow: hidden;
}

.ssh-download-entry {
  width: 100%;
  display: grid;
  grid-template-columns: 52px minmax(0, 1fr) 100px 150px;
  gap: 10px;
  align-items: center;
  padding: 10px 12px;
  border: none;
  border-top: 1px solid color-mix(in srgb, var(--ssh-border-soft) 72%, transparent);
  background: var(--ssh-item-bg);
  color: var(--ssh-text-main);
  text-align: left;
  cursor: pointer;
}

.ssh-download-entry:first-child {
  border-top: none;
}

.ssh-download-entry:hover {
  background: color-mix(in srgb, var(--ssh-input-focus) 14%, var(--ssh-item-bg));
}

.ssh-download-entry[data-kind='directory'] {
  background: color-mix(in srgb, var(--ssh-group-header-bg) 65%, var(--ssh-item-bg));
}

.ssh-download-entry-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  padding: 3px 0;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--ssh-border-soft) 85%, transparent);
  color: var(--ssh-text-muted);
  font-size: 10px;
  font-weight: 700;
}

.ssh-download-entry[data-kind='directory'] .ssh-download-entry-icon {
  color: var(--ssh-accent-strong);
  border-color: color-mix(in srgb, var(--ssh-input-focus) 60%, transparent);
}

.ssh-download-entry-name,
.ssh-download-entry-size,
.ssh-download-entry-time {
  min-width: 0;
  font-size: 12px;
}

.ssh-download-entry-name {
  color: var(--ssh-text-strong);
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ssh-download-entry-size,
.ssh-download-entry-time {
  color: var(--ssh-text-muted);
  font-family: 'Consolas', 'Courier New', monospace;
}

.ssh-dialog-close {
  width: 32px;
  height: 32px;
  border: 1px solid var(--ssh-border);
  border-radius: 10px;
  background: var(--ssh-item-bg);
  color: var(--ssh-text-main);
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}

.ssh-workspace {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  padding: 12px;
}

.ssh-tabs-bar {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}

.ssh-tabs {
  display: flex;
  align-items: center;
  align-content: flex-start;
  flex-wrap: wrap;
  gap: 8px;
  flex: 1;
  min-width: 0;
}

.ssh-tabs-empty {
  color: #869dbc;
  font-size: 12px;
  white-space: nowrap;
}

.ssh-tab {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--ssh-border-soft);
  background: var(--ssh-item-bg);
  color: var(--ssh-text-main);
  cursor: pointer;
  user-select: none;
  transition: border-color 0.18s ease, box-shadow 0.18s ease, opacity 0.18s ease;
}

.ssh-tab.active {
  border-color: var(--ssh-input-focus);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ssh-input-focus) 38%, transparent);
}

.ssh-tab[data-dragging='true'] {
  opacity: 0.45;
}

.ssh-tab[data-drop-target='before'] {
  box-shadow: inset 3px 0 0 color-mix(in srgb, var(--ssh-accent-strong) 75%, transparent);
}

.ssh-tab[data-drop-target='after'] {
  box-shadow: inset -3px 0 0 color-mix(in srgb, var(--ssh-accent-strong) 75%, transparent);
}

.ssh-tab-title {
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ssh-tab-indicator {
  width: 8px;
  height: 8px;
  flex-shrink: 0;
  border-radius: 50%;
  background: #ff6b81;
  box-shadow: 0 0 8px rgba(255, 107, 129, 0.45);
}

.ssh-tab-indicator[data-connected='true'] {
  background: #4ade80;
  box-shadow: 0 0 8px rgba(74, 222, 128, 0.45);
}

.ssh-tab-close {
  flex-shrink: 0;
  color: var(--ssh-text-muted);
}

.ssh-terminal-stage {
  position: relative;
  min-height: 0;
  border: 1px solid var(--ssh-border-soft);
  border-radius: 12px;
  background: var(--ssh-terminal-bg);
  overflow: hidden;
}

.ssh-terminal-dropzone {
  position: absolute;
  inset: 14px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  border: 2px dashed rgba(126, 220, 255, 0.58);
  border-radius: 16px;
  background: rgba(8, 14, 25, 0.92);
  z-index: 5;
  pointer-events: none;
  text-align: center;
  padding: 24px;
}

.ssh-terminal-dropzone[data-enabled='false'] {
  border-color: rgba(255, 158, 194, 0.45);
}

.ssh-terminal-drop-title {
  font-size: 18px;
  font-weight: 700;
  color: var(--ssh-text-strong);
}

.ssh-terminal-drop-text {
  max-width: 420px;
  color: var(--ssh-text-muted);
  font-size: 13px;
  line-height: 1.6;
}

.ssh-upload-panel {
  position: absolute;
  right: 12px;
  bottom: 12px;
  width: min(340px, calc(100% - 24px));
  display: flex;
  flex-direction: column;
  gap: 10px;
  z-index: 4;
  pointer-events: none;
}

.ssh-upload-item {
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--ssh-border-soft) 85%, transparent);
  border-radius: 12px;
  background: rgba(8, 13, 23, 0.96);
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.28);
}

.ssh-upload-item[data-status='completed'] {
  border-color: color-mix(in srgb, #73f0a2 60%, var(--ssh-border-soft));
}

.ssh-upload-item[data-status='error'] {
  border-color: color-mix(in srgb, var(--ssh-danger) 68%, var(--ssh-border-soft));
}

.ssh-upload-topline {
  display: flex;
  align-items: center;
  gap: 10px;
}

.ssh-upload-direction {
  flex-shrink: 0;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--ssh-border-soft) 80%, transparent);
  background: color-mix(in srgb, var(--ssh-item-bg) 55%, transparent);
  color: var(--ssh-text-muted);
  font-size: 10px;
  font-weight: 700;
  line-height: 1.2;
}

.ssh-upload-direction[data-direction='download'] {
  color: var(--ssh-accent-strong);
}

.ssh-upload-name {
  min-width: 0;
  flex: 1;
  color: var(--ssh-text-strong);
  font-size: 12px;
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ssh-upload-percent {
  flex-shrink: 0;
  color: var(--ssh-accent-strong);
  font-size: 11px;
  font-family: 'Consolas', 'Courier New', monospace;
}

.ssh-upload-track {
  margin-top: 8px;
  height: 7px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
}

.ssh-upload-bar {
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, #69c9ff 0%, #87e0ff 100%);
  transition: width 0.18s ease;
}

.ssh-upload-item[data-status='completed'] .ssh-upload-bar {
  background: linear-gradient(90deg, #4ade80 0%, #73f0a2 100%);
}

.ssh-upload-item[data-status='error'] .ssh-upload-bar {
  background: linear-gradient(90deg, #ff7c9d 0%, #ff9ec2 100%);
}

.ssh-upload-meta {
  margin-top: 8px;
  color: var(--ssh-text-muted);
  font-size: 11px;
  line-height: 1.5;
  word-break: break-all;
}

.ssh-terminal-empty {
  height: 100%;
  min-height: 420px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  color: var(--ssh-text-soft);
  text-align: center;
  padding: 20px;
}

.ssh-terminal-empty-title {
  font-size: 16px;
  color: var(--ssh-text-strong);
  margin-bottom: 8px;
}

.ssh-terminal-pane,
.ssh-terminal-host {
  width: 100%;
  height: 100%;
  min-height: 420px;
}

.ssh-status-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 10px;
  color: var(--ssh-text-muted);
  font-size: 12px;
}

.ssh-btn {
  padding: 9px 12px;
  border: 1px solid var(--ssh-input-border);
  border-radius: 10px;
  background: var(--ssh-item-bg);
  color: var(--ssh-text-main);
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  transition: border-color 0.18s ease, box-shadow 0.18s ease;
}

.ssh-btn:hover:not(:disabled) {
  border-color: var(--ssh-input-focus);
  box-shadow: var(--ssh-shadow);
}

.ssh-btn.primary {
  color: var(--ssh-accent);
  border-color: var(--ssh-input-focus);
}

.ssh-btn.danger {
  color: var(--ssh-danger);
  border-color: color-mix(in srgb, var(--ssh-danger) 60%, var(--ssh-input-border));
}

.ssh-btn.mini {
  padding: 6px 10px;
}

.ssh-btn.compact {
  padding: 4px 10px;
  font-size: 11px;
}

.top-create-row {
  margin-top: 10px;
}

.group-create-card {
  width: 100%;
  padding: 12px;
  border: 1px solid color-mix(in srgb, var(--ssh-border-soft) 82%, transparent);
  border-radius: 12px;
  background: color-mix(in srgb, var(--ssh-group-header-bg) 42%, var(--ssh-item-bg));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ssh-group-header-border) 22%, transparent);
}

.group-create-card-head {
  margin-bottom: 10px;
}

.group-create-card-title {
  color: var(--ssh-text-strong);
  font-size: 12px;
  font-weight: 700;
}

.group-create-card-desc {
  margin-top: 4px;
  color: var(--ssh-text-muted);
  font-size: 11px;
  line-height: 1.5;
}

.group-create-form {
  grid-template-columns: minmax(0, 1fr) auto;
}

.ssh-group-create-input {
  min-height: 38px;
  background: color-mix(in srgb, var(--ssh-input-bg) 92%, var(--ssh-surface));
}

.ssh-delete-dropzone {
  flex-shrink: 0;
  margin-top: 12px;
  padding: 12px 14px;
  border: 1px dashed color-mix(in srgb, var(--ssh-danger) 55%, var(--ssh-border-soft));
  border-radius: 12px;
  background: color-mix(in srgb, var(--ssh-item-bg) 82%, transparent);
  transition: border-color 0.18s ease, background-color 0.18s ease, box-shadow 0.18s ease;
}

.ssh-delete-dropzone[data-active='true'] {
  border-color: color-mix(in srgb, var(--ssh-danger) 82%, var(--ssh-border-soft));
  background: color-mix(in srgb, var(--ssh-danger) 12%, var(--ssh-item-bg));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ssh-danger) 32%, transparent);
}

.ssh-delete-drop-title {
  color: var(--ssh-text-strong);
  font-size: 12px;
  font-weight: 700;
}

.ssh-delete-drop-text {
  margin-top: 4px;
  color: var(--ssh-text-muted);
  font-size: 11px;
  line-height: 1.5;
}

.ssh-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
  box-shadow: none;
}

@media (max-width: 960px) {
  .ssh-page {
    height: auto;
    min-height: 100%;
    overflow-y: auto;
  }

  .ssh-layout,
  .ssh-layout.mcp-panel-collapsed {
    flex: none;
    grid-template-columns: 1fr;
    height: auto;
    min-height: 0;
    overflow: visible;
  }

  .ssh-list-shell {
    max-height: 280px;
  }
}

@media (max-width: 760px) {
  .ssh-page {
    padding: 12px;
  }

  .ssh-header,
  .ssh-tabs-bar,
  .ssh-status-bar {
    flex-direction: column;
    align-items: stretch;
  }

  .ssh-form-grid {
    grid-template-columns: 1fr;
  }

  .ssh-inline-field {
    grid-template-columns: 1fr;
  }

  .ssh-tab-title {
    max-width: 120px;
  }

  .ssh-connection-line {
    grid-template-columns: 1fr;
    gap: 6px;
  }

  .ssh-connection-meta.compact {
    padding-left: 0;
  }

  .ssh-upload-panel {
    left: 12px;
    right: 12px;
    width: auto;
  }

  .ssh-download-toolbar {
    flex-direction: column;
    align-items: stretch;
  }

  .ssh-download-entry {
    grid-template-columns: 52px minmax(0, 1fr);
  }

  .ssh-download-entry-size,
  .ssh-download-entry-time {
    display: none;
  }
}

.ssh-mcp-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.ssh-mcp-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #94a3b8;
  flex-shrink: 0;
}

.ssh-mcp-btn[data-running='true'] .ssh-mcp-dot,
.ssh-mcp-status-badge[data-running='true'] .ssh-mcp-dot {
  background: #22c55e;
}

.ssh-mcp-activity-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
  padding: 8px 12px;
  border-radius: 10px;
  border: 1px solid var(--ssh-border);
  background: var(--ssh-item-bg);
  box-shadow: var(--ssh-shadow);
}

.ssh-mcp-activity-tag {
  padding: 2px 8px;
  border-radius: 6px;
  background: #16a34a;
  color: #ffffff;
  font-size: 11px;
  font-weight: 600;
  flex-shrink: 0;
}

.ssh-mcp-activity-text {
  font-size: 12px;
  color: var(--ssh-text-strong);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ssh-workspace-top {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 10px;
}

.ssh-workspace-top .ssh-tabs-bar {
  margin-bottom: 0;
}

.ssh-terminal-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.ssh-upload-target-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 10px;
  border: 1px solid var(--ssh-border-soft);
  background: var(--ssh-item-bg);
}

.ssh-upload-target-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--ssh-text-muted);
  white-space: nowrap;
}

.ssh-upload-dir-input {
  flex: 1;
  min-width: 180px;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid var(--ssh-input-border);
  background: var(--ssh-input-bg);
  color: var(--ssh-text-main);
  font-size: 12px;
  font-family: Consolas, "Courier New", monospace;
  outline: none;
}

.ssh-upload-dir-input:focus {
  border-color: var(--ssh-input-focus);
}

.ssh-upload-follow-badge {
  max-width: 240px;
  padding: 3px 8px;
  border-radius: 6px;
  border: 1px solid var(--ssh-border-soft);
  background: var(--ssh-input-bg);
  color: var(--ssh-text-muted);
  font-size: 11px;
  font-family: Consolas, "Courier New", monospace;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ssh-upload-overwrite-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--ssh-text-main);
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}

.ssh-mcp-dialog {
  width: min(680px, 94vw);
  max-height: 86vh;
  overflow-y: auto;
}

.ssh-mcp-status-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-radius: 10px;
  border: 1px solid var(--ssh-border-soft);
  background: var(--ssh-item-bg);
}

.ssh-mcp-status-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.ssh-mcp-status-badge {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ssh-text-strong);
}

.ssh-mcp-meta {
  font-size: 12px;
  color: var(--ssh-text-muted);
}

.ssh-mcp-port-row {
  display: flex;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: 10px;
}

.ssh-mcp-port-field {
  flex: 1;
  min-width: 140px;
}

.ssh-mcp-port-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-bottom: 2px;
}

.ssh-mcp-error {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--ssh-danger);
  color: var(--ssh-danger);
  font-size: 12px;
}

.ssh-mcp-last-call {
  font-size: 12px;
  color: var(--ssh-accent);
}

.ssh-mcp-config-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: 10px;
  border: 1px solid var(--ssh-border-soft);
  background: var(--ssh-item-bg);
}

.ssh-mcp-config-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ssh-text-strong);
}

.ssh-mcp-config-btns {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.ssh-mcp-code {
  margin: 0;
  padding: 10px;
  border-radius: 8px;
  border: 1px solid var(--ssh-input-border);
  background: var(--ssh-input-bg);
  color: var(--ssh-text-main);
  font-size: 12px;
  font-family: Consolas, "Courier New", monospace;
  overflow-x: auto;
  white-space: pre;
}

.ssh-mcp-exec-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  padding: 12px 12px 12px 14px;
  box-sizing: border-box;
}

.ssh-mcp-resize-handle {
  position: absolute;
  top: 10px;
  bottom: 10px;
  left: 0;
  width: 6px;
  cursor: col-resize;
  border-radius: 4px;
}

.ssh-mcp-resize-handle:hover {
  background: var(--ssh-input-focus);
}

.ssh-mcp-inline-activity {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--ssh-border-soft);
  background: var(--ssh-item-bg);
  flex-shrink: 0;
}

.ssh-mcp-exec-panel.collapsed {
  padding: 6px 4px;
  align-items: center;
}

.ssh-mcp-rail-btn {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  gap: 10px;
  padding: 10px 0;
  border: none;
  border-radius: 10px;
  background: transparent;
  color: var(--ssh-text-main);
  cursor: pointer;
}

.ssh-mcp-rail-btn:hover {
  background: var(--ssh-item-bg);
}

.ssh-mcp-rail-arrow {
  font-size: 16px;
  font-weight: 700;
  color: var(--ssh-accent);
}

.ssh-mcp-rail-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #64748b;
}

.ssh-mcp-rail-dot[data-active='true'] {
  background: #22c55e;
}

.ssh-mcp-rail-label {
  writing-mode: vertical-rl;
  letter-spacing: 2px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ssh-text-muted);
}

.ssh-mcp-rail-count {
  min-width: 22px;
  padding: 2px 5px;
  border-radius: 8px;
  border: 1px solid var(--ssh-border-soft);
  background: var(--ssh-input-bg);
  color: var(--ssh-text-strong);
  font-size: 11px;
  font-weight: 600;
  text-align: center;
  box-sizing: border-box;
}

.ssh-mcp-exec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 10px;
  margin-bottom: 10px;
  border-bottom: 1px solid var(--ssh-border-soft);
  flex-shrink: 0;
}

.ssh-mcp-exec-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.ssh-mcp-exec-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--ssh-text-strong);
  white-space: nowrap;
}

.ssh-mcp-exec-count {
  padding: 1px 7px;
  border-radius: 8px;
  border: 1px solid var(--ssh-border-soft);
  background: var(--ssh-input-bg);
  color: var(--ssh-accent);
  font-size: 11px;
  font-weight: 600;
}

.ssh-mcp-exec-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.ssh-mcp-exec-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 20px 14px;
  border-radius: 10px;
  border: 1px dashed var(--ssh-border-soft);
  background: var(--ssh-item-bg);
}

.ssh-mcp-exec-empty-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--ssh-text-strong);
  margin-bottom: 6px;
}

.ssh-mcp-exec-empty-desc {
  font-size: 12px;
  line-height: 1.5;
  color: var(--ssh-text-muted);
}

.ssh-mcp-exec-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-right: 2px;
}

.ssh-mcp-exec-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border-radius: 10px;
  border: 1px solid var(--ssh-border-soft);
  background: var(--ssh-item-bg);
  flex-shrink: 0;
}

.ssh-mcp-exec-card[data-status='running'] {
  border-color: var(--ssh-input-focus);
}

.ssh-mcp-exec-card[data-status='error'] {
  border-color: var(--ssh-danger);
}

.ssh-mcp-card-top {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  user-select: none;
}

.ssh-mcp-card-status {
  padding: 2px 7px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 600;
  background: #334155;
  color: #f8fafc;
  flex-shrink: 0;
}

.ssh-mcp-card-status[data-status='running'] {
  background: #2563eb;
  color: #ffffff;
}

.ssh-mcp-card-status[data-status='success'] {
  background: #16a34a;
  color: #ffffff;
}

.ssh-mcp-card-status[data-status='error'] {
  background: #dc2626;
  color: #ffffff;
}

.ssh-mcp-card-target {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  font-family: Consolas, "Courier New", monospace;
  color: var(--ssh-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ssh-mcp-card-duration {
  font-size: 11px;
  color: var(--ssh-text-soft);
  flex-shrink: 0;
}

.ssh-mcp-card-fold {
  font-size: 12px;
  color: var(--ssh-text-muted);
  flex-shrink: 0;
}

.ssh-mcp-card-cmd-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px;
}

.ssh-mcp-card-cmd {
  flex: 1;
  min-width: 0;
  padding: 5px 8px;
  border-radius: 6px;
  border: 1px solid var(--ssh-border-soft);
  background: var(--ssh-input-bg);
  color: var(--ssh-accent-strong);
  font-size: 12px;
  font-family: Consolas, "Courier New", monospace;
  word-break: break-all;
  line-height: 1.45;
}

.ssh-mcp-card-cwd {
  color: var(--ssh-text-muted);
}

.ssh-mcp-copy-btn {
  flex-shrink: 0;
}

.ssh-mcp-card-output {
  margin: 0;
  max-height: 360px;
  overflow: auto;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--ssh-border-soft);
  background: var(--ssh-terminal-bg);
  color: var(--ssh-text-main);
  font-size: 12px;
  line-height: 1.45;
  font-family: Consolas, "Courier New", monospace;
  white-space: pre-wrap;
  word-break: break-word;
}

.ssh-conn-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 700;
  flex-shrink: 0;
  line-height: 1.4;
}

.ssh-conn-badge.bastion {
  background: #b45309;
  color: #ffffff;
}

.ssh-conn-badge.asset {
  background: #0f766e;
  color: #ffffff;
}

.bastion-go-btn {
  border-color: var(--ssh-accent);
  color: var(--ssh-accent-strong);
}

.ssh-bastion-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-top: 1px solid var(--ssh-border-soft);
  background: var(--ssh-item-bg);
  flex-wrap: wrap;
}

.ssh-bastion-state-pill {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
  background: #334155;
  color: #f8fafc;
  flex-shrink: 0;
}

.ssh-bastion-state-pill[data-state='waiting-sms'] {
  background: #d97706;
  color: #ffffff;
}

.ssh-bastion-state-pill[data-state='gateshell-menu'] {
  background: #0f766e;
  color: #ffffff;
}

.ssh-bastion-state-pill[data-state='in-asset'] {
  background: #15803d;
  color: #ffffff;
}

.ssh-bastion-state-pill[data-state='switching-asset'] {
  background: #2563eb;
  color: #ffffff;
}

.ssh-bastion-state-pill[data-state='error'] {
  background: #dc2626;
  color: #ffffff;
}

.ssh-bastion-asset-select {
  min-width: 220px;
  max-width: 340px;
  height: 28px;
  padding: 0 8px;
  font-size: 12px;
}

.ssh-conn-type-switch {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  margin-bottom: 12px;
}

.ssh-type-pill {
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--ssh-border-soft);
  background: var(--ssh-item-bg);
  color: var(--ssh-text-main);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.ssh-type-pill.active {
  border-color: var(--ssh-accent);
  background: var(--ssh-accent);
  color: #ffffff;
}

.ssh-bastion-config-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  margin: 8px 0 12px;
  border-radius: 10px;
  border: 1px solid var(--ssh-border-soft);
  background: var(--ssh-item-bg);
}

.ssh-bastion-config-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--ssh-text-strong);
}

.ssh-totp-preview-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--ssh-border-soft);
  background: var(--ssh-input-bg);
  font-size: 12px;
}

.ssh-totp-preview-label {
  color: var(--ssh-text-muted);
}

.ssh-totp-preview-code {
  font-family: Consolas, "Courier New", monospace;
  font-size: 16px;
  letter-spacing: 2px;
  color: var(--ssh-accent-strong);
}

.ssh-totp-preview-ttl {
  margin-left: auto;
  color: var(--ssh-text-soft);
}

.ssh-totp-preview-error {
  color: var(--ssh-danger);
}

.ssh-mfa-overlay {
  z-index: 1400;
}

.ssh-mfa-prompt-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  margin-bottom: 12px;
  border-radius: 8px;
  border: 1px solid var(--ssh-border-soft);
  background: var(--ssh-item-bg);
}

.ssh-mfa-kind-tag {
  align-self: flex-start;
  padding: 2px 8px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 700;
  background: #2563eb;
  color: #ffffff;
}

.ssh-mfa-kind-tag[data-kind='sms'] {
  background: #d97706;
}

.ssh-mfa-prompt-text {
  font-size: 13px;
  font-family: Consolas, "Courier New", monospace;
  color: var(--ssh-text-strong);
  word-break: break-word;
}

.ssh-mfa-countdown {
  font-size: 12px;
  color: var(--ssh-text-muted);
}

.ssh-import-dialog {
  width: min(760px, 92vw);
  max-height: 86vh;
  display: flex;
  flex-direction: column;
}

.ssh-import-file-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
}

.ssh-import-file-meta {
  font-size: 12px;
  color: var(--ssh-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ssh-import-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 12px;
}

.ssh-import-mode-row {
  display: flex;
  align-items: center;
  gap: 18px;
}

.ssh-radio-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--ssh-text-strong);
  cursor: pointer;
}

.ssh-import-preview-wrap {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--ssh-border-soft);
  border-radius: 8px;
  overflow: hidden;
  margin-bottom: 12px;
  min-height: 120px;
  max-height: 240px;
}

.ssh-import-preview-head,
.ssh-import-preview-row {
  display: grid;
  grid-template-columns: 110px minmax(200px, 1.4fr) 125px minmax(110px, 1fr);
  gap: 8px;
  padding: 6px 10px;
  font-size: 12px;
  align-items: center;
}

.ssh-import-preview-head {
  background: var(--ssh-item-bg);
  border-bottom: 1px solid var(--ssh-border-soft);
  font-weight: 700;
  color: var(--ssh-text-strong);
}

.ssh-import-preview-list {
  overflow-y: auto;
  background: var(--ssh-input-bg);
}

.ssh-import-preview-row {
  border-bottom: 1px solid var(--ssh-border-soft);
}

.ssh-import-preview-row:last-child {
  border-bottom: none;
}

.ssh-import-cell {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ssh-text-main);
}

.ssh-import-cell.strong {
  font-weight: 600;
  color: var(--ssh-text-strong);
}

.ssh-import-cell.mono {
  font-family: Consolas, "Courier New", monospace;
}

.ssh-import-cell.muted {
  color: var(--ssh-text-muted);
}
</style>
