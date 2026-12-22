/**
 * dsh-session-deleter — 浏览器侧（Client half，__ModuleLoader__ CJS-factory 形式，
 * 零构建、零依赖，只 require('react')）。
 *
 * 职责：在会话列表行的右键菜单里追加「删除会话」项（danger，置底）。点击后弹出
 * 确认框，确认后通过 connection.rpc 直连主机端 Remote 端点
 * `sessionDeleter/deleteSession` 执行彻底删除；主机删完后会广播
 * api-session/removed，侧边栏实时移除该行（无需 F5）。
 *
 * v0.4.2 原生化：确认框不再是 window.confirm（浏览器原生框，无主题、字体不一致），
 * 提示不再是手挂 document.body 的硬编码颜色 div。两者改为注册在 `shell.overlay`
 * 原生浮层槽位里的一个常驻 React 组件：
 *   - 确认框复制 dsh-client-ui-primitives 的 Modal + RiskConfirmation 行为：
 *     页面遮罩（不涂原生标题栏）、居中卡片、警告色标题图标、取消(outline)/确认
 *     (primary) 按钮、useModalLayer 的焦点管理（进入/恢复焦点、Escape、Tab 圈围、
 *     IME 组字保护）、reduced-motion 降级；初始焦点落在「取消」（安全默认）。
 *   - 提示复制 Toast 行为：顶部居中深色横幅（明暗主题同表面）、role="alert"、
 *     hold + fade 生命周期、成功=绿色对勾 / 失败=琥珀警告图标。
 * 按 dsh-doc practices：不得 require primitives 包本身（会无预告变化），故抄改其
 * markup/CSS/行为到本插件 dsd- 类名前缀下，只保留 --dsw-alias-* 与 --dsw-* 主题
 * token 引用（token 改名只会降级外观、不会破坏渲染，且明暗主题自动适配）。
 *
 * 保护（不变）：
 *   - "当前对话"红线由本端按主面板正在查看的会话（uiWorkspace.selection）判定：
 *     正在查看的会话不显示删除项，点击时二次校验；
 *   - 空闲的旧会话（即使仍驻留宿主内存）可以删除——宿主端只负责在删除前把
 *     running 的 turn 停掉并等写屏障 flush，保证数据安全；
 *   - 删除是不可恢复的永久操作，必须经过确认框。
 */
