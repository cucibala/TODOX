import { defineStore } from 'pinia'
import { ref } from 'vue'

export const useAppStore = defineStore('app', () => {
  // 状态
  const isAlwaysOnTop = ref(true)
  const showLockScreen = ref(false)
  const currentPage = ref('home') // 'home' | 'settings' | 'chat' | 'document' | 'password-vault' | 'ssh' | 'bastion' | 'tools'
  const isAppReady = ref(false) // 应用是否初始化完成
  const isQuickInputMode = ref(new URLSearchParams(window.location.search).get('quick') === '1')

  // Toast
  const toastMessage = ref('')
  const toastType = ref('info') // 'info' | 'success' | 'warning' | 'error'
  const toastDuration = ref(3200)
  const showToast = ref(false)
  const toastQueue = ref([])
  const toastId = ref(0)
  const activeToasts = ref([])
  const quickProjectAssistantEnabled = ref(false)

  // 对话框
  const showSubtaskDialog = ref(false)
  const showConfirmDialog = ref(false)
  const showProjectDialog = ref(false)
  const showPasswordDialog = ref(false)
  const showApiKeyDialog = ref(false)
  const showDoubaoConfigDialog = ref(false)
  const showSubtaskSuggestionDialog = ref(false)
  const showAILoadingDialog = ref(false)
  const showImageViewer = ref(false)
  const showAISummaryDialog = ref(false)

  // 全局聊天状态指示器
  const showChatStatusIndicator = ref(false)
  const chatStatusText = ref('')

  // AI 模型选择（默认值会在初始化时自动设置）
  const currentAIModel = ref('deepseek') // 'deepseek' | 'doubao'

  // 思考模式（是否使用推理模型）
  const enableReasoningMode = ref(false) // 默认关闭

  // 确认对话框配置
  const confirmMessage = ref('')
  const confirmResolve = ref(null)

  // 图片查看器
  const viewerImageSrc = ref('')

  // AI 总结内容
  const aiSummaryContent = ref('')

  // 侧边栏折叠状态
  const isSidebarCollapsed = ref(false)

  // MCP 界面联动状态
  const lastMcpUiEvent = ref(null)
  const mcpLiveActivity = ref(null)
  let mcpEventSeq = 0
  let mcpActivityTimer = null

  function recordMcpUiEvent(payload = {}) {
    mcpEventSeq += 1
    const eventRecord = {
      ...payload,
      seq: mcpEventSeq,
      receivedAt: Date.now()
    }
    lastMcpUiEvent.value = eventRecord

    if (payload.summary) {
      mcpLiveActivity.value = {
        summary: String(payload.summary),
        toolName: String(payload.toolName || ''),
        action: String(payload.action || ''),
        timestamp: Date.now()
      }
      if (mcpActivityTimer) {
        clearTimeout(mcpActivityTimer)
      }
      mcpActivityTimer = setTimeout(() => {
        mcpLiveActivity.value = null
      }, 6500)
    }
  }

  // 获取 electronAPI
  const electronAPI = window.electronAPI

  // 初始化
  async function init() {
    // 初始化由 main.js 完成
  }

  // 检查启动时密码保护
  async function checkPasswordOnStartup() {
    if (isQuickInputMode.value) {
      showLockScreen.value = false
      return
    }
    const result = await electronAPI.hasPassword()
    if (result.hasPassword) {
      showLockScreen.value = true
    }
  }

  // 监听模式变化
  function listenModeChanges() {
    // 监听置顶状态变化
    electronAPI.onAlwaysOnTopChanged((onTop) => {
      isAlwaysOnTop.value = onTop
    })

    // 监听系统锁屏，仅在系统锁屏时自动锁定
    electronAPI.onSystemScreenLocked?.(async () => {
      if (showLockScreen.value || isQuickInputMode.value) {
        return
      }

      const result = await electronAPI.hasPassword()
      if (result.hasPassword) {
        showLockScreen.value = true
      }
    })

    // 监听快捷输入模式变化
    electronAPI.onQuickInputModeChanged?.((isQuick) => {
      setQuickInputMode(isQuick)
    })

    // 监听本地 MCP Agent 操作驱动界面变化
    electronAPI.onMcpUiEvent?.((payload) => {
      if (isQuickInputMode.value || !payload) return
      recordMcpUiEvent(payload)
      const userInTerminalPage = currentPage.value === 'bastion' || currentPage.value === 'ssh'
      if (payload.page && currentPage.value !== payload.page && (!userInTerminalPage || payload.forceSwitch)) {
        currentPage.value = payload.page
      }
    })
  }

  function normalizeToastMessage(message) {
    if (message instanceof Error) {
      return message.stack || message.message || '未知错误'
    }

    if (typeof message === 'string') {
      return message
    }

    if (message == null) {
      return ''
    }

    try {
      return JSON.stringify(message)
    } catch (error) {
      return String(message)
    }
  }

  function logToastToConsole(message, type) {
    const normalizedMessage = normalizeToastMessage(message)
    if (!normalizedMessage) return ''
    console.error(`[toast:${type || 'info'}] ${normalizedMessage}`)
    return normalizedMessage
  }

  // Toast 提示
  function toast(message, type = 'info', duration = 3200) {
    const normalizedMessage = logToastToConsole(message, type)
    if (!normalizedMessage) return
    toastQueue.value.push({
      message: normalizedMessage,
      type,
      duration: Math.max(1200, duration || 0)
    })
    dispatchToasts()
  }

  function dispatchToasts() {
    const maxActive = 4
    while (activeToasts.value.length < maxActive && toastQueue.value.length > 0) {
      const next = toastQueue.value.shift()
      if (!next) break
      const delay = activeToasts.value.length * 180
      activeToasts.value.push({
        id: toastId.value++,
        message: next.message,
        type: next.type || 'info',
        duration: next.duration || 3200,
        delay
      })
    }
  }

  function advanceToast(id) {
    activeToasts.value = activeToasts.value.filter(item => item.id !== id)
    dispatchToasts()
  }

  // 确认对话框
  function confirm(message) {
    return new Promise((resolve) => {
      confirmMessage.value = message
      confirmResolve.value = resolve
      showConfirmDialog.value = true
    })
  }

  function confirmDialogResult(result) {
    showConfirmDialog.value = false
    if (confirmResolve.value) {
      confirmResolve.value(result)
      confirmResolve.value = null
    }
  }

  // 图片查看器
  function viewImage(src) {
    viewerImageSrc.value = src
    showImageViewer.value = true
  }

  function closeImageViewer() {
    showImageViewer.value = false
  }

  // 窗口控制
  function minimizeWindow() {
    electronAPI.windowMinimize()
  }

  function closeWindow() {
    electronAPI.windowClose()
  }

  function toggleAlwaysOnTop() {
    electronAPI.toggleAlwaysOnTop()
  }

  function setQuickInputMode(isQuick) {
    isQuickInputMode.value = isQuick
    if (isQuick) {
      currentPage.value = 'chat'
      showLockScreen.value = false
    }
  }

  // 锁定/解锁
  async function lockApp() {
    const result = await electronAPI.hasPassword()
    if (!result.hasPassword) {
      showPasswordDialog.value = true
      return
    }
    showLockScreen.value = true
  }

  async function unlockApp(password) {
    if (!password) {
      return { success: false, error: '请输入密码' }
    }

    const result = await electronAPI.verifyPassword(password)
    if (result.success) {
      showLockScreen.value = false
      toast('解锁成功')
      return { success: true }
    } else {
      return { success: false, error: '密码错误，请重试' }
    }
  }

  return {
    // 状态
    isAlwaysOnTop,
    showLockScreen,
    currentPage,
    isAppReady,
    isQuickInputMode,
    toastMessage,
    toastType,
    toastDuration,
    showToast,
    toastQueue,
    toastId,
    activeToasts,
    quickProjectAssistantEnabled,
    showSubtaskDialog,
    showConfirmDialog,
    showProjectDialog,
    showPasswordDialog,
    showApiKeyDialog,
    showDoubaoConfigDialog,
    showSubtaskSuggestionDialog,
    showAILoadingDialog,
    showImageViewer,
    showAISummaryDialog,
    showChatStatusIndicator,
    chatStatusText,
    currentAIModel,
    enableReasoningMode,
    confirmMessage,
    viewerImageSrc,
    aiSummaryContent,
    isSidebarCollapsed,
    lastMcpUiEvent,
    mcpLiveActivity,

    // 方法
    init,
    checkPasswordOnStartup,
    listenModeChanges,
    recordMcpUiEvent,
    toast,
    advanceToast,
    confirm,
    confirmDialogResult,
    viewImage,
    closeImageViewer,
    minimizeWindow,
    closeWindow,
    toggleAlwaysOnTop,
    setQuickInputMode,
    lockApp,
    unlockApp
  }
})