window.__ModuleLoader__.load({
  id: 'dsh-session-deleter',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    var React = require('react')
    var h = React.createElement
    var useState = React.useState
    var useEffect = React.useEffect
    var useLayoutEffect = React.useLayoutEffect
    var useRef = React.useRef

    // ══ 抄自 dsh-client-ui-primitives（focus.ts / keyboard-composition.ts /
    //    useModalLayer.ts），行为保持一致，仅去掉本插件用不到的导出 ══

    /** focus.ts — focusWithoutRing：自动焦点不显 ring，键盘导航或 blur 后恢复。 */
    var focusReleases = new WeakMap()
    var navigationKeys = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'])
    function focusWithoutRing(element, options) {
      var prev = focusReleases.get(element)
      if (prev) prev()
      var release = function () {
        element.removeAttribute('data-dsh-automatic-focus')
        element.removeEventListener('blur', release)
        element.removeEventListener('keydown', navigate, true)
        focusReleases.delete(element)
      }
      var navigate = function (event) {
        if (!event.isComposing && !event.ctrlKey && !event.altKey && !event.metaKey && navigationKeys.has(event.key)) release()
      }
      focusReleases.set(element, release)
      element.setAttribute('data-dsh-automatic-focus', '')
      element.addEventListener('blur', release)
      element.addEventListener('keydown', navigate, true)
      element.focus(options)
      if (!element.matches(':focus')) release()
    }

    /** keyboard-composition.ts — observeComposition：组字期间的按键保护。 */
    function observeComposition(document) {
      var composing = false
      var ended = false
      var start = function () { composing = true }
      var end = function () { composing = false; ended = true }
      var release = function () { ended = false }
      var blur = function () { composing = false; ended = false }
      document.addEventListener('compositionstart', start, true)
      document.addEventListener('compositionend', end, true)
      document.addEventListener('keyup', release, true)
      if (document.defaultView) document.defaultView.addEventListener('blur', blur)
      return {
        guards: function (event) {
          // IME 229 兜底覆盖没有 isComposing 的引擎（与上游一致）。
          var guarded = composing || ended || event.isComposing || event.keyCode === 229
          ended = false
          return guarded
        },
        dispose: function () {
          document.removeEventListener('compositionstart', start, true)
          document.removeEventListener('compositionend', end, true)
          document.removeEventListener('keyup', release, true)
          if (document.defaultView) document.defaultView.removeEventListener('blur', blur)
        },
      }
    }

    /** useModalLayer.ts — 顶层 modal 独占 Escape/Tab，关闭后恢复原焦点。 */
    var menuPopupSelector = '[data-menu-popup], [role="menu"]'
    var modalLayers = new WeakMap()
    var focusableSelector = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]'

    function isBehindModal(anchor) {
      if (anchor === null) return false
      var stack = modalLayers.get(anchor.ownerDocument)
      var top = stack && stack.length ? stack[stack.length - 1] : undefined
      return top !== undefined && !top.element.contains(anchor)
    }

    function useModalLayer(dialog, open, onClose) {
      var close = useRef(onClose)
      var pendingRestore = useRef(undefined)
      close.current = onClose
      useLayoutEffect(function () {
        var target = pendingRestore.current
        pendingRestore.current = undefined
        var element = dialog.current
        // 只恢复留在本 dialog 内的焦点，尊重 owner 选定的目标。
        if (!open && element && element.contains(element.ownerDocument.activeElement)
          && target && target.isConnected && !target.closest('[inert], [hidden]') && !isBehindModal(target)) {
          focusWithoutRing(target, { preventScroll: true })
        }
        if (!open || element === null) return
        var document = element.ownerDocument
        var composition = observeComposition(document)
        var previous = document.activeElement
        var stack = modalLayers.get(document) || []
        modalLayers.set(document, stack)
        var layer = { element: element, close: function () { close.current() } }
        stack.push(layer)
        var initial = element.querySelector('[data-modal-autofocus]')
          || element.querySelector(focusableSelector) || element
        if (!element.contains(document.activeElement)) focusWithoutRing(initial)
        var keydown = function (event) {
          var composing = composition.guards(event)
          if (stack[stack.length - 1] !== layer || event.defaultPrevented || composing
            || event.ctrlKey || event.altKey || event.metaKey) return
          if (event.key === 'Escape' && !event.shiftKey) {
            event.preventDefault()
            if (!event.repeat) close.current()
          }
          if (event.key !== 'Tab') return
          // Portal 出去的菜单自己持有焦点时不抢 Tab。
          if (document.activeElement && document.activeElement.closest(menuPopupSelector)) return
          var items = Array.prototype.slice.call(element.querySelectorAll(focusableSelector))
            .filter(function (item) { return !item.closest('[inert], [hidden]') })
          var first = items[0] || element
          var last = items[items.length - 1] || element
          var atEdge = event.shiftKey ? document.activeElement === first : document.activeElement === last
          if (document.activeElement === element || !element.contains(document.activeElement) || atEdge) {
            event.preventDefault()
            var next = event.shiftKey ? last : first
            next.focus()
          }
        }
        document.addEventListener('keydown', keydown)
        return function () {
          composition.dispose()
          var wasTop = stack[stack.length - 1] === layer
          stack.splice(stack.indexOf(layer), 1)
          document.removeEventListener('keydown', keydown)
          if (stack.length === 0) modalLayers.delete(document)
          if (wasTop) {
            var restore = (previous instanceof HTMLElement && previous.isConnected)
              ? previous
              : (stack.length ? stack[stack.length - 1].element : undefined)
            if (restore !== undefined) {
              pendingRestore.current = restore
              focusWithoutRing(restore)
            }
          }
        }
      }, [dialog, open])
    }

    // ══ 内联图标（currentColor 随主题；风格对齐 primitives 的 outline 系图标） ══

    function iconWarning(size) {
      return h('svg', {
        viewBox: '0 0 18 18', width: size, height: size, 'aria-hidden': true, focusable: 'false',
      },
        h('path', { d: 'M9 2.4 16.3 15.4 H1.7 Z', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4', 'stroke-linejoin': 'round' }),
        h('path', { d: 'M9 7v3.4', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4', 'stroke-linecap': 'round' }),
        h('circle', { cx: '9', cy: '13.1', r: '0.95', fill: 'currentColor' }),
      )
    }

    function iconClose() {
      return h('svg', {
        viewBox: '0 0 14 14', width: 14, height: 14, 'aria-hidden': true, focusable: 'false',
      },
        h('path', { d: 'M3.4 3.4 10.6 10.6 M10.6 3.4 3.4 10.6', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.3', 'stroke-linecap': 'round' }),
      )
    }

    function iconCheckCircle() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': true, focusable: 'false',
      },
        h('circle', { cx: '8', cy: '8', r: '6.4', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.3' }),
        h('path', { d: 'M5.1 8.3 7.2 10.4 10.9 5.9', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.3', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
      )
    }

    // ══ 样式：抄 Modal / RiskConfirmation / Button / Toast 的 module.css，
    //    类名统一 dsd- 前缀，只保留主题 token 引用（明暗主题自动适配） ══

    var OVERLAY_CSS = `
.dsd-modal-root { pointer-events: auto; position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; padding: max(24px, var(--dsh-frame-overlay-top, 24px)) 24px; }
.dsd-modal-mask { position: absolute; inset: var(--dsh-frame-chrome-top, 0px) 0 0; backdrop-filter: var(--dsw-mask-blur); }
.dsd-modal-mask::after { content: ''; position: absolute; inset: 0; background: var(--dsw-alias-bg-mask-1); animation: dsd-modal-enter var(--ds-transition-duration) var(--ds-ease-in-out); }
.dsd-modal-dialog { box-sizing: border-box; position: relative; z-index: 1; display: flex; flex-direction: column; gap: 20px; width: min(440px, 100%); max-height: 100%; padding: 0 0 24px; overflow: hidden; border: 0; border-radius: var(--dsw-radius-panel); background: var(--dsw-alias-bg-layer-2); box-shadow: var(--dsw-elevation-prominent); animation: dsd-modal-enter var(--ds-transition-duration) var(--ds-ease-in-out); }
@supports (height: 100dvh) { .dsd-modal-dialog { max-height: calc(100dvh - 48px); } }
@keyframes dsd-modal-enter { from { opacity: 0; } to { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .dsd-modal-mask::after, .dsd-modal-dialog { animation: none; } }
.dsd-modal-dialog:focus { outline: none; }
.dsd-modal-content { display: flex; flex-direction: column; width: 100%; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
.dsd-modal-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 22px 24px 12px; }
.dsd-modal-title { margin: 0; display: flex; align-items: flex-start; gap: 8px; font-size: 16px; line-height: 24px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.dsd-modal-warning-icon { flex: none; margin-top: 3px; color: var(--dsw-alias-state-warn-primary); }
.dsd-modal-close { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; border: none; border-radius: var(--dsw-radius-sm); background: transparent; cursor: pointer; color: var(--dsw-alias-label-secondary); }
@media (hover: hover) { .dsd-modal-close:hover { background: var(--dsw-alias-interactive-bg-hover); } }
.dsd-modal-description { margin: 0; padding: 0 24px; font-size: 14px; line-height: 22px; font-weight: 400; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; white-space: pre-line; }
.dsd-modal-footer { display: flex; align-items: center; justify-content: flex-end; gap: 8px; padding: 0 24px; }
.dsd-btn { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 36px; border: none; border-radius: var(--dsw-radius-md); cursor: pointer; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-primary); background: transparent; padding: 0 14px; font-family: inherit; }
.dsd-btn:disabled { cursor: not-allowed; opacity: 0.4; }
.dsd-btn-primary { min-width: 136px; background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); }
.dsd-btn-outline { min-width: 72px; border: 0.5px solid transparent; background: transparent; box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsh-button-outline-color, var(--dsw-alias-border-l3)); }
@media (hover: hover) {
  .dsd-btn-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }
  .dsd-btn-outline:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
}
.dsd-toast { position: fixed; top: 40px; left: 50%; z-index: 1100; pointer-events: none; display: flex; align-items: center; gap: 10px; width: max-content; max-width: min(640px, calc(100vw - 48px)); padding: 12px 16px; border-radius: var(--dsw-radius-lg); background: var(--dsw-alias-toast-bg); color: var(--dsw-alias-toast-label); font-size: 14px; line-height: 22px; box-shadow: var(--dsw-shadow-lv3); transform: translateX(-50%); animation: dsd-toast-in 160ms ease-out, dsd-toast-fade 1000ms ease var(--dsh-toast-hold, 3000ms) forwards; }
.dsd-toast-icon { display: grid; place-items: center; flex: none; color: var(--dsw-alias-state-warn-label); }
.dsd-toast-icon-success { color: var(--dsw-alias-state-success-primary); }
.dsd-toast-text { min-width: 0; overflow-wrap: anywhere; }
@keyframes dsd-toast-in { from { opacity: 0; transform: translate(-50%, -6px); } to { opacity: 1; transform: translate(-50%, 0); } }
@keyframes dsd-toast-fade { to { opacity: 0; visibility: hidden; } }
@media (prefers-reduced-motion: reduce) { .dsd-toast { animation: dsd-toast-fade 1000ms ease var(--dsh-toast-hold, 3000ms) forwards; } }
`

    // ══ 浮层 store：确认框的 promise 桥 + 提示队列（命令式菜单 → 声明式组件） ══

    function createOverlayStore() {
      var confirmListeners = []
      var toastListeners = []
      var confirmRequest = null // { title, description, okLabel, cancelLabel, closeLabel, settle }
      var toastItem = null      // { id, text, tone, holdMs }
      var toastSeq = 0
      var toastTimer = null
      var FADE_MS = 1000 // 与 Toast.tsx 的 FADE_MS 及样式表 fade 时长一致

      function notify(listeners) {
        for (var i = 0; i < listeners.length; i++) listeners[i]()
      }
      return {
        getConfirm: function () { return confirmRequest },
        subscribeConfirm: function (fn) {
          confirmListeners.push(fn)
          return function () { confirmListeners = confirmListeners.filter(function (f) { return f !== fn }) }
        },
        /** 打开确认框并返回 promise：true=确认删除，false=取消/Esc/遮罩/关闭钮。 */
        askConfirm: function (request) {
          return new Promise(function (resolve) {
            // 防御：已有未决确认框时先按取消结清，避免悬挂。
            if (confirmRequest && confirmRequest.settle) confirmRequest.settle(false)
            var req = Object.assign({ settle: resolve }, request)
            confirmRequest = req
            notify(confirmListeners)
          })
        },
        settleConfirm: function (ok) {
          if (!confirmRequest) return
          var settle = confirmRequest.settle
          confirmRequest = null
          notify(confirmListeners)
          if (settle) settle(ok)
        },
        getToast: function () { return toastItem },
        subscribeToast: function (fn) {
          toastListeners.push(fn)
          return function () { toastListeners = toastListeners.filter(function (f) { return f !== fn }) }
        },
        /** 顶部横幅提示：hold 后 fade 1s 再卸载；同文案重放靠组件按 id 重挂载。 */
        pushToast: function (text, tone, holdMs) {
          toastSeq += 1
          toastItem = { id: toastSeq, text: text, tone: tone, holdMs: holdMs }
          notify(toastListeners)
          if (toastTimer) clearTimeout(toastTimer)
          toastTimer = setTimeout(function () {
            toastTimer = null
            toastItem = null
            notify(toastListeners)
          }, holdMs + FADE_MS)
        },
        /** 插件卸载时清理（v0.4.3 审查 L1）：停提示定时器、结清未决确认框，防悬空。 */
        dispose: function () {
          if (toastTimer) { clearTimeout(toastTimer); toastTimer = null }
          toastItem = null
          if (confirmRequest) {
            var pending = confirmRequest
            confirmRequest = null
            notify(confirmListeners)
            if (pending.settle) pending.settle(false)
          }
        },
      }
    }

    /** 订阅 store 切片的小 hook（get 同步初值，subscribe 推更新）。 */
    function useStoreValue(get, subscribe) {
      var state = useState(get)
      useEffect(function () {
        state[1](get())
        return subscribe(function () { state[1](get()) })
      }, [])
      return state[0]
    }

    // ══ 确认框组件（Modal + RiskConfirmation 形态：warning 标题、outline 取消、
    //    primary 确认；初始焦点在取消——不可恢复操作的安全默认） ══

    function ConfirmDialog(props) {
      var req = props.req
      var cancel = function () { props.store.settleConfirm(false) }
      return h('div', { className: 'dsd-modal-root', role: 'presentation' },
        h('div', { className: 'dsd-modal-mask', 'aria-hidden': true, onClick: cancel }),
        h('div', {
          ref: props.dialogRef,
          tabIndex: -1,
          className: 'dsd-modal-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': req.title,
        },
          h('div', { className: 'dsd-modal-content' },
            h('div', { className: 'dsd-modal-header' },
              h('h2', { className: 'dsd-modal-title' },
                h('span', { className: 'dsd-modal-warning-icon', 'aria-hidden': true }, iconWarning(18)),
                req.title,
              ),
              h('button', {
                type: 'button', className: 'dsd-modal-close', 'aria-label': req.closeLabel, onClick: cancel,
              }, iconClose()),
            ),
            req.description
              ? h('p', { className: 'dsd-modal-description' }, req.description)
              : null,
          ),
          h('div', { className: 'dsd-modal-footer' },
            h('button', {
              type: 'button', className: 'dsd-btn dsd-btn-outline', 'data-modal-autofocus': '', onClick: cancel,
            }, req.cancelLabel),
            h('button', {
              type: 'button', className: 'dsd-btn dsd-btn-primary',
              onClick: function () { props.store.settleConfirm(true) },
            }, req.okLabel),
          ),
        ),
      )
    }

    /** 常驻浮层宿主：样式 + 确认框 + 提示，注册在 shell.overlay 原生浮层槽。 */
    function makeOverlayHost(store) {
      return function OverlayHost() {
        var confirmReq = useStoreValue(store.getConfirm, store.subscribeConfirm)
        var toast = useStoreValue(store.getToast, store.subscribeToast)
        var dialogRef = useRef(null)
        // Escape / 应用关闭命令 → 取消（useModalLayer 顶层独占）。
        useModalLayer(dialogRef, !!confirmReq, function () { store.settleConfirm(false) })
        return h(React.Fragment, null,
          h('style', null, OVERLAY_CSS),
          confirmReq
            ? h(ConfirmDialog, { req: confirmReq, store: store, dialogRef: dialogRef })
            : null,
          toast
            ? h('div', {
              key: toast.id, // 按展示序号重挂载，重放同一文案时动画重启
              className: 'dsd-toast',
              role: 'alert',
              style: { '--dsh-toast-hold': toast.holdMs + 'ms' },
            },
              h('span', {
                className: toast.tone === 'success' ? 'dsd-toast-icon dsd-toast-icon-success' : 'dsd-toast-icon',
                'aria-hidden': true,
              }, toast.tone === 'success' ? iconCheckCircle() : iconWarning(16)),
              h('span', { className: 'dsd-toast-text' }, toast.text),
            )
            : null,
        )
      }
    }

    // ══ 既有业务逻辑：字典、红线判定、右键菜单、RPC、删除流 ══

    var NS = 'sessionDelete'
    var zh = {
      'menu.delete': '删除会话',
      'confirm.title': '删除会话',
      'confirm.desc': '将永久删除该会话的全部内容（消息、附件、工作区记录）。此操作不可恢复。',
      'confirm.ok': '永久删除',
      'confirm.cancel': '取消',
      'confirm.close': '关闭',
      'success.deleted': '会话已删除',
      'success.purged': '会话残留已清理',
      'error.failed': '删除失败',
      'error.rpc': 'RPC 通道不可用（连接未就绪）',
      'error.partial': '以下位置删除失败：%s。请稍后再次右键「删除会话」重试；若仍失败，重启应用后再试。',
      'error.current': '不能删除当前正在查看的会话，请切换到别的会话后再删。',
    }
    var en = {
      'menu.delete': 'Delete session',
      'confirm.title': 'Delete session',
      'confirm.desc': 'This permanently deletes all session data (messages, attachments, workspace record). It cannot be undone.',
      'confirm.ok': 'Delete forever',
      'confirm.cancel': 'Cancel',
      'confirm.close': 'Close',
      'success.deleted': 'Session deleted',
      'success.purged': 'Session residue purged',
      'error.failed': 'Delete failed',
      'error.rpc': 'RPC channel unavailable (connection not ready)',
      'error.partial': 'These locations failed to delete: %s. Use Delete session again to retry; if it still fails, restart the app.',
      'error.current': 'You cannot delete the session you are currently viewing. Switch to another first.',
    }

    /** 主面板正在查看的会话 id（当前对话红线）；子 agent 视图返回其宿主会话；未知返回 null。 */
    function viewedSessionId(ctx) {
      try {
        var uw = ctx.get('uiWorkspace')
        var snap = uw && uw.selection && typeof uw.selection.getSnapshot === 'function' ? uw.selection.getSnapshot() : null
        if (!snap) return null
        if (typeof snap.sessionId === 'string' && snap.sessionId) return snap.sessionId
        if (typeof snap.subagentAddress === 'string' && snap.subagentAddress) {
          var m = snap.subagentAddress.match(/^session-[0-9a-f-]+/i)
          if (m) return m[0]
        }
      } catch (e) { /* 未知：返回 null，交由确认框兜底 */ }
      return null
    }

    function apply(ctx) {
      var store = createOverlayStore()

      // 顶部横幅提示（原生 Toast 形态）：hold 随文案长度伸缩，与旧版节奏一致。
      function toast(text, ok) {
        var hold = Math.min(2600 + String(text).length * 40, 9000)
        store.pushToast(text, ok ? 'success' : 'warning', hold)
      }

      // 1) 字典
      ctx.effect(
        () => ctx.locale.register(NS, { zh: zh, en: en }),
        'session-deleter: dictionaries',
      )
      var t = ctx.locale.bind(NS)

      // 2) 右键菜单项
      ctx.effect(() =>
        ctx.contextMenus.register({
          id: 'session.delete',
          target: 'session',
          order: 700, // 在内置 archive(600) 之后
          observe: function () {
            return [ctx.locale]
          },
          resolve: function (target) {
            var sessionId = target.sessionId
            // "当前对话"红线：主面板正在查看的会话 → 置灰（不可点）
            var isViewed = viewedSessionId(ctx) === sessionId
            return [
              {
                id: 'delete',
                label: t('menu.delete'),
                danger: true,
                disabled: isViewed,
                separatorBefore: true,
                afterContent: true,
                run: function () {
                  return deleteSession(target)
                },
              },
            ]
          },
        }),
        'session-deleter: context menu',
      )

      // 3) 常驻浮层：确认框 + 提示（shell.overlay 原生浮层槽，整窗一层、无 replace 风险）
      ctx.effect(
        () => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'session-deleter-overlay',
          order: 100,
        }, makeOverlayHost(store))),
        'session-deleter: overlay host',
      )

      // 4) 浮层 store 生命周期（v0.4.3 审查 L1）：卸载时清定时器、结清未决确认框。
      ctx.effect(function () {
        return function () { store.dispose() }
      }, 'session-deleter: overlay store dispose')

      async function deleteSession(target) {
        var sessionId = target.sessionId
        var title = (target.displayTitle || sessionId).slice(0, 40)
        // 红线兜底：当前正在查看的会话不可删（菜单已置灰，这里防竞态）
        if (viewedSessionId(ctx) === sessionId) {
          toast(t('error.current'), false)
          return
        }
        // 原生确认框（替代 window.confirm）：标题 + 描述 + 会话名，取消/Esc 静默返回。
        var confirmed = await store.askConfirm({
          title: t('confirm.title'),
          description: t('confirm.desc') + '\n\n「' + title + '」',
          okLabel: t('confirm.ok'),
          cancelLabel: t('confirm.cancel'),
          closeLabel: t('confirm.close'),
        })
        if (!confirmed) return
        // 确认框打开期间主视图可能切换；发起 RPC 前再校验一次红线。
        if (viewedSessionId(ctx) === sessionId) {
          toast(t('error.current'), false)
          return
        }
        var result = await call('deleteSession', { sessionId: sessionId })
        if (result === null) return
        if (result.ok) {
          // 主机端 v0.3.0 起把"软提示"(warnings) 与"硬失败"(errors) 分开返回。
          // 部分失败必须明示，不能报"已删除"误导用户。
          var v = result.value || {}
          if (Array.isArray(v.errors) && v.errors.length) {
            toast(t('error.partial').replace('%s', v.errors.join('、')), false)
            return
          }
          // 成功即"已删除"。宿主会在下次启动自动清掉退出时可能重写的孤儿投影行，
          // 用户无需任何后续操作（不要再提示"重启再删一遍"——会话已不可见，无从右键）。
          toast(t('success.deleted') + '：' + title, true)
          return
        }
        // 未找到任何痕迹时，尝试清理可能的运行中 GUI 写回残留
        if (result.error && result.error.code === 'session/not-found') {
          var purged = await call('purgeSession', { sessionId: sessionId })
          if (purged && purged.ok) {
            var pv = purged.value || {}
            if (Array.isArray(pv.errors) && pv.errors.length) {
              toast(t('error.partial').replace('%s', pv.errors.join('、')), false)
              return
            }
            toast(t('success.purged') + '：' + title, true)
            return
          }
        }
        toast(t('error.failed') + '：' + (result.error && result.error.message ? result.error.message : 'unknown'), false)
      }

      function call(method, payload) {
        var connection = ctx.get('connection')
        if (!connection || !connection.rpc || typeof connection.rpc.call !== 'function') {
          toast(t('error.rpc'), false)
          return Promise.resolve(null)
        }
        // 主机端参数 wire 字段是 request（见 manifest），故按 { args: { request: ... } } 发送。
        return connection.rpc
          .call('/api', 'sessionDeleter/' + method, { args: { request: payload } })
          .catch(function (error) {
            toast('RPC 调用失败：' + (error && error.message ? error.message : String(error)), false)
            return null
          })
      }
    }

    exports.apply = apply
    exports.name = 'dsh-session-deleter-client'
    exports.inject = ['contextMenus', 'locale', 'connection', 'slots']
    return module.exports
  },
})