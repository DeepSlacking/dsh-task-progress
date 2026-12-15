/**
 * dsh-task-progress — browser half.
 *
 * Two occupants over the Host's `taskProgress` session projection:
 *  - `conversation.input.dock`: the running task's bar, phase, and next node
 *    above the composer, visible only while the task runs (plus a short
 *    completion hold). The bar shows the open turn's own 0–100%; every
 *    milestone the evaluator names during that turn becomes a node, and the
 *    milestone the page is showing right now is the outlined node at the head.
 *  - `sidebar.session.row.trailing`: a small progress ring on the session row,
 *    visible only for a running session and never for a finished one.
 *
 * Both read the projection the Host already publishes: the dock through the
 * session-scoped `useProjection` hook, the row through the session list's
 * projection store. The milestone rail arrives on the same read-only route as
 * the evaluator's estimates. No polling per component, no session-log folding
 * on the Client.
 */
window.__ModuleLoader__.load({
  id: '@deepslacker/dsh-task-progress',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    // Harness primitives are optional here: the module is injected by the Host
    // when the package declares it, and a plain shell may not have it, so the
    // plugin degrades to the caller-provided title instead of failing to load.
    const primitives = (() => {
      try {
        return require('@deepseek-ai/dsh-client-ui-primitives')
      } catch {
        return null
      }
    })()
    const DshTooltip = primitives !== null && primitives !== undefined
      && typeof primitives.Tooltip === 'function' ? primitives.Tooltip : null
    const DshSwitch = primitives !== null && primitives !== undefined
      && typeof primitives.Switch === 'function' ? primitives.Switch : null

    /** Wrap one anchor with the Harness' own tooltip when it is available. */
    function withTooltip(label, anchor, side = 'top', extra) {
      if (DshTooltip !== null) {
        if (typeof label !== 'string' || label === '') return anchor
        return h(DshTooltip, { label, side, portal: true, ...(extra ?? {}) }, anchor)
      }
      // A shell without the primitives still gets a hover hint.
      if (typeof label === 'string' && label !== '' && anchor !== null && typeof anchor === 'object'
        && typeof React.cloneElement === 'function') {
        return React.cloneElement(anchor, { title: label })
      }
      return anchor
    }

    /** A node's display number: the Host's stable seq when present. */
    function stepNumber(step, fallback) {
      const value = step !== null && step !== undefined ? Number(step.seq) : NaN
      return Number.isFinite(value) ? value : fallback
    }

    /** Whether a viewport-level card can be attached to the real document. */
    function canFloatTip() {
      try {
        return typeof document !== 'undefined' && document !== null
          && document.body !== null && document.body !== undefined
          && typeof document.createElement === 'function'
      } catch {
        return false
      }
    }

    let floatingTip = null
    let floatingTipAnchor = null
    let floatingTipModel = null
    let floatingTipListening = false

    /** Whether a computed color has no visible body (transparent). */
    function transparentColor(color) {
      const value = String(color ?? '').replace(/\s+/gu, '').toLowerCase()
      return value === '' || value === 'transparent' || value === 'rgba(0,0,0,0)'
    }

    /** Relative luminance (0 dark .. 1 light) of an rgb()/rgba()/hex color. */
    function luminanceOf(color) {
      const value = String(color ?? '')
      const rgb = /rgba?\(([^)]+)\)/u.exec(value)
      if (rgb !== null) {
        const parts = rgb[1].split(',').map(part => Number.parseFloat(part))
        if (parts.length < 3 || parts.slice(0, 3).some(part => !Number.isFinite(part))) return 0.5
        return (0.299 * parts[0] + 0.587 * parts[1] + 0.114 * parts[2]) / 255
      }
      const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/iu.exec(value.trim())
      if (hex === null) return 0.5
      return (0.299 * Number.parseInt(hex[1], 16) + 0.587 * Number.parseInt(hex[2], 16) + 0.114 * Number.parseInt(hex[3], 16)) / 255
    }

    /**
     * Resolve one theme value to a real computed color. The probe lives inside
     * the anchor's parent, so theme variables scoped to a wrapper are found
     * exactly where the real card sits.
     */
    function probeColor(host, declaration, property = 'color') {
      const probe = document.createElement('div')
      probe.setAttribute('aria-hidden', 'true')
      const base = 'position:fixed;left:-10000px;top:0;width:0;height:0;padding:0;margin:0;visibility:hidden;pointer-events:none;'
      probe.style.cssText = base + (property === 'background'
        ? `background:${declaration};`
        : property === 'border'
          ? `border:1px solid ${declaration};`
          : `color:${declaration};`)
      host.appendChild(probe)
      const computed = getComputedStyle(probe)
      const value = property === 'background'
        ? computed.backgroundColor
        : property === 'border' ? computed.borderTopColor : computed.color
      probe.remove()
      return String(value ?? '')
    }

    /**
     * Resolve the card palette from the theme around an anchor: the same
     * surface, label, border, success and bar colors the in-tree card uses,
     * so the floating copy keeps the theme's glass texture. A luminance check
     * covers themes that do not expose surface tokens.
     */
    function themeColorsFor(anchor) {
      const fallback = {
        surface: '#fff',
        text: '#1f2329',
        tertiary: 'rgba(31,35,41,.55)',
        secondary: 'rgba(31,35,41,.72)',
        border: 'rgba(0,0,0,.10)',
        success: '#16a34a',
        bar: '#2f6df6',
        fontFamily: '',
        letterSpacing: 'normal',
      }
      try {
        if (typeof getComputedStyle !== 'function') return fallback
        const host = anchor !== null && anchor !== undefined && anchor.parentElement !== null && anchor.parentElement !== undefined
          ? anchor.parentElement
          : document.body
        if (host === null || host === undefined || typeof host.appendChild !== 'function') return fallback
        // Restore the v0.8.0 card palette: overlay first, then layer-1.
        const overlay = probeColor(host, 'var(--dsw-alias-bg-overlay,transparent)', 'background')
        const layer1 = probeColor(host, 'var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,transparent))', 'background')
        const text = probeColor(host, 'var(--dsw-alias-label-primary,#1f2329)')
        const tertiary = probeColor(host, 'var(--dsw-alias-label-tertiary,#86909c)')
        const secondary = probeColor(host, 'var(--dsw-alias-label-secondary,#4e5969)')
        const borderL1 = probeColor(host, 'var(--dsw-alias-border-l1,transparent)', 'border')
        const borderL2 = probeColor(host, 'var(--dsw-alias-border-l2,transparent)', 'border')
        const success = probeColor(host, 'var(--dsw-alias-state-success-primary,#16a34a)')
        const bar = probeColor(host, 'var(--dtp-bar-color,var(--dsw-alias-state-business-primary,#2f6df6))')
        const anchorStyle = typeof getComputedStyle === 'function' && anchor !== null && anchor !== undefined
          ? getComputedStyle(anchor) : null
        const fontFamily = anchorStyle !== null && typeof anchorStyle.fontFamily === 'string' ? anchorStyle.fontFamily : ''
        const letterSpacing = anchorStyle !== null && typeof anchorStyle.letterSpacing === 'string' && anchorStyle.letterSpacing !== ''
          ? anchorStyle.letterSpacing : 'normal'
        const textValue = transparentColor(text) ? fallback.text : text
        const darkTheme = luminanceOf(textValue) > 0.55
        const pick = (value, fallbackValue) => transparentColor(value) ? fallbackValue : value
        const surface = transparentColor(overlay) ? layer1 : overlay
        const border = !transparentColor(borderL1)
          ? borderL1
          : (!transparentColor(borderL2) ? borderL2 : (darkTheme ? 'rgba(255,255,255,.16)' : fallback.border))
        return {
          surface: surface ?? (darkTheme ? 'rgba(20,27,44,.97)' : fallback.surface),
          text: textValue,
          tertiary: pick(tertiary, darkTheme ? 'rgba(255,255,255,.62)' : fallback.tertiary),
          secondary: pick(secondary, darkTheme ? 'rgba(255,255,255,.75)' : fallback.secondary),
          border,
          success: pick(success, fallback.success),
          bar: pick(bar, fallback.bar),
          fontFamily,
          letterSpacing,
        }
      } catch {
        return fallback
      }
    }

    /**
     * Show one node card above an anchor, outside every themed container but
     * with the same glass surface, typography and spacing as the in-tree card.
     * Colors are resolved from the active theme on every show.
     */
    function showFloatingTip(model, rect, anchor) {
      try {
        if (!canFloatTip() || rect === null || rect === undefined) return
        floatingTipAnchor = anchor
        floatingTipModel = model
        if (floatingTip === null) {
          floatingTip = document.createElement('div')
          floatingTip.setAttribute('role', 'tooltip')
          floatingTip.style.cssText = [
            'position:fixed', 'z-index:2147483000', 'pointer-events:none',
            'display:none', 'flex-direction:column', 'gap:3px',
            'width:max-content', 'max-width:280px', 'padding:8px 10px',
            'border-radius:10px', 'font-size:12px', 'line-height:1.5',
            'text-align:left', 'white-space:normal',
          ].join(';')
          document.body.appendChild(floatingTip)
        }
        const colors = themeColorsFor(anchor)
        // v0.8.0 used an unblurred overlay surface; clear older inline styles.
        floatingTip.style.backdropFilter = 'none'
        floatingTip.style.background = colors.surface
        floatingTip.style.color = colors.text
        floatingTip.style.border = `0.5px solid ${colors.border}`
        floatingTip.style.boxShadow = '0 8px 28px rgba(0,0,0,.18)'
        // The in-tree card inherited the surrounding UI font; the viewport copy
        // has to take it from the anchor explicitly, including the Settings preview.
        if (colors.fontFamily !== '') floatingTip.style.fontFamily = colors.fontFamily
        floatingTip.style.letterSpacing = colors.letterSpacing
        floatingTip.style.display = 'flex'
        floatingTip.textContent = ''
        const head = document.createElement('div')
        head.style.cssText = `display:flex;align-items:center;gap:6px;font-size:11px;color:${colors.tertiary};`
        const title = document.createElement('span')
        title.textContent = model.head
        head.appendChild(title)
        if (model.badge !== '') {
          const badge = document.createElement('span')
          const accent = model.badgeLive === true ? colors.bar : colors.success
          badge.textContent = model.badge
          badge.style.cssText = `flex:none;padding:0 5px;border-radius:999px;font-size:10px;line-height:16px;color:${accent};background:color-mix(in srgb, ${accent} 14%, transparent);`
          head.appendChild(badge)
        }
        floatingTip.appendChild(head)
        if (model.title !== '') {
          const main = document.createElement('div')
          main.textContent = model.title
          main.style.cssText = 'font-size:13px;line-height:1.45;font-weight:600;overflow-wrap:anywhere;'
          floatingTip.appendChild(main)
        }
        for (const line of model.lines) {
          const row = document.createElement('div')
          row.style.cssText = 'font-size:11px;line-height:1.45;overflow-wrap:anywhere;'
          if (Array.isArray(line.parts)) {
            for (const part of line.parts) {
              const segment = document.createElement('span')
              segment.textContent = part.text
              if (part.strong === true) {
                segment.style.fontWeight = '600'
                segment.style.color = colors.text
              } else {
                segment.style.color = part.tone === 'meta' ? colors.secondary : colors.tertiary
              }
              row.appendChild(segment)
            }
          } else {
            const meta = line.tone === 'meta'
            row.textContent = line.text
            row.style.color = meta ? colors.secondary : colors.tertiary
            if (meta) row.style.fontVariantNumeric = 'tabular-nums'
          }
          floatingTip.appendChild(row)
        }
        floatingTip.style.visibility = 'hidden'
        floatingTip.style.left = '0px'
        floatingTip.style.top = '0px'
        const width = floatingTip.offsetWidth
        const height = floatingTip.offsetHeight
        const margin = 8
        const viewportWidth = typeof window !== 'undefined' && Number(window.innerWidth) > 0 ? window.innerWidth : 1280
        const viewportHeight = typeof window !== 'undefined' && Number(window.innerHeight) > 0 ? window.innerHeight : 800
        let left = rect.left + rect.width / 2 - width / 2
        let top = rect.top - height - margin
        left = Math.max(margin, Math.min(viewportWidth - width - margin, left))
        if (top < margin) top = rect.bottom + margin
        if (top + height > viewportHeight - margin) top = Math.max(margin, viewportHeight - height - margin)
        floatingTip.style.left = `${Math.round(left)}px`
        floatingTip.style.top = `${Math.round(top)}px`
        floatingTip.style.visibility = 'visible'
        if (!floatingTipListening && typeof window !== 'undefined'
          && typeof window.addEventListener === 'function') {
          window.addEventListener('scroll', refreshFloatingTip, true)
          window.addEventListener('resize', refreshFloatingTip)
          floatingTipListening = true
        }
      } catch {
        // The in-tree card stays available when the viewport card cannot be built.
      }
    }


    /** Refresh content and viewport position from the live anchor. */
    function refreshFloatingTip() {
      if (floatingTipAnchor === null || floatingTipModel === null
        || typeof floatingTipAnchor.getBoundingClientRect !== 'function') return
      showFloatingTip(floatingTipModel, floatingTipAnchor.getBoundingClientRect(), floatingTipAnchor)
    }

    /** Hide the viewport-level node card and release its global listeners. */
    function hideFloatingTip() {
      if (floatingTip !== null) floatingTip.style.display = 'none'
      floatingTipAnchor = null
      floatingTipModel = null
      if (floatingTipListening && typeof window !== 'undefined'
        && typeof window.removeEventListener === 'function') {
        window.removeEventListener('scroll', refreshFloatingTip, true)
        window.removeEventListener('resize', refreshFloatingTip)
      }
      floatingTipListening = false
    }

    const NS = 'task-progress'
    /** A task is "stale" after this long without a new checkpoint while running. */
    const STALE_MS = 90_000
    /** How long the finished state stays on screen after the turn ends. */
    const LINGER_MS = 1500
    /** Before this long with no checkpoint the strip stays hidden instead of flashing. */
    const EVALUATING_AFTER_MS = 12_000
    /** A checkpoint from the working model younger than this outranks the evaluator. */
    const MODEL_FRESH_MS = 180_000
    /** Poll period of the evaluator store. */
    const JUDGE_POLL_MS = 2_000
    /** Host route serving the evaluator's estimates and the milestone rail. */
    const JUDGE_URL = '/api/dsh-task-progress/judgements'

    const DICT = {
      zh: {
        'phase.plan': '规划',
        'phase.execute': '执行',
        'phase.verify': '验证',
        'phase.deliver': '交付',
        'done': '已完成',
        'progress.aria': '任务进度',
        'progress.eta': '约 {n} 分钟',
        'progress.estimated': '按待办估算',
        'progress.next': '下一步：{x}',
        'progress.done': '任务已完成',
        'progress.evaluating': '评估中',
        'progress.endedEarly': '提前结束',
        'progress.endedEarlyDetail': '任务提前结束，进度停在当前节点',
        'progress.elapsed': '已进行 {t}',
        'progress.analyzing': '正在分析本轮进展',
        'progress.etaRange': '约 {a}–{b} 分钟',
        'step.index': '节点 {n}',
        'step.clusterAria': '节点 {a} 到 {b}，共 {n} 个',
        'step.clusterHead': '节点 {a}–{b}',
        'step.clusterBadge': '{n} 个节点',
        'step.more': '还有 {n} 个',
        'step.percent': '{n}%',
        'step.node': '节点 {n}：{x}，耗时 {t}',
        'step.duration': '耗时 {t}',
        'step.finished': '{t} 完成',
        'step.running': '进行中',
        'step.elapsed': '已用 {t}',
        'list.title': '节点',
        'tab.title': '节点',
        'tab.heading': '本次任务节点',
        'tab.count': '{n} 个节点',
        'tab.duration': '总用时 {t}',
        'tab.empty': '本轮还没有节点记录。',
        'card.noCorrection': '无需矫正',
        'card.correctedCount': '已矫正 {n} 次',
        'card.correctionRow': '第 {i} 次矫正，校正前 {from}%，矫正后 {to}%',
        'diag.total': '评估 Token {n}（{kind}）',
        'diag.calls': '{n} 次评估',
        'diag.actual': '实测',
        'diag.estimated': '本地估算',
        'diag.local': '本地诊断 · 仅当前轮次，内容仅在本机内存',
        'diag.prompt': '提交的 Prompt（system + user）',
        'diag.report': '原始报告',
        'diag.parsed': '解析后的进度详情',
        'diag.none': '本节点没有评估调用',
        'diag.budget': 'Token 预算已暂停旁路评估',
        'view.progress': '进度',
        'view.steps': '增强步骤',
        'view.raw': '原始步骤',
        'view.evidence': '证据',
        'evidence.verified': '已验证 {n}%',
        'evidence.estimated': '预计 {n}%',
        'evidence.empty': '当前轮次还没有可验证计划',
        'evidence.acceptance': '验收：{x}',
        'evidence.planVersion': '计划 {v}',
        'evidence.id': 'ID {id}',
        'evidence.items': '{n} 条证据',
        'evidence.pending': '待开始',
        'evidence.removed': '已移除',
        'settings.debug': '本地调试诊断',
        'settings.debug.desc': '显示 Token、Prompt、评估报告和原始工具事件。默认关闭；仅用于本机评估与测试。',
        'settings.changelog': '更新日志',
        'settings.changelog.empty': '当前版本暂无更新日志。',
        'settings.changelog.expand': '展开更新日志',
        'settings.changelog.collapse': '收起更新日志',
        'view.rawNote': '原始事件直接来自 DSH 日志；进度评估不会改变事实。',
        'view.linked': '关联 {n} 步',
        'view.noLinked': '本节点暂无关联原始步骤',
        'footer.view': '查看本次任务节点',
        'list.expand': '展开节点列表',
        'list.collapse': '收起节点列表',
        'list.aria': '节点列表',
        'list.colon': '：',
        'duration.sec': '{n} 秒',
        'duration.min': '{n} 分钟',
        'duration.minSec': '{m} 分 {s} 秒',
        'duration.hour': '{n} 小时',
        'duration.hourMin': '{h} 小时 {m} 分',
        'duration.totalDay': '{n}天',
        'duration.totalHour': '{n}时',
        'duration.totalMin': '{n}分',
        'duration.totalSec': '{n}秒',
        'settings.title': '任务进度',
        'settings.lead': '进度条显示在输入框上方，这里调整它的外观；未改动的项跟随主题。',
        'settings.height': '进度条高度',
        'settings.height.desc': '2–24 像素，默认 6。',
        'settings.color': '进度条颜色',
        'settings.color.desc': '支持 #hex、rgb()、var(--xxx)；清空则跟随主题强调色。',
        'settings.color.value': '颜色值',
        'settings.color.auto': '跟随主题',
        'settings.color.bar': '进度条颜色',
        'settings.font': '说明文字字号',
        'settings.font.desc': '进度条下方说明行的字号，9–24 像素，默认 12。',
        'settings.listFont': '节点列表字号',
        'settings.listFont.desc': '展开列表的行字号，9–24 像素，默认 11。',
        'settings.nodeSize': '节点大小',
        'settings.nodeSize.desc': '4–16 像素，默认 6；小于进度条高度时会在进度条内部。',
        'settings.nodeDoneRing': '已完成节点边缘',
        'settings.nodeDoneRing.desc': '边缘颜色，默认跟随背景色。',
        'settings.nodeDoneCenter': '已完成节点中心',
        'settings.nodeDoneCenter.desc': '中心颜色，默认与进度条同色。',
        'settings.nodeLiveRing': '进行中节点边缘',
        'settings.nodeLiveRing.desc': '边缘颜色，默认与进度条同色。',
        'settings.nodeLiveCenter': '进行中节点中心',
        'settings.nodeLiveCenter.desc': '中心颜色，默认跟随背景色。',
        'settings.preview': '预览：执行中 · 接入事件 · 下一步：打磨',
        'settings.preview.done': '预览：节点已完成',
        'settings.preview.live': '预览：正在调整外观',
        'settings.preview.next': '检查节点详情卡',
        'settings.reset': '恢复默认',
        'simple.note': '简单任务，无需评估',
        'settings.simple': '简单任务模式',
        'settings.simple.desc': '没有工具调用、没有节点上报，且用时与字数都在下面阈值内时，不调用评估器、不显示进度。',
        'settings.simple.enabled': '启用简单任务检测',
        'settings.simple.seconds': '最长用时',
        'settings.simple.seconds.desc': '本轮超过这个秒数就不再按简单任务处理。',
        'settings.simple.chars': '最长字符数',
        'settings.simple.chars.desc': '用户消息与最终回复的字符数合计上限。',
        'settings.simple.unit.sec': '秒',
        'settings.simple.unit.chars': '字',
      },
      en: {
        'phase.plan': 'Planning',
        'phase.execute': 'Executing',
        'phase.verify': 'Verifying',
        'phase.deliver': 'Delivering',
        'done': 'Done',
        'progress.aria': 'Task progress',
        'progress.eta': '~{n} min left',
        'progress.estimated': 'estimated from todos',
        'progress.next': 'Next: {x}',
        'progress.done': 'Task complete',
        'progress.evaluating': 'Evaluating',
        'progress.endedEarly': 'Ended early',
        'progress.endedEarlyDetail': 'The task ended early; progress stopped at the current node',
        'progress.elapsed': '{t} elapsed',
        'progress.analyzing': 'Reviewing this turn',
        'progress.etaRange': '~{a}–{b} min left',
        'step.index': 'Node {n}',
        'step.clusterAria': 'Nodes {a} to {b}, {n} total',
        'step.clusterHead': 'Nodes {a}–{b}',
        'step.clusterBadge': '{n} nodes',
        'step.more': '{n} more',
        'step.percent': '{n}%',
        'step.node': 'Node {n}: {x}, took {t}',
        'step.duration': 'took {t}',
        'step.finished': 'finished {t}',
        'step.running': 'In progress',
        'step.elapsed': '{t} elapsed',
        'list.title': 'Nodes',
        'tab.title': 'Nodes',
        'tab.heading': 'Nodes for this task',
        'tab.count': '{n} nodes',
        'tab.duration': 'Total {t}',
        'tab.empty': 'No nodes recorded for this turn yet.',
        'card.noCorrection': 'No correction needed',
        'card.correctedCount': 'Corrected {n} times',
        'card.correctionRow': 'Correction {i}: {from}% → {to}%',
        'diag.total': '{n} eval tokens ({kind})',
        'diag.calls': '{n} evaluations',
        'diag.actual': 'provider usage',
        'diag.estimated': 'local estimate',
        'diag.local': 'Local diagnostics · current turn only, local Host/page memory',
        'diag.prompt': 'Submitted prompt (system + user)',
        'diag.report': 'Raw report',
        'diag.parsed': 'Parsed progress details',
        'diag.none': 'No evaluation calls for this node',
        'diag.budget': 'Token budget paused side-channel evaluations',
        'view.progress': 'Progress',
        'view.steps': 'Enhanced steps',
        'view.raw': 'Raw steps',
        'view.evidence': 'Evidence',
        'evidence.verified': 'Verified {n}%',
        'evidence.estimated': 'Estimated {n}%',
        'evidence.empty': 'No verifiable plan for this turn yet',
        'evidence.acceptance': 'Acceptance: {x}',
        'evidence.planVersion': 'Plan {v}',
        'evidence.id': 'ID {id}',
        'evidence.items': '{n} evidence items',
        'evidence.pending': 'Pending',
        'evidence.removed': 'Removed',
        'settings.debug': 'Local diagnostics',
        'settings.debug.desc': 'Show tokens, prompts, reports and raw tool events. Off by default; for local evaluation only.',
        'settings.changelog': 'Changelog',
        'settings.changelog.empty': 'No changelog is available for this version.',
        'settings.changelog.expand': 'Show changelog',
        'settings.changelog.collapse': 'Hide changelog',
        'view.rawNote': 'Raw events come directly from the DSH log; estimates never change the facts.',
        'view.linked': '{n} linked steps',
        'view.noLinked': 'No raw steps linked to this node',
        'footer.view': "View this task's nodes",
        'list.expand': 'Expand node list',
        'list.collapse': 'Collapse node list',
        'list.aria': 'Node list',
        'list.colon': ': ',
        'duration.sec': '{n}s',
        'duration.min': '{n} min',
        'duration.minSec': '{m}m {s}s',
        'duration.hour': '{n} h',
        'duration.hourMin': '{h} h {m} min',
        'duration.totalDay': '{n}d',
        'duration.totalHour': '{n}h',
        'duration.totalMin': '{n}min',
        'duration.totalSec': '{n}s',
        'settings.title': 'Task progress',
        'settings.lead': 'The progress strip sits above the composer; adjust its appearance here. Untouched fields follow the theme.',
        'settings.height': 'Bar height',
        'settings.height.desc': '2–24 px, default 6.',
        'settings.color': 'Bar color',
        'settings.color.desc': 'Accepts #hex, rgb(), var(--x); clear it to use the theme accent.',
        'settings.color.value': 'Color value',
        'settings.color.auto': 'Theme accent',
        'settings.color.bar': 'Bar color',
        'settings.font': 'Explanation size',
        'settings.font.desc': 'Font size of the line under the bar, 9–24 px, default 12.',
        'settings.listFont': 'Node list font size',
        'settings.listFont.desc': 'Font size of the expanded list rows, 9–24 px, default 11.',
        'settings.nodeSize': 'Node size',
        'settings.nodeSize.desc': '4–16 px, default 6; smaller nodes sit inside a taller bar.',
        'settings.nodeDoneRing': 'Finished node edge',
        'settings.nodeDoneRing.desc': 'Edge color; defaults to the background color.',
        'settings.nodeDoneCenter': 'Finished node center',
        'settings.nodeDoneCenter.desc': 'Center color; defaults to the same color as the bar.',
        'settings.nodeLiveRing': 'Running node edge',
        'settings.nodeLiveRing.desc': 'Edge color; defaults to the same color as the bar.',
        'settings.nodeLiveCenter': 'Running node center',
        'settings.nodeLiveCenter.desc': 'Center color; defaults to the background color.',
        'settings.preview': 'Preview: executing · wiring events · next: polish',
        'settings.preview.done': 'Preview: node finished',
        'settings.preview.live': 'Preview: tuning the appearance',
        'settings.preview.next': 'Check the node card',
        'settings.reset': 'Reset to defaults',
        'simple.note': 'Simple task, no evaluation needed',
        'settings.simple': 'Simple task mode',
        'settings.simple.desc': 'A turn with no tool call, no node report, and short duration and text is neither evaluated nor shown as progress.',
        'settings.simple.enabled': 'Detect simple tasks',
        'settings.simple.seconds': 'Max duration',
        'settings.simple.seconds.desc': 'Turns longer than this are no longer treated as simple.',
        'settings.simple.chars': 'Max characters',
        'settings.simple.chars.desc': 'Upper bound on the user message plus the final reply characters.',
        'settings.simple.unit.sec': 's',
        'settings.simple.unit.chars': 'chars',
      },
    }

    /** Current UI language, used only when the slot hands no translator. */
    function language() {
      const lang = String(
        (typeof document !== 'undefined' && document.documentElement && document.documentElement.lang) || 'en',
      ).toLowerCase()
      return lang.indexOf('zh') === 0 ? 'zh' : 'en'
    }

    /** Translate through the slot translator, falling back to this module's dictionary. */
    function tt(t, key, params) {
      if (typeof t === 'function') {
        const text = t(key, params)
        if (typeof text === 'string' && text !== key) return text
      }
      const dict = DICT[language()] || DICT.en
      const template = dict[key] !== undefined ? dict[key] : key
      if (params === undefined) return template
      return template.replace(/\{(\w+)\}/gu, (whole, name) => (params[name] === undefined ? whole : String(params[name])))
    }

    /** Whether a DSH locale id selects the Chinese changelog (zh, zh-CN, ...). */
    function isChineseLocale(locale) {
      return /^zh(?:[-_]|$)/iu.test(String(locale ?? '').trim())
    }

    /**
     * Select the short Settings-facing summary for the active DSH locale.
     * Chinese locales get the Chinese summary; English and every other locale
     * get the English one. Older Hosts without a summary fall back to the full
     * section; missing translations fall back to the other language.
     */
    function localizedChangelog(judgements, locale) {
      const source = judgements !== null && judgements !== undefined && typeof judgements === 'object' ? judgements : {}
      const en = typeof source.changelog === 'string' ? source.changelog : ''
      const zh = typeof source.changelogZh === 'string' ? source.changelogZh : ''
      const enSummary = typeof source.changelogSummary === 'string' ? source.changelogSummary : ''
      const zhSummary = typeof source.changelogSummaryZh === 'string' ? source.changelogSummaryZh : ''
      if (isChineseLocale(locale)) {
        return zhSummary !== '' ? zhSummary : (zh !== '' ? zh : (enSummary !== '' ? enSummary : en))
      }
      return enSummary !== '' ? enSummary : (en !== '' ? en : (zhSummary !== '' ? zhSummary : zh))
    }

    /** Keep a completed bar on screen briefly, then hide it. */
    function useLinger(active, ms) {
      const [held, setHeld] = React.useState(false)
      React.useEffect(() => {
        if (active) setHeld(true)
      }, [active])
      React.useEffect(() => {
        if (active) return undefined
        const timer = setTimeout(() => setHeld(false), ms)
        return () => clearTimeout(timer)
      }, [active, ms])
      return active || held
    }

    /** A coarse clock, ticking only while something is visible. */
    function useNow(enabled) {
      const [now, setNow] = React.useState(() => Date.now())
      React.useEffect(() => {
        if (!enabled) return undefined
        setNow(Date.now())
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
      }, [enabled])
      return now
    }

    const DOCK_CSS = [
      // Two rows on the composer's own width axis: the bar owns the first row,
      // the explanation the second. The width/centering formula is copied from
      // the host's dock cards (TodoPanel) so the strip lines up with the
      // conversation text column and follows the width handle exactly.
      '.dtp-dock{display:flex;flex-direction:column;gap:3px;box-sizing:border-box;',
      'width:calc(100% - var(--dsh-composer-side-clearance,16px) - var(--dsh-composer-side-clearance,16px)',
      ' - var(--dsh-composer-dock-inset,8px) - var(--dsh-composer-dock-inset,8px)',
      ' - var(--dsh-composer-dock-inset,8px) - var(--dsh-composer-dock-inset,8px));',
      'max-width:calc(var(--dsh-composer-card-max-width,100%)',
      ' - var(--dsh-composer-dock-inset,8px) - var(--dsh-composer-dock-inset,8px)',
      ' - var(--dsh-composer-dock-inset,8px) - var(--dsh-composer-dock-inset,8px));',
      'margin:0 auto;padding:2px 0 4px;font-size:12px;line-height:16px;',
      'color:var(--dsw-alias-label-secondary);}',
      '.dtp-dock[data-stale] .dtp-meta{opacity:.72}',
      '.dtp-dock[data-stale] .dtp-pct{opacity:.72}',
      '.dtp-row{display:flex;align-items:center;gap:8px;min-width:0;width:100%;}',
      '.dtp-meta{font-size:var(--dtp-font-size,12px);line-height:1.45;}',
      // The wrapper owns a taller hover target than the 6px rail itself, and
      // negative margins keep the row's layout height unchanged while the
      // track grows vertically on hover.
      '.dtp-bar{position:relative;flex:1 1 auto;min-width:0;display:flex;align-items:center;',
      'padding-block:7px;margin-block:-7px;}',
      '.dtp-track{position:relative;flex:1 1 auto;min-width:0;width:100%;height:var(--dtp-bar-height,6px);',
      'border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);overflow:hidden;',
      'transform-origin:center;transition:transform .22s cubic-bezier(.2,.7,.3,1),box-shadow .22s ease;}',
      // Hover belongs to the rail itself: moving over a node must not resize the
      // bar underneath it.
      '.dtp-track:hover{transform:scaleY(1.5);',
      'box-shadow:0 0 0 2px rgba(255,255,255,.55),0 6px 20px -6px rgba(255,255,255,.9),',
      'inset 0 1px 0 rgba(255,255,255,.6),',
      '0 2px 12px -2px color-mix(in srgb,var(--dtp-bar-color,var(--dsw-alias-state-business-primary)) 40%,transparent);}',
      '.dtp-fill{position:absolute;inset-block:0;inset-inline-start:0;border-radius:999px;',
      'background:var(--dtp-bar-color,var(--dsw-alias-state-business-primary));transition:width .45s ease;}',
      '.dtp-dock[data-stale] .dtp-fill{animation:dtp-pulse 1.6s ease-in-out infinite;}',
      '.dtp-dock[data-evaluating] .dtp-fill{animation:dtp-pulse 1.6s ease-in-out infinite;}',
      '.dtp-scan{position:absolute;inset-block:0;inset-inline-start:0;width:34%;pointer-events:none;',
      'border-radius:999px;opacity:.45;',
      'background:linear-gradient(90deg,transparent,var(--dtp-bar-color,var(--dsw-alias-state-business-primary)),transparent);',
      'animation:dtp-slide 1.6s ease-in-out infinite;}',
      // Milestone nodes are a sibling overlay, so the track can keep its own
      // overflow clip for the fill.
      '.dtp-nodes{position:absolute;inset:0;pointer-events:none;}',
      '.dtp-node{position:absolute;top:50%;width:calc(var(--dtp-node-size,6px) + 8px);',
      'height:calc(var(--dtp-node-size,6px) + 8px);',
      'margin:calc((var(--dtp-node-size,6px) + 8px) / -2) 0 0 calc((var(--dtp-node-size,6px) + 8px) / -2);',
      'padding:0;border:0;background:transparent;border-radius:50%;pointer-events:auto;cursor:pointer;',
      'display:inline-flex;align-items:center;justify-content:center;color:inherit;}',
      '.dtp-node:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px;}',
      // The dot is sized on its own, centered on the rail: when it is smaller than
      // the bar height it sits inside the bar instead of matching it.
      '.dtp-node-dot{display:block;width:var(--dtp-node-size,6px);height:var(--dtp-node-size,6px);',
      'border-radius:50%;box-sizing:border-box;',
      'background:var(--dtp-node-done-center,var(--dtp-bar-color,var(--dsw-alias-state-business-primary)));',
      'box-shadow:0 0 0 2px var(--dtp-node-done-ring,var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#fff)));',
      'transition:transform .15s ease;}',
      '.dtp-node-current{z-index:2}',
      '.dtp-node-current .dtp-node-dot{position:relative;',
      'width:calc(var(--dtp-node-size,6px) + 1px);height:calc(var(--dtp-node-size,6px) + 1px);',
      'background:var(--dtp-node-live-center,var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1,#fff)));',
      'border:2px solid var(--dtp-node-live-ring,var(--dtp-bar-color,var(--dsw-alias-state-business-primary)));',
      'box-shadow:0 0 0 1px var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#fff)),',
      '0 0 0 3px color-mix(in srgb,var(--dtp-node-live-ring,var(--dtp-bar-color,var(--dsw-alias-state-business-primary))) 24%,transparent);}',
      // A slow ripple marks the node the task is currently on.
      '.dtp-node-current .dtp-node-dot::after{content:\'\';position:absolute;inset:-4px;border-radius:50%;',
      'pointer-events:none;',
      'border:2px solid var(--dtp-node-live-ring,var(--dtp-bar-color,var(--dsw-alias-state-business-primary)));',
      'opacity:0;animation:dtp-node-pulse 1.8s ease-out infinite;}',
      '@keyframes dtp-node-pulse{0%{transform:scale(.85);opacity:.55}70%{transform:scale(1.55);opacity:0}100%{transform:scale(1.55);opacity:0}}',
      '.dtp-node-count{position:absolute;top:-13px;left:50%;transform:translateX(-50%);font-size:9px;line-height:1;',
      'color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;pointer-events:none;}',
      '.dtp-node-cluster .dtp-node-dot{box-shadow:0 0 0 2px var(--dtp-node-done-ring,var(--dsw-alias-bg-layer-1,#fff)),',
      '0 0 0 3px color-mix(in srgb,var(--dtp-node-done-center,var(--dtp-bar-color,var(--dsw-alias-state-business-primary))) 35%,transparent);}',
      '.dtp-node:hover .dtp-node-dot,.dtp-node:focus-visible .dtp-node-dot{transform:scale(1.35);}',
      '.dtp-tip{position:absolute;bottom:calc(100% + 8px);left:50%;transform:translateX(-50%);',
      'display:flex;flex-direction:column;gap:3px;width:max-content;max-width:280px;padding:8px 10px;',
      'border-radius:10px;border:0.5px solid var(--dsw-alias-border-l1);',
      'background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1,#fff));',
      'box-shadow:0 8px 28px rgba(0,0,0,.18);color:var(--dsw-alias-label-primary);',
      'font-size:12px;line-height:1.5;pointer-events:none;z-index:20;text-align:left;white-space:normal;}',
      '.dtp-node[data-edge="start"] .dtp-tip{left:-4px;transform:none;}',
      '.dtp-node[data-edge="end"] .dtp-tip{left:auto;right:-4px;transform:none;}',
      '.dtp-tip-head{display:flex;align-items:center;gap:6px;font-size:11px;',
      'color:var(--dsw-alias-label-tertiary);}',
      '.dtp-tip-badge{flex:none;padding:0 5px;border-radius:999px;font-size:10px;line-height:16px;',
      'background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 14%,transparent);',
      'color:var(--dsw-alias-state-success-primary,#16a34a);}',
      '.dtp-tip-badge-live{background:color-mix(in srgb,var(--dtp-bar-color,var(--dsw-alias-state-business-primary)) 14%,transparent);',
      'color:var(--dtp-bar-color,var(--dsw-alias-state-business-primary));}',
      '.dtp-tip-main{font-size:13px;line-height:1.45;font-weight:600;overflow-wrap:anywhere;}',
      '.dtp-tip-sub{font-size:11px;line-height:1.45;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere;}',
      '.dtp-tip-strong{font-weight:600;color:var(--dsw-alias-label-primary);}',
      '.dtp-tip-meta{font-size:11px;line-height:1.45;color:var(--dsw-alias-label-secondary);',
      'font-variant-numeric:tabular-nums;}',
      '.dtp-pct{flex:none;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums;}',
      '.dtp-simple{display:flex;align-items:center;gap:6px;font-size:var(--dtp-font-size,12px);',
      'line-height:1.45;color:var(--dsw-alias-label-tertiary);}',
      '.dtp-simple-check{color:var(--dsw-alias-state-success-primary,#16a34a);font-weight:600;}',
      '.dtp-dock[data-ended-early] .dtp-phase{color:var(--dsw-alias-state-warning-primary,#d97706);',
      'border-color:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#d97706) 45%,var(--dsw-alias-border-l1));}',
      '.dtp-phase{flex:none;padding:0 7px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;',
      'font-size:calc(var(--dtp-font-size,12px) - 1px);line-height:1.35;color:var(--dsw-alias-label-tertiary);}',
      '.dtp-text{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.dtp-eta{flex:none;margin-inline-start:auto;color:var(--dsw-alias-label-tertiary);',
      'font-variant-numeric:tabular-nums;}',
      '.dtp-expand{flex:none;display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 6px;',
      'border:0.5px solid var(--dsw-alias-border-l1);border-radius:999px;background:transparent;',
      'color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit;font-size:11px;line-height:18px;',
      'font-variant-numeric:tabular-nums;}',
      '.dtp-expand:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}',
      '.dtp-expand:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px;}',
      '.dtp-expand-arrow{font-size:10px;line-height:1;color:var(--dsw-alias-label-tertiary);}',
      '.dtp-expand-badge{min-width:16px;padding:0 4px;border-radius:999px;text-align:center;',
      'background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 14%,transparent);',
      'color:var(--dsw-alias-state-business-primary);font-size:10px;line-height:16px;}',
      '.dtp-list{margin-top:2px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:8px;',
      'background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#fff));padding:3px 0;',
      'box-sizing:border-box;height:180px;overflow:auto;',
      'font-size:var(--dtp-list-font-size,11px);line-height:1.5;}',
      '.dtp-list-row{display:flex;align-items:baseline;gap:5px;padding:2px 8px;min-width:0;}',
      '.dtp-list-row-live{background:color-mix(in srgb,var(--dtp-bar-color,var(--dsw-alias-state-business-primary)) 6%,transparent);}',
      '.dtp-list-index{flex:none;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums;}',
      '.dtp-list-badge{flex:none;padding:0 5px;border-radius:999px;',
      'font-size:calc(var(--dtp-list-font-size,11px) - 1px);line-height:1.4;',
      'background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 14%,transparent);',
      'color:var(--dsw-alias-state-success-primary,#16a34a);}',
      '.dtp-list-badge-live{background:color-mix(in srgb,var(--dtp-bar-color,var(--dsw-alias-state-business-primary)) 14%,transparent);',
      'color:var(--dtp-bar-color,var(--dsw-alias-state-business-primary));}',
      '.dtp-list-colon{flex:none;color:var(--dsw-alias-label-tertiary);}',
      '.dtp-list-label{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
      'color:var(--dsw-alias-label-secondary);}',
      '.dtp-list-meta{flex:none;color:var(--dsw-alias-label-tertiary);',
      'font-size:calc(var(--dtp-list-font-size,11px) - 1px);font-variant-numeric:tabular-nums;white-space:nowrap;}',
      '.dtp-list-rule{height:1px;margin:3px 8px;background:var(--dsw-alias-border-l1);}',
      '@keyframes dtp-pulse{0%,100%{opacity:1}50%{opacity:.5}}',
      '@keyframes dtp-slide{0%{transform:translateX(-110%)}100%{transform:translateX(300%)}}',
      '@media (prefers-reduced-motion:reduce){',
      '.dtp-track,.dtp-node-dot,.dtp-set-track{transition:none}',
      '.dtp-node-current .dtp-node-dot::after{animation:none}',
      '.dtp-dock[data-stale] .dtp-fill,.dtp-dock[data-evaluating] .dtp-fill,.dtp-scan{animation:none}}',
    ].join('')

    /** Short clock for the evaluating state (`m:ss`). */
    function clock(ms) {
      const total = Math.max(0, Math.floor(ms / 1000))
      return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
    }

    /** Human duration of one milestone. */
    function durationText(t, ms) {
      const total = Math.max(0, Math.round((Number(ms) || 0) / 1000))
      if (total < 60) return tt(t, 'duration.sec', { n: total })
      const minutes = Math.floor(total / 60)
      const seconds = total % 60
      if (minutes < 60) {
        return seconds === 0
          ? tt(t, 'duration.min', { n: minutes })
          : tt(t, 'duration.minSec', { m: minutes, s: seconds })
      }
      const hours = Math.floor(minutes / 60)
      const rest = minutes % 60
      return rest === 0
        ? tt(t, 'duration.hour', { n: hours })
        : tt(t, 'duration.hourMin', { h: hours, m: rest })
    }

    /** A remaining-time range around the evaluator's estimate. */
    function etaRangeOf(minutes) {
      const center = Math.max(0, Math.round(Number(minutes) || 0))
      if (center <= 0) return null
      const low = Math.max(1, Math.round(center * 0.7))
      const high = Math.max(low + 1, Math.round(center * 1.3))
      // The span may not exceed twice the average estimate of the range.
      const span = high - low
      const average = (low + high) / 2
      return span > average * 2 ? [low, low + Math.floor(average * 2)] : [low, high]
    }

    /** Whole-task time, dropping zero units so only real time shows. */
    function totalTimeText(t, ms) {
      const total = Math.max(0, Math.round((Number(ms) || 0) / 1000))
      const days = Math.floor(total / 86400)
      const hours = Math.floor((total % 86400) / 3600)
      const minutes = Math.floor((total % 3600) / 60)
      const seconds = total % 60
      const parts = []
      if (days > 0) parts.push(tt(t, 'duration.totalDay', { n: days }))
      if (hours > 0) parts.push(tt(t, 'duration.totalHour', { n: hours }))
      if (minutes > 0) parts.push(tt(t, 'duration.totalMin', { n: minutes }))
      if (seconds > 0 || parts.length === 0) parts.push(tt(t, 'duration.totalSec', { n: seconds }))
      return parts.join('')
    }

    /** Wall-clock `HH:MM` of a completion timestamp, or `''` when unknown. */
    function timeText(ts) {
      if (!(Number(ts) > 0)) return ''
      try {
        return new Intl.DateTimeFormat(language() === 'zh' ? 'zh-CN' : 'en-US', {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }).format(new Date(ts))
      } catch {
        return ''
      }
    }

    /** A node's horizontal position, kept inside the rounded rail. */
    function railPosition(value) {
      const number = Number(value)
      if (!Number.isFinite(number)) return 0
      return Math.max(0, Math.min(100, Math.round(number * 10) / 10))
    }

    /** Current-turn evidence ledger, if the Host has a verifiable plan. */
    function evidenceOf(store, sessionId, turn) {
      const value = store !== null && store !== undefined && sessionId !== undefined
        && store.evidence !== null && store.evidence !== undefined ? store.evidence[sessionId] : undefined
      return value !== undefined && value !== null && value.turn === turn ? value : undefined
    }

    /** The open turn's milestone rail from the polled Host value. */
    function railStepsOf(store, sessionId, turn) {
      if (store === null || store === undefined || store.rails === null || store.rails === undefined) return []
      const rail = store.rails[sessionId]
      if (rail === null || rail === undefined || rail.turn !== turn || !Array.isArray(rail.steps)) return []
      return rail.steps
    }

    /** The plugin's task-progress glyph (the same paths as icon.svg), tinted by CSS. */
    const GLYPH_PATHS = [
      'M394.88 844.16a349.44 349.44 0 0 1-117.44-69.76 32 32 0 0 0-42.56 47.68 413.76 413.76 0 0 0 138.88 82.24 32 32 0 0 0 10.56 1.92 32 32 0 0 0 10.56-62.08zM489.28 873.28A32 32 0 0 0 480 896a32 32 0 0 0 2.56 12.16 37.12 37.12 0 0 0 6.72 10.56 36.8 36.8 0 0 0 10.56 6.72 30.08 30.08 0 0 0 24.32 0 28.8 28.8 0 0 0 17.28-17.28A32 32 0 0 0 544 896a32 32 0 0 0-54.72-22.72z',
      'M512 32v64A416 416 0 0 0 151.68 720a32 32 0 1 0 55.36-32A352 352 0 0 1 512 160v64a288 288 0 0 1 288 288h64a352 352 0 0 1-234.56 332.16 32 32 0 1 0 21.44 60.16A416 416 0 0 0 928 512h64A480 480 0 0 0 512 32z',
    ]

    function ProgressGlyph({ size = 16, className }) {
      return h(
        'svg',
        {
          className,
          width: size,
          height: size,
          viewBox: '0 0 1024 1024',
          fill: 'currentColor',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        GLYPH_PATHS.map((d, index) => h('path', { key: index, d })),
      )
    }

    /**
     * Polled store of the Host evaluator's estimates and milestone rails,
     * keyed by session id. It only polls while something subscribes and the
     * page is visible.
     */
    function createJudgementStore(url) {
      let snapshot = { sessions: {}, rails: {}, simple: {}, diagnostics: {}, workSteps: {}, evidence: {}, style: null, version: '', changelog: '', changelogZh: '', changelogSummary: '', changelogSummaryZh: '', previousVersion: '' }
      let timer = null
      let inFlight = false
      let pollAgain = false
      let subscriptionVersion = 0
      const listeners = new Set()
      const sessionRefs = new Map()
      const emit = () => { for (const listener of listeners) listener() }
      const poll = async () => {
        if (inFlight) { pollAgain = true; return }
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
        inFlight = true
        const requestVersion = subscriptionVersion
        try {
          const query = [...sessionRefs.keys()].sort()
            .map(id => `session=${encodeURIComponent(id)}`).join('&')
          const response = await fetch(query === '' ? url : `${url}?${query}`, { headers: { accept: 'application/json' }, cache: 'no-store' })
          if (!response.ok) return
          const body = await response.json()
          // A subscription swap during fetch makes the whole response stale:
          // do not resurrect removed rails or erase a newer session snapshot.
          if (requestVersion !== subscriptionVersion) return
          const value = body !== null && typeof body === 'object' && body.ok === true
            && body.value !== null && typeof body.value === 'object' ? body.value : undefined
          if (value === undefined) return
          const sessions = value.sessions !== null && typeof value.sessions === 'object' ? value.sessions : {}
          const rails = value.rails !== null && typeof value.rails === 'object' ? value.rails : {}
          const style = value.style !== null && typeof value.style === 'object' ? value.style : null
          const version = typeof value.version === 'string' ? value.version : ''
          const simple = value.simple !== null && typeof value.simple === 'object' ? value.simple : {}
          const diagnostics = value.diagnostics !== null && typeof value.diagnostics === 'object' ? value.diagnostics : {}
          const workSteps = value.workSteps !== null && typeof value.workSteps === 'object' ? value.workSteps : {}
          const evidence = value.evidence !== null && typeof value.evidence === 'object' ? value.evidence : {}
          const changelog = typeof value.changelog === 'string' ? value.changelog : ''
          const changelogZh = typeof value.changelogZh === 'string' ? value.changelogZh : ''
          const changelogSummary = typeof value.changelogSummary === 'string' ? value.changelogSummary : ''
          const changelogSummaryZh = typeof value.changelogSummaryZh === 'string' ? value.changelogSummaryZh : ''
          const previousVersion = typeof value.previousVersion === 'string' ? value.previousVersion : ''
          const next = { sessions, rails, simple, diagnostics, workSteps, evidence, style, version, changelog, changelogZh, changelogSummary, changelogSummaryZh, previousVersion }
          if (JSON.stringify(next) === JSON.stringify(snapshot)) return
          snapshot = next
          emit()
        } catch {
          // A failing endpoint degrades to the projection's own value.
        } finally {
          inFlight = false
          if (pollAgain) {
            pollAgain = false
            if (listeners.size > 0) void poll()
          }
        }
      }
      return {
        getSnapshot: () => snapshot,
        subscribe(listener, sessionId) {
          listeners.add(listener)
          const watched = typeof sessionId === 'string' && sessionId !== '' ? sessionId : undefined
          if (watched !== undefined) {
            if (!sessionRefs.has(watched)) subscriptionVersion += 1
            sessionRefs.set(watched, (sessionRefs.get(watched) ?? 0) + 1)
          }
          if (timer === null) {
            void poll()
            timer = setInterval(() => { void poll() }, JUDGE_POLL_MS)
          } else if (watched !== undefined) void poll()
          return () => {
            listeners.delete(listener)
            if (watched !== undefined) {
              const count = (sessionRefs.get(watched) ?? 1) - 1
              if (count > 0) sessionRefs.set(watched, count)
              else {
                sessionRefs.delete(watched)
                subscriptionVersion += 1
                if (listeners.size > 0) void poll()
                if (snapshot.rails[watched] !== undefined) {
                  const rails = { ...snapshot.rails }
                  delete rails[watched]
                  snapshot = { ...snapshot, rails }
                }
                if (snapshot.diagnostics[watched] !== undefined) {
                  const diagnostics = { ...snapshot.diagnostics }
                  delete diagnostics[watched]
                  snapshot = { ...snapshot, diagnostics }
                }
                if (snapshot.workSteps[watched] !== undefined) {
                  const workSteps = { ...snapshot.workSteps }
                  delete workSteps[watched]
                  snapshot = { ...snapshot, workSteps }
                }
                if (snapshot.evidence[watched] !== undefined) {
                  const evidence = { ...snapshot.evidence }
                  delete evidence[watched]
                  snapshot = { ...snapshot, evidence }
                }
              }
            }
            if (listeners.size === 0 && timer !== null) {
              clearInterval(timer)
              timer = null
            }
          }
        },
      }
    }

    /** Defaults when neither the settings page, the Host row config, nor CSS set a knob. */
    const STYLE_DEFAULTS = Object.freeze({ barHeight: 6, barColor: '', textFontSize: 12, listFontSize: 11, nodeSize: 6, nodeDoneRing: '', nodeDoneCenter: '', nodeLiveRing: '', nodeLiveCenter: '' })
    /** localStorage key of the appearance overrides edited in Settings. */
    const STYLE_KEY = 'dsh-task-progress.style.v1'

    /** Read the saved appearance overrides, discarding anything unusable. */
    function readStyleOverrides() {
      try {
        const raw = window.localStorage.getItem(STYLE_KEY)
        if (raw === null || raw === undefined || raw === '') return {}
        const parsed = JSON.parse(raw)
        if (parsed === null || typeof parsed !== 'object') return {}
        const out = {}
        if (Number.isFinite(parsed.barHeight) && parsed.barHeight > 0) out.barHeight = Math.min(24, Math.round(parsed.barHeight))
        if (typeof parsed.barColor === 'string' && parsed.barColor !== '') out.barColor = parsed.barColor.slice(0, 40)
        if (Number.isFinite(parsed.textFontSize) && parsed.textFontSize > 0) out.textFontSize = Math.min(24, Math.round(parsed.textFontSize))
        if (Number.isFinite(parsed.listFontSize) && parsed.listFontSize > 0) out.listFontSize = Math.min(24, Math.max(9, Math.round(parsed.listFontSize)))
        if (Number.isFinite(parsed.nodeSize) && parsed.nodeSize > 0) out.nodeSize = Math.min(16, Math.max(4, Math.round(parsed.nodeSize)))
        for (const key of ['nodeDoneRing', 'nodeDoneCenter', 'nodeLiveRing', 'nodeLiveCenter']) {
          if (typeof parsed[key] === 'string' && parsed[key] !== '') out[key] = parsed[key].slice(0, 40)
        }
        return out
      } catch {
        return {}
      }
    }

    /** Observable store of the appearance overrides edited in Settings. */
    function createStyleStore() {
      let snapshot = readStyleOverrides()
      const listeners = new Set()
      const emit = () => { for (const listener of listeners) listener() }
      const persist = () => {
        try {
          if (Object.keys(snapshot).length === 0) window.localStorage.removeItem(STYLE_KEY)
          else window.localStorage.setItem(STYLE_KEY, JSON.stringify(snapshot))
        } catch {
          // Storage can be blocked; the in-memory value still applies.
        }
      }
      return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        set(patch) {
          const next = { ...snapshot }
          for (const key of Object.keys(patch)) {
            const value = patch[key]
            if (value === undefined || value === null || value === '' || value === 0) delete next[key]
            else next[key] = value
          }
          snapshot = next
          persist()
          emit()
        },
        reset() {
          snapshot = {}
          persist()
          emit()
        },
      }
    }

    /**
     * Merge the three layers of one presentation knob.
     * Settings (local) > Host row config > theme default. The `explicit*`
     * flags say whether a layer set the knob, so the strip only overrides the
     * CSS variable it actually owns and everything else keeps the theme.
     */
    function resolveStyle(host, local) {
      const h = host !== null && host !== undefined ? host : {}
      const l = local !== null && local !== undefined ? local : {}
      const height = l.barHeight > 0 ? l.barHeight : h.barHeight > 0 ? h.barHeight : 0
      const font = l.textFontSize > 0 ? l.textFontSize : h.textFontSize > 0 ? h.textFontSize : 0
      const listFont = l.listFontSize > 0 ? l.listFontSize : h.listFontSize > 0 ? h.listFontSize : 0
      const nodeSize = l.nodeSize > 0 ? l.nodeSize : h.nodeSize > 0 ? h.nodeSize : 0
      const color = typeof l.barColor === 'string' && l.barColor !== ''
        ? l.barColor
        : typeof h.barColor === 'string' ? h.barColor : ''
      const pick = key => (typeof l[key] === 'string' && l[key] !== '' ? l[key] : (typeof h[key] === 'string' ? h[key] : ''))
      const doneRing = pick('nodeDoneRing')
      const doneCenter = pick('nodeDoneCenter')
      const liveRing = pick('nodeLiveRing')
      const liveCenter = pick('nodeLiveCenter')
      return {
        barHeight: height > 0 ? height : STYLE_DEFAULTS.barHeight,
        barColor: color,
        textFontSize: font > 0 ? font : STYLE_DEFAULTS.textFontSize,
        listFontSize: listFont > 0 ? listFont : STYLE_DEFAULTS.listFontSize,
        nodeSize: nodeSize > 0 ? nodeSize : STYLE_DEFAULTS.nodeSize,
        nodeDoneRing: doneRing,
        nodeDoneCenter: doneCenter,
        nodeLiveRing: liveRing,
        nodeLiveCenter: liveCenter,
        explicitHeight: height > 0,
        explicitColor: color !== '',
        explicitFont: font > 0,
        explicitListFont: listFont > 0,
        explicitNodeSize: nodeSize > 0,
        explicitDoneRing: doneRing !== '',
        explicitDoneCenter: doneCenter !== '',
        explicitLiveRing: liveRing !== '',
        explicitLiveCenter: liveCenter !== '',
      }
    }

    /** Defaults and storage for the simple-task rule. */
    const SIMPLE_DEFAULTS = Object.freeze({ mode: 'auto', seconds: 30, chars: 1200 })
    /** localStorage key of the simple-task overrides. */
    const SIMPLE_KEY = 'dsh-task-progress.simple.v1'
    /** Host route that carries these thresholds to the evaluator sweep. */
    const SIMPLE_ROUTE = '/api/dsh-task-progress/settings'

    /** Read the saved simple-task thresholds, discarding anything unusable. */
    function readSimpleSettings() {
      const fallback = { ...SIMPLE_DEFAULTS }
      try {
        const raw = window.localStorage.getItem(SIMPLE_KEY)
        if (raw === null || raw === undefined || raw === '') return fallback
        const parsed = JSON.parse(raw)
        if (parsed === null || typeof parsed !== 'object') return fallback
        const seconds = Number(parsed.seconds)
        const chars = Number(parsed.chars)
        return {
          mode: parsed.mode === 'off' ? 'off' : 'auto',
          seconds: Number.isFinite(seconds) && seconds > 0 ? Math.min(3600, Math.round(seconds)) : fallback.seconds,
          chars: Number.isFinite(chars) && chars >= 0 ? Math.min(100_000, Math.round(chars)) : fallback.chars,
        }
      } catch {
        return fallback
      }
    }

    /** Hand the thresholds to the Host so its sweep skips the evaluator. */
    function syncSimpleSettings(settings) {
      try {
        fetch(SIMPLE_ROUTE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ mode: settings.mode, seconds: settings.seconds, chars: settings.chars }),
        }).catch(() => {})
      } catch {
        // The Host keeps its configured defaults when the route is unreachable.
      }
    }

    /** Observable store of the simple-task rule edited in Settings. */
    function createSimpleStore() {
      let snapshot = readSimpleSettings()
      const listeners = new Set()
      const emit = () => { for (const listener of listeners) listener() }
      const persist = () => {
        try {
          window.localStorage.setItem(SIMPLE_KEY, JSON.stringify(snapshot))
        } catch {
          // Storage can be blocked; the in-memory value still applies.
        }
      }
      return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        set(patch) {
          snapshot = { ...snapshot, ...patch }
          persist()
          syncSimpleSettings(snapshot)
          emit()
        },
        reset() {
          snapshot = { ...SIMPLE_DEFAULTS }
          persist()
          syncSimpleSettings(snapshot)
          emit()
        },
        overridden() {
          try {
            const raw = window.localStorage.getItem(SIMPLE_KEY)
            return raw !== null && raw !== undefined && raw !== ''
          } catch {
            return false
          }
        },
      }
    }

    /** Local-only diagnostics preference; disabled unless explicitly enabled. */
    function createDebugStore() {
      const KEY = 'dsh-task-progress.debug'
      let snapshot = false
      try { snapshot = window.localStorage.getItem(KEY) === '1' } catch {}
      const listeners = new Set()
      return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        set(value) {
          snapshot = value === true
          try { window.localStorage.setItem(KEY, snapshot ? '1' : '0') } catch {}
          for (const listener of listeners) listener()
        },
      }
    }

    /** Local fallback while the Host flag is unavailable for this turn. */
    function simpleTurnOf(progress, now, settings) {
      if (progress === undefined || progress === null || progress.turn <= 0) return false
      if (settings === null || settings === undefined || settings.mode === 'off') return false
      if (progress.modelPercent >= 0 || (progress.tools ?? 0) > 0) return false
      const chars = (progress.taskChars ?? 0) + (progress.replyChars ?? 0)
      if (chars > (settings.chars ?? 1200)) return false
      const seconds = Number(settings.seconds ?? 30)
      if (!(seconds > 0) || !(progress.startedAt > 0)) return false
      const enteredAt = progress.done === true && progress.updatedAt > 0 ? progress.updatedAt : now
      const elapsed = enteredAt - progress.startedAt
      return elapsed >= 0 && elapsed <= seconds * 1000
    }

    /** Host truth wins when present; otherwise preserve immediate local behavior. */
    function simpleOf(store, sessionId, progress, settings, now) {
      if (progress === null || progress === undefined || progress.turn <= 0) return false
      const map = store !== null && store !== undefined ? store.simple : undefined
      const entry = map !== null && map !== undefined && sessionId !== undefined ? map[sessionId] : undefined
      if (entry !== null && entry !== undefined && entry.turn === progress.turn) return entry.simple === true
      return simpleTurnOf(progress, now, settings)
    }

    /**
     * Overlay the evaluator's estimate on the projection value.
     * @param progress - the session's `taskProgress` projection value.
     * @param judgement - this session's evaluator entry, if any.
     * @param now - wall clock used for the freshness rule.
     * @returns the value the UI should show.
     */
    function mergeJudgement(progress, judgement, now) {
      if (progress === undefined || progress === null || progress.turn <= 0) return progress
      if (progress.done === true) {
        if (progress.endedEarly !== true) return progress
        // A final model checkpoint remains authoritative after an early end.
        // The judge may be older than that checkpoint and must not roll it back.
        if (progress.source === 'model') return progress
        if (judgement === undefined || judgement === null || judgement.turn !== progress.turn) return progress
        const earlyAt = typeof judgement.at === 'number' ? judgement.at : 0
        if (earlyAt < progress.startedAt || !(judgement.percent >= 0)) return progress
        return {
          ...progress,
          percent: judgement.percent,
          phase: judgement.phase || progress.phase,
          milestone: judgement.milestone || progress.milestone,
          next: judgement.next || progress.next,
        }
      }
      // The working model's own checkpoint is the best signal while it is fresh.
      if (progress.source === 'model' && now - progress.updatedAt < MODEL_FRESH_MS) return progress
      if (judgement === undefined || judgement === null || judgement.turn !== progress.turn) return progress
      // An estimate computed before this turn began describes the previous task,
      // even if a sweep raced it onto the new turn number.
      const at = typeof judgement.at === 'number' ? judgement.at : 0
      if (at < progress.startedAt) return progress
      if (!(judgement.percent >= 0)) return progress
      return {
        ...progress,
        percent: judgement.percent,
        source: 'judge',
        phase: judgement.phase || progress.phase,
        milestone: judgement.milestone || progress.milestone,
        next: judgement.next || progress.next,
        etaMin: judgement.etaMin > 0 ? judgement.etaMin : progress.etaMin,
        updatedAt: Math.max(progress.updatedAt, judgement.at || 0),
      }
    }

    /**
     * The running task's strip above the composer.
     * @param useJudgements - hook over the evaluator/rail store.
     * @param useStyle - hook over the appearance overrides.
     */
    function makeProgressDock(useJudgements, useStyle, useSimple) {
      return function ProgressDock(props) {
        const t = props.t
        const raw = props.useProjection('taskProgress')
        const sessionId = props.session !== undefined && props.session !== null ? props.session.sessionId : undefined
        const store = useJudgements(sessionId)
        // Every hook must run before the first early return: the strip mounts
        // hidden and becomes visible later, so a hook added below a `return`
        // would change the hook count between renders and crash the slot.
        const local = useStyle()
        const simpleSettings = useSimple()
        const [hovered, setHovered] = React.useState(null)
        const [listOpen, setListOpen] = React.useState(false)
        // The rail folds by pixel distance, so it has to know its real length.
        const [barWidth, setBarWidth] = React.useState(0)
        const barRef = React.useRef(null)
        const entries = store !== null && store !== undefined && store.sessions !== null && store.sessions !== undefined
          ? store.sessions : {}
        const judgedProgress = mergeJudgement(
          raw,
          sessionId !== undefined ? entries[sessionId] : undefined,
          Date.now(),
        )
        const evidence = evidenceOf(store, sessionId, judgedProgress !== undefined && judgedProgress !== null ? judgedProgress.turn : undefined)
        const useVerified = judgedProgress !== undefined && judgedProgress !== null
          && evidence !== undefined && evidence.verifiedPercent !== null
          && (!judgedProgress.done || judgedProgress.endedEarly === true)
        const progress = useVerified
          ? {
            ...judgedProgress,
            percent: evidence.verifiedPercent,
            milestone: evidence.current?.title ?? judgedProgress.milestone,
            next: evidence.next?.title ?? judgedProgress.next,
            source: 'evidence',
            estimatedPercent: judgedProgress.percent,
          }
          : judgedProgress
        const running = props.session !== undefined && props.session !== null && props.session.running === true
        // A finished task stops counting as active immediately: the linger below
        // keeps the completed bar for a moment, then hides it even while the
        // session itself stays busy with background work.
        const active = running && progress !== undefined && progress !== null && progress.turn > 0 && progress.done !== true
        const visible = useLinger(active, LINGER_MS)
        const now = useNow(visible)
        const hasTurn = visible && progress !== undefined && progress !== null && progress.turn !== 0
        const done = hasTurn && progress.done === true
        const endedEarly = done && progress.endedEarly === true
        const known = hasTurn && progress.percent >= 0
        const simple = simpleOf(store, sessionId, progress, simpleSettings, now)
        const elapsed = hasTurn && progress.startedAt > 0 ? now - progress.startedAt : 0
        // Until the model answers or calls a tool there is nothing to classify:
        // a slow first token must not flash the simple-task line (or a bar) and
        // then switch. The strip stays hidden during that wait.
        const awaitingModel = hasTurn && !done && !known && (progress.replyChars ?? 0) === 0 && (progress.tools ?? 0) === 0
        // A long first step (or a long tool batch) has no checkpoint yet: the
        // model is blocked and cannot report. Show that a task is under
        // evaluation instead of leaving the row blank or inventing a number.
        const evaluating = hasTurn && !awaitingModel && !simple && !done && !known && progress.startedAt > 0
          && elapsed >= EVALUATING_AFTER_MS
        // A simple Q&A gets one quiet line instead of a bar, but only once it is
        // answering (or the turn has ended).
        const showSimple = hasTurn && !awaitingModel && simple && !endedEarly && (done || elapsed >= EVALUATING_AFTER_MS)
        // The ref is null whenever an early branch returns null. Re-run when the
        // bar actually appears, not merely when the lingering session changes.
        const barVisible = hasTurn && !awaitingModel && !showSimple && (done || known || evaluating)
        React.useEffect(() => {
          if (!barVisible) return undefined
          const node = barRef.current
          if (node === null || node === undefined || typeof ResizeObserver !== 'function') return undefined
          const apply = width => {
            if (!Number.isFinite(width) || width <= 0) return
            setBarWidth(previous => (Math.abs(previous - width) < 0.5 ? previous : width))
          }
          apply(node.clientWidth)
          const observer = new ResizeObserver(entries => {
            const entry = entries[0]
            if (entry !== undefined) apply(entry.contentRect.width)
          })
          observer.observe(node)
          return () => observer.disconnect()
        }, [barVisible])
        React.useEffect(() => () => hideFloatingTip(), [])
        React.useEffect(() => { if (hovered !== null) refreshFloatingTip() })
        if (!hasTurn) return null
        if (awaitingModel || (!done && !known && !evaluating && !showSimple)) return null
        if (showSimple) {
          return h(
            React.Fragment,
            null,
            h('style', { key: 'dtp-style' }, DOCK_CSS),
            h(
              'div',
              { className: 'dtp-dock dtp-simple' },
              h('span', { className: 'dtp-simple-check', 'aria-hidden': 'true' }, '✓'),
              h('span', { className: 'dtp-simple-text' }, tt(t, 'simple.note')),
            ),
          )
        }
        const percent = endedEarly ? (known ? progress.percent : 0) : done ? 100 : known ? progress.percent : 0
        const stale = running && !done && known && progress.updatedAt > 0 && now - progress.updatedAt > STALE_MS
        const phase = endedEarly ? tt(t, 'progress.endedEarly') : done ? tt(t, 'done') : known ? tt(t, `phase.${progress.phase}`) : tt(t, 'progress.evaluating')
        const next = progress.next || ''
        const detailParts = []
        if (progress.milestone !== '') detailParts.push(progress.milestone)
        if (next !== '') detailParts.push(tt(t, 'progress.next', { x: next }))
        const detail = endedEarly ? tt(t, 'progress.endedEarlyDetail') : evaluating ? tt(t, 'progress.analyzing') : detailParts.join(' · ')
        const etaRange = !done ? etaRangeOf(progress.etaMin) : null
        // Configured presentation rides CSS variables on the strip itself, so it
        // only overrides what the owner actually set; unset knobs keep the theme.
        const tuned = resolveStyle(
          store !== null && store !== undefined ? store.style : null,
          local,
        )
        const styleVars = {}
        if (tuned.explicitHeight) styleVars['--dtp-bar-height'] = `${tuned.barHeight}px`
        if (tuned.explicitColor) styleVars['--dtp-bar-color'] = tuned.barColor
        if (tuned.explicitFont) styleVars['--dtp-font-size'] = `${tuned.textFontSize}px`
        if (tuned.explicitListFont) styleVars['--dtp-list-font-size'] = `${tuned.listFontSize}px`
        if (tuned.explicitNodeSize) styleVars['--dtp-node-size'] = `${tuned.nodeSize}px`
        if (tuned.explicitDoneRing) styleVars['--dtp-node-done-ring'] = tuned.nodeDoneRing
        if (tuned.explicitDoneCenter) styleVars['--dtp-node-done-center'] = tuned.nodeDoneCenter
        if (tuned.explicitLiveRing) styleVars['--dtp-node-live-ring'] = tuned.nodeLiveRing
        if (tuned.explicitLiveCenter) styleVars['--dtp-node-live-center'] = tuned.nodeLiveCenter
        const fill = evaluating ? 0 : Math.min(100, Math.max(0, percent))
        // No minimum width: the fill head must stay exactly under the current
        // node, and a zero estimate must paint nothing.
        const fillPercent = fill
        // The rail is per turn: a milestone the evaluator superseded is a
        // completed node; the milestone on screen now is the outlined head.
        const steps = sessionId !== undefined ? railStepsOf(store, sessionId, progress.turn) : []
        const allEntries = steps
          .map((step, index) => ({ step, index }))
          .filter(entry => entry.step !== null && typeof entry.step === 'object')
        const closedEntries = allEntries.filter(entry => entry.step.endedAt > 0)
        const currentPercent = known ? Math.max(0, Math.min(100, progress.percent)) : (endedEarly ? 0 : 100)
        const ceiling = done && !endedEarly ? 100 : currentPercent
        // A node's x is the percentage it was recorded at when its step was
        // superseded — never an even slice of the rail by node count. A
        // downward re-estimate must not push a later node left of an earlier
        // one (that is the old "node 9 next to the head" symptom), so those
        // nodes hold the highest percentage seen so far and spread toward the
        // next node. Positions stay clamped to the bar and the fill head.
        const placed = []
        let floor = 0
        for (const entry of closedEntries) {
          const value = Number(entry.step.percent)
          const raw = Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : floor
          const position = Math.min(ceiling, Math.max(floor, raw))
          placed.push({ ...entry, position, held: raw < position })
          floor = position
        }
        for (let start = 0; start < placed.length;) {
          if (!placed[start].held) { start += 1; continue }
          let end = start
          while (end + 1 < placed.length && placed[end + 1].held && placed[end + 1].position === placed[start].position) {
            end += 1
          }
          const from = placed[start].position
          const next = end + 1 < placed.length ? placed[end + 1].position : ceiling
          const count = end - start + 1
          for (let step = 0; step < count; step += 1) {
            placed[start + step] = { ...placed[start + step], position: from + ((next - from) * (step + 1)) / (count + 1) }
          }
          start = end + 1
        }
        const positions = placed.map(entry => entry.position)
        // The bar is spatial, but node numbers stay chronological so the card and
        // the expanded list agree on which node is which.
        const closed = closedEntries.map((entry, index) => ({ ...entry, position: positions[index] }))
        const open = steps.length > 0 && steps[steps.length - 1] !== null && typeof steps[steps.length - 1] === 'object'
          ? { step: steps[steps.length - 1], index: steps.length - 1 }
          : undefined
        const currentIndex = open !== undefined ? open.index : steps.length
        const currentNumber = open !== undefined ? stepNumber(open.step, currentIndex) : currentIndex
        const currentLabel = progress.milestone || ''
        const currentSince = open !== undefined && open.step.endedAt === 0 && open.step.label === currentLabel
          ? open.step.at
          : (progress.updatedAt > 0 ? progress.updatedAt : progress.startedAt)
        const showCurrent = !done && !evaluating && known && currentLabel !== ''
        const listCurrentLabel = currentLabel !== ''
          ? currentLabel
          : (open !== undefined && open.step.endedAt === 0 ? open.step.label : '')
        const listCurrent = !done && listCurrentLabel !== ''
          ? {
            index: currentNumber,
            label: listCurrentLabel,
            phase: currentLabel !== '' ? progress.phase : (open !== undefined ? open.step.phase : progress.phase),
            since: currentSince,
          }
          : undefined
        const listDone = closedEntries
        const listTotal = listDone.length + (listCurrent !== undefined ? 1 : 0)
        // The Host keeps a bounded rail (up to 500 nodes), but seq keeps counting: it
        // is the true number of nodes this turn has produced.
        const lastSeq = steps.length > 0 && Number.isFinite(Number(steps[steps.length - 1]?.seq))
          ? Number(steps[steps.length - 1].seq)
          : -1
        const railTotal = lastSeq >= 0 ? lastSeq + 1 : listTotal
        // The rail is laid out in pixels: the same node set folds or unfolds as
        // the strip changes length. Nodes closer than a node diameter share one
        // counted node; when the bar grows their true positions come back, and
        // when it shrinks they fold again.
        const barPx = barWidth > 1 ? barWidth : 900
        const gapPx = Math.max(14, tuned.nodeSize + 8)
        const clusters = []
        const clusterOf = new Map()
        for (const entry of closed) {
          const x = (entry.position / 100) * barPx
          const last = clusters.length > 0 ? clusters[clusters.length - 1] : undefined
          if (last !== undefined && x - last.lastX < gapPx && x - last.firstX < gapPx * 3) {
            last.entries.push(entry)
            last.lastX = x
            last.sum += entry.position
            clusterOf.set(entry, last)
          } else {
            const created = { id: clusters.length, firstX: x, lastX: x, sum: entry.position, position: entry.position, entries: [entry] }
            clusters.push(created)
            clusterOf.set(entry, created)
          }
        }
        for (const cluster of clusters) {
          cluster.position = cluster.sum / cluster.entries.length
        }
        const groupOf = entry => clusterOf.get(entry) ?? { id: -1, entries: [entry], position: entry.position }
        const nodes = []
        const edge = position => (position < 16 ? 'start' : position > 84 ? 'end' : undefined)
        const floating = canFloatTip()
        for (const entry of closed) {
          const group = groupOf(entry)
          const cluster = group.entries.length > 1
          if (cluster && group.entries[0] !== entry) continue
          const { step, index } = entry
          const position = railPosition(cluster ? group.position : entry.position)
          const x = (position / 100) * barPx
          const liveX = (railPosition(currentPercent) / 100) * barPx
          let collisionOffset = 0
          if (showCurrent && Math.abs(x - liveX) < gapPx) {
            const left = liveX - gapPx
            const right = liveX + gapPx
            const canLeft = left >= 0
            const canRight = right <= barPx
            let target = x
            if (x <= liveX && canLeft) target = left
            else if (x >= liveX && canRight) target = right
            else if (canLeft) target = left
            else if (canRight) target = right
            collisionOffset = target - x
          }
          const label = step.label || ''
          const took = durationText(t, step.durationMs)
          const finished = timeText(step.endedAt)
          const meta = [tt(t, `phase.${step.phase}`), tt(t, 'step.percent', { n: Math.round(step.percent) })]
          meta.push(tt(t, 'step.duration', { t: took }))
          if (finished !== '') meta.push(tt(t, 'step.finished', { t: finished }))
          const key = cluster ? `cluster-${group.id}` : `step-${index}`
          const activeNode = hovered === key
          const first = cluster ? stepNumber(group.entries[0].step, group.entries[0].index) : index
          const last = cluster ? stepNumber(group.entries[group.entries.length - 1].step, group.entries[group.entries.length - 1].index) : index
          const tipModel = cluster
            ? {
                head: tt(t, 'step.clusterHead', { a: first, b: last }),
                badge: tt(t, 'step.clusterBadge', { n: group.entries.length }),
                badgeLive: false,
                title: '',
                lines: [
                  ...group.entries.slice(0, 5).map(member => ({
                    parts: [
                      { text: `${tt(t, 'step.index', { n: stepNumber(member.step, member.index) })}：`, tone: 'sub' },
                      { text: member.step.label || '', strong: true },
                      { text: ` · ${Math.round(member.step.percent)}%`, tone: 'sub' },
                    ],
                  })),
                  ...(group.entries.length > 5 ? [{ text: tt(t, 'step.more', { n: group.entries.length - 5 }), tone: 'meta' }] : []),
                ],
              }
            : {
                head: tt(t, 'step.index', { n: stepNumber(step, index) }),
                badge: tt(t, 'done'),
                badgeLive: false,
                title: label,
                lines: [{ text: meta.join(' · '), tone: 'meta' }],
              }
          const hoverIn = event => {
            setHovered(key)
            const target = event !== null && event !== undefined ? event.currentTarget : null
            if (target !== null && target !== undefined && typeof target.getBoundingClientRect === 'function') {
              showFloatingTip(tipModel, target.getBoundingClientRect(), target)
            }
          }
          const hoverOut = () => {
            setHovered(value => (value === key ? null : value))
            hideFloatingTip()
          }
          nodes.push(h(
            'button',
            {
              key,
              type: 'button',
              className: cluster ? 'dtp-node dtp-node-cluster' : 'dtp-node',
              style: {
                left: `${position}%`,
                transform: collisionOffset === 0 ? undefined : `translateX(${Math.round(collisionOffset)}px)`,
              },
              'data-edge': edge(position),
              'aria-label': cluster
                ? tt(t, 'step.clusterAria', { a: first, b: last, n: group.entries.length })
                : tt(t, 'step.node', { n: stepNumber(step, index), x: label, t: took }),
              onMouseDown: event => event.preventDefault(),
              onMouseEnter: hoverIn,
              onMouseLeave: hoverOut,
              onFocus: hoverIn,
              onBlur: hoverOut,
            },
            h('span', { className: 'dtp-node-dot' }),
            cluster ? h('span', { className: 'dtp-node-count', 'aria-hidden': 'true' }, String(group.entries.length)) : null,
            !floating && activeNode
              ? h(
                'span',
                { className: 'dtp-tip', role: 'tooltip' },
                h(
                  'span',
                  { className: 'dtp-tip-head' },
                  h('span', null, cluster
                    ? tt(t, 'step.clusterHead', { a: first, b: last })
                    : tt(t, 'step.index', { n: stepNumber(step, index) })),
                  h('span', { className: 'dtp-tip-badge' }, cluster ? tt(t, 'step.clusterBadge', { n: group.entries.length }) : tt(t, 'done')),
                ),
                cluster
                  ? h(
                    React.Fragment,
                    null,
                    ...group.entries.slice(0, 5).map((member, memberIndex) => h(
                      'span',
                      { className: 'dtp-tip-sub', key: `member-${memberIndex}` },
                      h('span', null, `${tt(t, 'step.index', { n: stepNumber(member.step, member.index) })}：`),
                      h('span', { className: 'dtp-tip-strong' }, member.step.label || ''),
                      h('span', null, ` · ${Math.round(member.step.percent)}%`),
                    )),
                    group.entries.length > 5 ? h('span', { className: 'dtp-tip-meta' }, tt(t, 'step.more', { n: group.entries.length - 5 })) : null,
                  )
                  : h('span', { className: 'dtp-tip-main' }, label),
                cluster ? null : h('span', { className: 'dtp-tip-meta' }, meta.join(' · ')),
              )
              : null,
          ))
        }
        if (showCurrent) {
          const index = currentNumber
          const position = railPosition(progress.percent)
          const took = durationText(t, Math.max(0, now - currentSince))
          const key = 'current'
          const activeNode = hovered === key
          const meta = [tt(t, `phase.${progress.phase}`), tt(t, 'step.elapsed', { t: took })]
          const tipModel = {
            head: tt(t, 'step.index', { n: index }),
            badge: tt(t, 'step.running'),
            badgeLive: true,
            title: currentLabel,
            lines: [
              ...(next !== '' ? [{ text: tt(t, 'progress.next', { x: next }), tone: 'sub' }] : []),
              { text: meta.join(' · '), tone: 'meta' },
            ],
          }
          const hoverIn = event => {
            setHovered(key)
            const target = event !== null && event !== undefined ? event.currentTarget : null
            if (target !== null && target !== undefined && typeof target.getBoundingClientRect === 'function') {
              showFloatingTip(tipModel, target.getBoundingClientRect(), target)
            }
          }
          const hoverOut = () => {
            setHovered(value => (value === key ? null : value))
            hideFloatingTip()
          }
          nodes.push(h(
            'button',
            {
              key,
              type: 'button',
              className: 'dtp-node dtp-node-current',
              style: { left: `${position}%` },
              'data-edge': edge(position),
              'aria-label': tt(t, 'step.node', { n: index, x: currentLabel, t: took }),
              onMouseDown: event => event.preventDefault(),
              onMouseEnter: hoverIn,
              onMouseLeave: hoverOut,
              onFocus: hoverIn,
              onBlur: hoverOut,
            },
            h('span', { className: 'dtp-node-dot' }),
            !floating && activeNode
              ? h(
                'span',
                { className: 'dtp-tip', role: 'tooltip' },
                h(
                  'span',
                  { className: 'dtp-tip-head' },
                  h('span', null, tt(t, 'step.index', { n: index })),
                  h('span', { className: 'dtp-tip-badge dtp-tip-badge-live' }, tt(t, 'step.running')),
                ),
                h('span', { className: 'dtp-tip-main' }, currentLabel),
                next !== '' ? h('span', { className: 'dtp-tip-sub' }, tt(t, 'progress.next', { x: next })) : null,
                h('span', { className: 'dtp-tip-meta' }, meta.join(' · ')),
              )
              : null,
          ))
        }
        return h(
          React.Fragment,
          null,
          h('style', { key: 'dtp-style' }, DOCK_CSS),
          h(
            'div',
            {
              className: 'dtp-dock',
              style: styleVars,
              'data-stale': stale ? '' : undefined,
              'data-evaluating': evaluating ? '' : undefined,
              'data-ended-early': endedEarly ? '' : undefined,
            },
            // Row 1: the task's bar and its milestone rail.
            h(
              'div',
              { className: 'dtp-row' },
              h(
                'div',
                { className: 'dtp-bar', ref: barRef },
                h(
                  'div',
                  {
                    className: 'dtp-track',
                    role: 'progressbar',
                    'aria-label': tt(t, 'progress.aria'),
                    'aria-valuemin': 0,
                    'aria-valuemax': 100,
                    'aria-valuenow': evaluating ? undefined : percent,
                    'aria-busy': evaluating ? true : undefined,
                  },
                  h('div', {
                    className: 'dtp-fill',
                    style: { width: `${fillPercent}%` },
                  }),
                  evaluating ? h('div', { className: 'dtp-scan' }) : null,
                ),
                nodes.length > 0 ? h('div', { className: 'dtp-nodes' }, nodes) : null,
              ),
              evaluating
                ? null
                : h(
                  'span',
                  { className: 'dtp-pct' },
                  `${!done && progress.source === 'todo' ? '≈' : ''}${percent}%`,
                ),
            ),
            // Row 2: what the number means — phase, current node, next node, time.
            h(
              'div',
              { className: 'dtp-row dtp-meta' },
              listTotal > 0
                ? withTooltip(listOpen ? tt(t, 'list.collapse') : tt(t, 'list.expand'), h(
                  'button',
                  {
                    type: 'button',
                    className: 'dtp-expand',
                    'aria-expanded': listOpen,
                    'aria-controls': 'dtp-node-list',
                    onClick: () => setListOpen(value => !value),
                  },
                  h('span', { className: 'dtp-expand-arrow' }, listOpen ? '▾' : '▸'),
                  h('span', { className: 'dtp-expand-label' }, tt(t, 'list.title')),
                  h('span', { className: 'dtp-expand-badge' }, String(railTotal)),
                ))
                : null,
              h('span', { className: 'dtp-phase' }, phase),
              detail === '' ? null : withTooltip(detail, h('span', { className: 'dtp-text' }, detail), 'top', { onlyWhenClipped: true }),
              !evaluating && progress.estimatedPercent !== undefined && progress.estimatedPercent !== percent
                ? h('span', { className: 'dtp-eta' }, tt(t, 'evidence.estimated', { n: progress.estimatedPercent }))
                : null,
              evaluating
                ? h('span', { className: 'dtp-eta' }, tt(t, 'progress.elapsed', { t: clock(elapsed) }))
                : etaRange !== null
                  ? h('span', { className: 'dtp-eta' }, tt(t, 'progress.etaRange', { a: etaRange[0], b: etaRange[1] }))
                  : null,
            ),
            listOpen && listTotal > 0
              ? h(
                'div',
                { className: 'dtp-list', id: 'dtp-node-list', role: 'region', 'aria-label': tt(t, 'list.aria') },
                listCurrent !== undefined
                  ? h(
                    'div',
                    { className: 'dtp-list-row dtp-list-row-live' },
                    h('span', { className: 'dtp-list-index' }, tt(t, 'step.index', { n: listCurrent.index })),
                    h('span', { className: 'dtp-list-badge dtp-list-badge-live' }, tt(t, 'step.running')),
                    h('span', { className: 'dtp-list-colon' }, tt(t, 'list.colon')),
                    h('span', { className: 'dtp-list-label', title: listCurrent.label }, listCurrent.label),
                    h('span', { className: 'dtp-list-meta' },
                      `${tt(t, `phase.${listCurrent.phase}`)} · ${tt(t, 'step.elapsed', { t: durationText(t, Math.max(0, now - listCurrent.since)) })}`),
                  )
                  : null,
                listCurrent !== undefined && listDone.length > 0
                  ? h('div', { className: 'dtp-list-rule', key: 'rule' })
                  : null,
                listDone.map(({ step, index }) => {
                  const finished = timeText(step.endedAt)
                  const meta = [
                    tt(t, 'step.percent', { n: Math.round(step.percent) }),
                    tt(t, `phase.${step.phase}`),
                    tt(t, 'step.duration', { t: durationText(t, step.durationMs) }),
                  ]
                  if (finished !== '') meta.push(tt(t, 'step.finished', { t: finished }))
                  return h(
                    'div',
                    { className: 'dtp-list-row', key: `list-${index}` },
                    h('span', { className: 'dtp-list-index' }, tt(t, 'step.index', { n: stepNumber(step, index) })),
                    h('span', { className: 'dtp-list-badge' }, tt(t, 'done')),
                    h('span', { className: 'dtp-list-colon' }, tt(t, 'list.colon')),
                    h('span', { className: 'dtp-list-label', title: step.label }, step.label),
                    h('span', { className: 'dtp-list-meta' }, meta.join(' · ')),
                  )
                }),
              )
              : null,
          ),
        )
      }
    }

    /**
     * The ring beside the session row's time label.
     * @param sessions - client sessions service (list store).
     * @param useJudgements - hook over the evaluator store.
     */
    function makeRowTrailing(sessions, useJudgements, useStyle, useSimple) {
      return function RowTrailing(props) {
        const t = props.t
        const simpleSettings = useSimple()
        // Hooks stay above every early return (the row mounts only for some
        // sessions), so the ring can reuse the same appearance overrides.
        const local = useStyle()
        const state = React.useSyncExternalStore(
          listener => sessions.list.subscribe(listener),
          () => sessions.list.getSnapshot(),
        )
        const summary = state !== null && state !== undefined && state.byId !== undefined
          ? state.byId[props.sessionId]
          : undefined
        // Idle rows need no rail polling; subscribe only when this row can show.
        const judgements = useJudgements(summary !== null && summary !== undefined && summary.running === true ? props.sessionId : undefined)
        if (summary === undefined || summary === null) return null
        if (summary.blank === true || summary.running !== true) return null
        if (summary.parentSessionId !== undefined || summary.origin === 'subagent') return null
        const live = state.projectionsBySession !== undefined && state.projectionsBySession[props.sessionId] !== undefined
          ? state.projectionsBySession[props.sessionId].values
          : undefined
        const raw = live !== undefined && live.taskProgress !== undefined
          ? live.taskProgress
          : summary.projectionValues !== undefined ? summary.projectionValues.taskProgress : undefined
        const progress = mergeJudgement(
          raw,
          judgements !== null && judgements !== undefined && judgements.sessions !== null && judgements.sessions !== undefined
            ? judgements.sessions[props.sessionId]
            : undefined,
          Date.now(),
        )
        if (progress === undefined || progress === null || progress.turn === 0) return null
        if (progress.done === true || !(progress.percent >= 0)) return null
        if (simpleOf(judgements, props.sessionId, progress, simpleSettings, Date.now())) return null
        const percent = progress.percent
        // The ring follows the same configured color as the composer bar.
        const tuned = resolveStyle(
          judgements !== null && judgements !== undefined ? judgements.style : null,
          local,
        )
        const size = 13
        const stroke = 2.25
        const radius = (size - stroke) / 2
        const length = 2 * Math.PI * radius
        const tip = progress.milestone === ''
          ? tt(t, `phase.${progress.phase}`)
          : `${tt(t, `phase.${progress.phase}`)} · ${progress.milestone}`
        return withTooltip(tip + ' · ' + percent + '%', h(
          'span',
          {
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              marginInlineStart: '6px',
              color: 'var(--dsw-alias-label-tertiary)',
              fontSize: '11px',
              lineHeight: '14px',
              fontVariantNumeric: 'tabular-nums',
              ...(tuned.explicitColor ? { '--dtp-bar-color': tuned.barColor } : {}),
            },
          },
          h(
            'svg',
            { width: size, height: size, viewBox: `0 0 ${size} ${size}`, 'aria-hidden': true, style: { display: 'block' } },
            h('circle', {
              cx: size / 2, cy: size / 2, r: radius, fill: 'none',
              stroke: 'currentColor', strokeOpacity: 0.22, strokeWidth: stroke,
            }),
            h('circle', {
              cx: size / 2, cy: size / 2, r: radius, fill: 'none',
              stroke: 'var(--dtp-bar-color,var(--dsw-alias-state-business-primary))', strokeWidth: stroke, strokeLinecap: 'round',
              strokeDasharray: `${length} ${length}`,
              strokeDashoffset: length * (1 - percent / 100),
              transform: `rotate(-90 ${size / 2} ${size / 2})`,
              style: { transition: 'stroke-dashoffset .4s ease' },
            }),
          ),
          h('span', null, `${percent}%`),
        ))
      }
    }

    /** Settings-section styles, mirroring the host's row rhythm. */
    const SETTINGS_CSS = [
      '.dtp-set{display:flex;flex-direction:column;width:100%;max-width:680px;color:var(--dsw-alias-label-primary);}',
      '.dtp-set-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin:0 0 2px;}',
      '.dtp-set-heading{margin:0;font-size:16px;font-weight:600;line-height:24px;}',
      '.dtp-set-version{flex:none;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;}',
      '.dtp-set-lead{margin:0 0 8px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);}',
      '.dtp-set-row{display:flex;align-items:center;gap:8px;padding:14px 0;',
      'border-bottom:0.5px solid var(--dsw-alias-border-l2);}',
      '.dtp-set-text{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;padding-right:24px;}',
      '.dtp-set-title{font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary);}',
      '.dtp-set-desc{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);}',
      '.dtp-set-control{display:flex;align-items:center;gap:6px;flex:none;}',
      '.dtp-set-check{width:16px;height:16px;accent-color:var(--dsw-alias-state-business-primary);cursor:pointer;}',
      '.dtp-simple-card{margin-top:16px;padding:14px 16px;display:flex;flex-direction:column;gap:12px;',
      'border:0.5px solid var(--dsw-alias-border-l2);border-radius:12px;',
      'background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#fff));}',
      '.dtp-simple-card-head{display:flex;flex-direction:column;gap:4px;}',
      '.dtp-simple-card-headline{display:flex;align-items:center;justify-content:space-between;gap:12px;}',
      '.dtp-simple-card-title{font-size:14px;line-height:22px;font-weight:600;color:var(--dsw-alias-label-primary);}',
      '.dtp-switch{position:relative;flex:none;width:36px;height:20px;padding:0;border:0;border-radius:999px;',
      'background:var(--dsw-alias-border-l2);cursor:pointer;transition:background .18s ease;}',
      '.dtp-switch[data-on]{background:#000;}',
      '.dtp-switch-slot{display:inline-flex;flex:none;align-items:center;}',
      '.dtp-switch-slot button[aria-checked="true"]{background:#000;}',
      '.dtp-switch-slot button[aria-checked="true"] span{background:#fff;}',
      '.dtp-switch-knob{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;',
      'background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.28);transition:transform .18s ease;}',
      '.dtp-switch[data-on] .dtp-switch-knob{transform:translateX(16px);}',
      '.dtp-switch:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px;}',
      '.dtp-simple-card-desc{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);}',
      '.dtp-simple-field{display:flex;align-items:center;justify-content:space-between;gap:16px;}',
      '.dtp-simple-field-text{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px;}',
      '.dtp-simple-field-label{font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);}',
      '.dtp-simple-field-desc{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);}',
      '.dtp-simple-control{display:inline-flex;align-items:center;gap:6px;flex:none;}',
      '.dtp-set-num{width:78px;height:30px;box-sizing:border-box;padding:0 8px;border-radius:8px;',
      'border:0.5px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);',
      'font:inherit;font-size:13px;font-variant-numeric:tabular-nums;}',
      '.dtp-set-num:focus-visible,.dtp-set-text-input:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px;}',
      '.dtp-set-unit{font-size:12px;color:var(--dsw-alias-label-tertiary);}',
      '.dtp-set-color{width:34px;height:30px;padding:2px;border-radius:8px;cursor:pointer;',
      'border:0.5px solid var(--dsw-alias-border-l2);background:transparent;}',
      '.dtp-set-swatch{flex:none;width:12px;height:12px;border-radius:50%;',
      'border:1px solid var(--dsw-alias-border-l1);box-sizing:border-box;}',
      '.dtp-set-text-input{width:150px;height:30px;box-sizing:border-box;padding:0 8px;border-radius:8px;',
      'border:0.5px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);',
      'font:inherit;font-size:13px;}',
      '.dtp-set-changelog{white-space:pre-wrap;overflow-wrap:anywhere;max-height:360px;overflow:auto;',
      'margin:0;padding:10px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:8px;',
      'font:inherit;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary);background:transparent;}',
      '.dtp-set-preview{display:flex;flex-direction:column;gap:4px;padding:14px 0;',
      'border-bottom:0.5px solid var(--dsw-alias-border-l2);}',
      '.dtp-set-track{position:relative;width:100%;border-radius:999px;',
      'background:var(--dsw-alias-interactive-bg-hover);overflow:hidden;}',
      '.dtp-set-fill{position:absolute;inset-block:0;inset-inline-start:0;border-radius:999px;}',
      '.dtp-set-preview-bar{position:relative;display:flex;align-items:center;',
      'padding-block:7px;margin-block:-7px;}',
      '.dtp-set-preview-bar .dtp-set-track{flex:1 1 auto;width:100%;transform-origin:center;',
      'transition:transform .22s cubic-bezier(.2,.7,.3,1),box-shadow .22s ease;}',
      '.dtp-set-preview-bar .dtp-set-track:hover{transform:scaleY(1.5);',
      'box-shadow:0 0 0 2px rgba(255,255,255,.55),0 6px 20px -6px rgba(255,255,255,.9),',
      'inset 0 1px 0 rgba(255,255,255,.6),',
      '0 2px 12px -2px color-mix(in srgb,var(--dtp-bar-color,var(--dsw-alias-state-business-primary)) 40%,transparent);}',
      '.dtp-set-nodes{position:absolute;inset:0;pointer-events:none;}',
      '@media (prefers-reduced-motion:reduce){.dtp-set-preview-bar .dtp-set-track{transition:none}}',
      '.dtp-set-caption{color:var(--dsw-alias-label-secondary);}',
      '.dtp-set-actions{display:flex;justify-content:flex-end;gap:8px;padding-top:14px;}',
      '.dtp-set-btn{height:30px;padding:0 14px;border-radius:8px;cursor:pointer;font:inherit;font-size:13px;',
      'border:0.5px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);}',
      '.dtp-set-btn:hover:enabled{background:var(--dsw-alias-interactive-bg-hover);}',
      '.dtp-set-btn:disabled{opacity:.45;cursor:default;}',
      '.dtp-changelog-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;}',
      '.dtp-changelog-copy{min-width:0;display:flex;flex-direction:column;gap:4px;}',
      '.dtp-changelog-toggle{flex:none;display:inline-flex;align-items:center;gap:5px;padding:0 10px;',
      'font-size:12px;white-space:nowrap;}',
      '.dtp-changelog-toggle:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px;}',
      '.dtp-changelog-chevron{display:inline-block;font-size:10px;line-height:1;transition:transform .16s ease;}',
      '.dtp-changelog-chevron[data-open]{transform:rotate(90deg);}',
    ].join('')

    const PANEL_CSS = [
      '.dtp-panel{display:flex;flex-direction:column;gap:10px;height:100%;min-height:100%;',
      'box-sizing:border-box;padding:12px;overflow:auto;font:inherit;line-height:1.5;}',
      '.dtp-panel-head{display:flex;align-items:center;justify-content:space-between;gap:8px;}',
      '.dtp-panel-title{font-weight:600;color:var(--dsw-alias-label-primary);}',
      '.dtp-panel-count{flex:none;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;}',
      '.dtp-panel-meta{display:flex;align-items:center;gap:10px;flex:none;}',
      '.dtp-panel-duration{color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;}',
      '.dtp-panel-done{flex:none;padding:0 7px;border-radius:999px;font-size:.85em;line-height:1.6;',
      'color:var(--dsw-alias-state-success-primary,#16a34a);',
      'background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 14%,transparent);}',
      '.dtp-panel-early{flex:none;padding:0 7px;border-radius:999px;font-size:.85em;line-height:1.6;',
      'color:var(--dsw-alias-state-warning-primary,#d97706);',
      'background:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#d97706) 14%,transparent);}',
      '.dtp-cards{display:flex;flex-direction:column;gap:8px;}',
      '.dtp-card{display:flex;gap:9px;padding:9px 10px;border:0.5px solid var(--dsw-alias-border-l1);',
      'border-radius:10px;background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#fff));cursor:pointer;}',
      '.dtp-card:hover{border-color:var(--dsw-alias-border-l2);}',
      '.dtp-card:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px;}',
      '.dtp-card-live{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 45%,var(--dsw-alias-border-l1));',
      'background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 5%,var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#fff)));}',
      '.dtp-card-rail{flex:none;width:16px;display:flex;flex-direction:column;align-items:center;}',
      '.dtp-card-dot{width:8px;height:8px;margin-top:5px;border-radius:50%;',
      'background:var(--dsw-alias-state-success-primary,#16a34a);',
      'box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 18%,transparent);}',
      '.dtp-card-live .dtp-card-dot{background:var(--dsw-alias-state-business-primary);',
      'box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-state-business-primary) 18%,transparent);}',
      '.dtp-card-line{flex:1;width:1px;min-height:10px;margin-top:3px;background:var(--dsw-alias-border-l1);}',
      '.dtp-card-body{flex:1;min-width:0;}',
      '.dtp-card-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}',
      '.dtp-card-index{color:var(--dsw-alias-label-tertiary);font-size:.85em;font-variant-numeric:tabular-nums;}',
      '.dtp-card-badge{padding:0 6px;border-radius:999px;font-size:.8em;line-height:1.6;',
      'background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 14%,transparent);',
      'color:var(--dsw-alias-state-success-primary,#16a34a);}',
      '.dtp-card-badge-live{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 14%,transparent);',
      'color:var(--dsw-alias-state-business-primary);}',
      '.dtp-card-duration{color:var(--dsw-alias-label-tertiary);',
      'font-size:.8em;font-variant-numeric:tabular-nums;}',
      '.dtp-card-percent{color:var(--dsw-alias-label-secondary);font-size:.85em;font-variant-numeric:tabular-nums;}',
      '.dtp-card-toggle{margin-inline-start:auto;color:var(--dsw-alias-label-tertiary);font-size:.8em;}',
      '.dtp-card-detail{margin-top:3px;display:flex;flex-direction:column;gap:2px;color:var(--dsw-alias-label-tertiary);',
      'font-size:.8em;font-variant-numeric:tabular-nums;}',
      '.dtp-card-correction-head{color:var(--dsw-alias-label-secondary);}',
      '.dtp-card-label{margin-top:3px;color:var(--dsw-alias-label-primary);word-break:break-word;}',
      '.dtp-card-meta{margin-top:2px;color:var(--dsw-alias-label-tertiary);font-size:.85em;}',
      '.dtp-panel-tokens{color:var(--dsw-alias-label-secondary);font-size:.85em;font-variant-numeric:tabular-nums;}',
      '.dtp-panel-debug{color:var(--dsw-alias-label-tertiary);font-size:11px;}',
      '.dtp-card-tokens{color:var(--dsw-alias-label-secondary);font-size:.78em;font-variant-numeric:tabular-nums;}',
      '.dtp-diag{margin-top:7px;padding-top:6px;border-top:0.5px solid var(--dsw-alias-border-l1);}',
      '.dtp-diag-summary{color:var(--dsw-alias-label-secondary);margin-bottom:4px;}',
      '.dtp-diag-event{margin-top:5px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:7px;padding:5px 7px;}',
      '.dtp-diag-event summary{cursor:pointer;color:var(--dsw-alias-label-secondary);}',
      '.dtp-diag-caption{margin-top:6px;color:var(--dsw-alias-label-tertiary);font-weight:600;}',
      '.dtp-diag pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:220px;overflow:auto;',
      'margin:3px 0 0;padding:6px;background:transparent;border:0.5px solid var(--dsw-alias-border-l1);',
      'border-radius:6px;font-size:11px;line-height:1.45;font-variant-numeric:normal;}',
      '.dtp-diag-error{color:var(--dsw-alias-state-warning-primary,#d97706);}',
      '.dtp-panel-tabs{display:flex;gap:5px;flex-wrap:wrap;}',
      '.dtp-panel-tab{height:26px;padding:0 9px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:999px;',
      'background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;font:inherit;font-size:11px;}',
      '.dtp-panel-tab[data-active]{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-border-l2);}',
      '.dtp-panel-tab:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px;}',
      '.dtp-panel-note{color:var(--dsw-alias-label-tertiary);font-size:11px;}',
      '.dtp-work-step,.dtp-raw-step{margin-top:5px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:7px;padding:5px 7px;}',
      '.dtp-work-step summary,.dtp-raw-step summary{cursor:pointer;color:var(--dsw-alias-label-secondary);}',
      '.dtp-work-summary{margin-top:4px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere;}',
      '.dtp-work-step pre,.dtp-raw-step pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:240px;overflow:auto;',
      'margin:5px 0 0;padding:6px;background:transparent;border:0.5px solid var(--dsw-alias-border-l1);border-radius:6px;font-size:11px;}',
      '.dtp-panel-verified{color:var(--dsw-alias-state-success-primary,#16a34a);font-size:.85em;font-variant-numeric:tabular-nums;}',
      '.dtp-evidence-list{display:flex;flex-direction:column;gap:8px;}',
      '.dtp-evidence-item{padding:9px 10px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:10px;',
      'background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#fff));}',
      '.dtp-evidence-head{display:flex;gap:7px;align-items:center;flex-wrap:wrap;}',
      '.dtp-evidence-id{color:var(--dsw-alias-label-tertiary);font-size:.75em;overflow-wrap:anywhere;}',
      '.dtp-evidence-meta{margin-top:4px;color:var(--dsw-alias-label-secondary);font-size:.85em;}',
      '.dtp-evidence-detail{margin-top:5px;}',
      '.dtp-evidence-detail summary{cursor:pointer;color:var(--dsw-alias-label-secondary);}',
      '.dtp-evidence-entry{margin-top:5px;color:var(--dsw-alias-label-tertiary);font-size:11px;overflow-wrap:anywhere;}',
      '.dtp-panel-empty{padding:18px 4px;text-align:center;color:var(--dsw-alias-label-tertiary);}',
    ].join('')

    const FOOTER_CSS = [
      '.dtp-footer-action{flex:none;width:28px;height:28px;padding:6px;border:0;',
      'border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);',
      'cursor:pointer;display:inline-flex;align-items:center;justify-content:center;}',
      '.dtp-footer-action:hover{background:var(--dsw-alias-interactive-bg-hover);',
      'color:var(--dsw-alias-label-secondary);}',
      '.dtp-footer-action:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);',
      'outline-offset:1px;}',
      '.dtp-footer-action svg{width:17px;height:17px;}',
    ].join('')

    /**
     * The Settings section: four rows plus a live preview.
     * @param store - appearance override store (set/reset).
     * @param useStyle - hook over the overrides.
     * @param useJudgements - hook over the evaluator store (carries the Host config).
     */
    function makeSettingsPage(store, useStyle, useJudgements, simpleStore, useSimple, debugStore, useDebug, useLocaleId) {
      return function TaskProgressSettings(props) {
        const t = props.t
        const [hoveredPreview, setHoveredPreview] = React.useState(null)
        const [changelogOpen, setChangelogOpen] = React.useState(false)
        React.useEffect(() => () => hideFloatingTip(), [])
        React.useEffect(() => { if (hoveredPreview !== null) refreshFloatingTip() })
        const local = useStyle()
        const judgements = useJudgements()
        const simple = useSimple()
        const debug = useDebug()
        const activeLocale = useLocaleId()
        const changelog = localizedChangelog(judgements, activeLocale)
        const tuned = resolveStyle(
          judgements !== null && judgements !== undefined ? judgements.style : null,
          local,
        )
        const version = judgements !== null && judgements !== undefined && typeof judgements.version === 'string' ? judgements.version : ''
        const overridden = Object.keys(local !== null && local !== undefined ? local : {}).length > 0 || simpleStore.overridden()
        const commitNumber = (key, min, max) => event => {
          const parsed = Math.round(Number(event.target.value))
          const value = Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : 0
          store.set({ [key]: value })
        }
        const commitColor = event => store.set({ barColor: String(event.target.value).slice(0, 40) })
        const colorRow = (title, desc, key, value, fallback) => row(title, desc, [
          fallback !== undefined
            ? h('span', { className: 'dtp-set-swatch', style: { background: fallback }, title: tt(t, 'settings.color.bar'), 'aria-hidden': 'true' })
            : null,
          h('input', {
            key: `sw-${key}`, className: 'dtp-set-color', type: 'color',
            value: /^#[0-9a-fA-F]{6}$/u.test(value) ? value : (/^#[0-9a-fA-F]{6}$/u.test(fallback ?? '') ? fallback : '#2f6df6'),
            'aria-label': title,
            onChange: event => store.set({ [key]: event.target.value }),
          }),
          h('input', {
            key: `tx-${key}`, className: 'dtp-set-text-input', type: 'text', spellCheck: false,
            defaultValue: value, placeholder: tt(t, 'settings.color.auto'),
            'aria-label': title,
            onBlur: event => store.set({ [key]: String(event.target.value).slice(0, 40) }),
            onKeyDown: blurOnEnter,
          }),
        ])
        const blurOnEnter = event => { if (event.key === 'Enter') event.currentTarget.blur() }
        const color = tuned.barColor === '' ? 'var(--dsw-alias-state-business-primary)' : tuned.barColor
        const barColorHex = /^#[0-9a-fA-F]{6}$/u.test(tuned.barColor) ? tuned.barColor : '#2f6df6'
        const previewVars = {
          '--dtp-bar-color': color,
          '--dtp-node-size': `${tuned.nodeSize}px`,
          ...(tuned.explicitDoneRing ? { '--dtp-node-done-ring': tuned.nodeDoneRing } : {}),
          ...(tuned.explicitDoneCenter ? { '--dtp-node-done-center': tuned.nodeDoneCenter } : {}),
          ...(tuned.explicitLiveRing ? { '--dtp-node-live-ring': tuned.nodeLiveRing } : {}),
          ...(tuned.explicitLiveCenter ? { '--dtp-node-live-center': tuned.nodeLiveCenter } : {}),
        }
        const row = (title, desc, control) => h('div', { className: 'dtp-set-row', key: title },
          h('div', { className: 'dtp-set-text' },
            h('div', { className: 'dtp-set-title' }, title),
            h('div', { className: 'dtp-set-desc' }, desc),
          ),
          h('div', { className: 'dtp-set-control' }, control),
        )
        const previewDuration = seconds => tt(t, 'duration.minSec', { m: Math.floor(seconds / 60), s: seconds % 60 })
        const floatingPreview = canFloatTip()
        const previewNode = (index, left, live) => {
          const key = `preview-${index}`
          const active = hoveredPreview === key
          const label = tt(t, live ? 'settings.preview.live' : 'settings.preview.done')
          const elapsed = previewDuration(live ? 65 : 130)
          const meta = live
            ? `${tt(t, 'phase.execute')} · ${tt(t, 'step.elapsed', { t: elapsed })}`
            : `${tt(t, 'phase.execute')} · ${tt(t, 'step.duration', { t: elapsed })} · ${tt(t, 'step.finished', { t: '14:32' })}`
          const tipModel = {
            head: tt(t, 'step.index', { n: index }),
            badge: tt(t, live ? 'step.running' : 'done'),
            badgeLive: live,
            title: label,
            lines: [
              ...(live ? [{ text: tt(t, 'progress.next', { x: tt(t, 'settings.preview.next') }), tone: 'sub' }] : []),
              { text: meta, tone: 'meta' },
            ],
          }
          const hoverIn = event => {
            setHoveredPreview(key)
            const target = event !== null && event !== undefined ? event.currentTarget : null
            if (target !== null && target !== undefined && typeof target.getBoundingClientRect === 'function') {
              showFloatingTip(tipModel, target.getBoundingClientRect(), target)
            }
          }
          const hoverOut = () => {
            setHoveredPreview(value => (value === key ? null : value))
            hideFloatingTip()
          }
          return h(
            'button',
            {
              key,
              type: 'button',
              className: live ? 'dtp-node dtp-node-current' : 'dtp-node',
              style: { left },
              'aria-label': tt(t, 'step.node', { n: index, x: label, t: elapsed }),
              onMouseDown: event => event.preventDefault(),
              onMouseEnter: hoverIn,
              onMouseLeave: hoverOut,
              onFocus: hoverIn,
              onBlur: hoverOut,
            },
            h('span', { className: 'dtp-node-dot' }),
            !floatingPreview && active
              ? h(
                'span',
                { className: 'dtp-tip', role: 'tooltip' },
                h(
                  'span',
                  { className: 'dtp-tip-head' },
                  h('span', null, tt(t, 'step.index', { n: index })),
                  h('span', { className: live ? 'dtp-tip-badge dtp-tip-badge-live' : 'dtp-tip-badge' }, tt(t, live ? 'step.running' : 'done')),
                ),
                h('span', { className: 'dtp-tip-main' }, label),
                live ? h('span', { className: 'dtp-tip-sub' }, tt(t, 'progress.next', { x: tt(t, 'settings.preview.next') })) : null,
                h('span', { className: 'dtp-tip-meta' }, meta),
              )
              : null,
          )
        }
        return h(
          React.Fragment,
          null,
          h('style', { key: 'dtp-set-style' }, DOCK_CSS + SETTINGS_CSS),
          h('div', { className: 'dtp-set' },
            h('div', { className: 'dtp-set-head' },
              h('h2', { className: 'dtp-set-heading' }, tt(t, 'settings.title')),
              version === '' ? null : h('span', { className: 'dtp-set-version' }, 'v' + version),
            ),
            h('p', { className: 'dtp-set-lead' }, tt(t, 'settings.lead')),
            row(tt(t, 'settings.height'), tt(t, 'settings.height.desc'), [
              h('input', {
                key: `h${tuned.barHeight}`, className: 'dtp-set-num', type: 'number',
                min: 2, max: 24, step: 1, defaultValue: tuned.barHeight,
                'aria-label': tt(t, 'settings.height'),
                onBlur: commitNumber('barHeight', 2, 24), onKeyDown: blurOnEnter,
              }),
              h('span', { key: 'u', className: 'dtp-set-unit' }, 'px'),
            ]),
            row(tt(t, 'settings.color'), tt(t, 'settings.color.desc'), [
              h('input', {
                key: 'swatch', className: 'dtp-set-color', type: 'color',
                value: /^#[0-9a-fA-F]{6}$/u.test(tuned.barColor) ? tuned.barColor : '#2f6df6',
                'aria-label': tt(t, 'settings.color'),
                onChange: event => store.set({ barColor: event.target.value }),
              }),
              h('input', {
                key: `c${tuned.barColor}`, className: 'dtp-set-text-input', type: 'text', spellCheck: false,
                defaultValue: tuned.barColor, placeholder: tt(t, 'settings.color.auto'),
                'aria-label': tt(t, 'settings.color.value'),
                onBlur: commitColor, onKeyDown: blurOnEnter,
              }),
            ]),
            row(tt(t, 'settings.font'), tt(t, 'settings.font.desc'), [
              h('input', {
                key: `f${tuned.textFontSize}`, className: 'dtp-set-num', type: 'number',
                min: 9, max: 24, step: 1, defaultValue: tuned.textFontSize,
                'aria-label': tt(t, 'settings.font'),
                onBlur: commitNumber('textFontSize', 9, 24), onKeyDown: blurOnEnter,
              }),
              h('span', { key: 'u', className: 'dtp-set-unit' }, 'px'),
            ]),
            row(tt(t, 'settings.listFont'), tt(t, 'settings.listFont.desc'), [
              h('input', {
                key: `l${tuned.listFontSize}`, className: 'dtp-set-num', type: 'number',
                min: 9, max: 24, step: 1, defaultValue: tuned.listFontSize,
                'aria-label': tt(t, 'settings.listFont'),
                onBlur: commitNumber('listFontSize', 9, 24), onKeyDown: blurOnEnter,
              }),
              h('span', { key: 'u', className: 'dtp-set-unit' }, 'px'),
            ]),
            row(tt(t, 'settings.nodeSize'), tt(t, 'settings.nodeSize.desc'), [
              h('input', {
                key: `n${tuned.nodeSize}`, className: 'dtp-set-num', type: 'number',
                min: 4, max: 16, step: 1, defaultValue: tuned.nodeSize,
                'aria-label': tt(t, 'settings.nodeSize'),
                onBlur: commitNumber('nodeSize', 4, 16), onKeyDown: blurOnEnter,
              }),
              h('span', { key: 'u', className: 'dtp-set-unit' }, 'px'),
            ]),
            colorRow(tt(t, 'settings.nodeDoneRing'), tt(t, 'settings.nodeDoneRing.desc'), 'nodeDoneRing', tuned.nodeDoneRing),
            colorRow(tt(t, 'settings.nodeDoneCenter'), tt(t, 'settings.nodeDoneCenter.desc'), 'nodeDoneCenter', tuned.nodeDoneCenter, barColorHex),
            colorRow(tt(t, 'settings.nodeLiveRing'), tt(t, 'settings.nodeLiveRing.desc'), 'nodeLiveRing', tuned.nodeLiveRing, barColorHex),
            colorRow(tt(t, 'settings.nodeLiveCenter'), tt(t, 'settings.nodeLiveCenter.desc'), 'nodeLiveCenter', tuned.nodeLiveCenter),
            h('div', { className: 'dtp-set-preview' },
              h(
                'div',
                { className: 'dtp-set-preview-bar', style: previewVars },
                h('div', { className: 'dtp-set-track', style: { height: `${tuned.barHeight}px` } },
                  h('div', {
                    className: 'dtp-set-fill',
                    style: { width: '74%', background: color },
                  }),
                ),
                h('div', { className: 'dtp-set-nodes' },
                  previewNode(0, '33.33%', false),
                  previewNode(1, '74%', true),
                ),
              ),
              h('div', { className: 'dtp-set-caption', style: { fontSize: `${tuned.textFontSize}px` } },
                tt(t, 'settings.preview')),
            ),
            h('div', { className: 'dtp-simple-card', key: 'simple-card' },
              h('div', { className: 'dtp-simple-card-head' },
                h('div', { className: 'dtp-simple-card-headline' },
                  h('div', { className: 'dtp-simple-card-title' }, tt(t, 'settings.simple')),
                  h('span', { className: 'dtp-switch-slot' },
                    DshSwitch !== null
                      ? h(DshSwitch, {
                        checked: simple.mode === 'auto',
                        onChange: next => simpleStore.set({ mode: next ? 'auto' : 'off' }),
                        label: tt(t, 'settings.simple'),
                      })
                      : h('button', {
                        type: 'button', role: 'switch', className: 'dtp-switch',
                        'aria-checked': simple.mode === 'auto',
                        'aria-label': tt(t, 'settings.simple'),
                        'data-on': simple.mode === 'auto' ? '' : undefined,
                        onClick: () => simpleStore.set({ mode: simple.mode === 'auto' ? 'off' : 'auto' }),
                      }, h('span', { className: 'dtp-switch-knob' })),
                  ),
                ),
                h('div', { className: 'dtp-simple-card-desc' }, tt(t, 'settings.simple.desc')),
              ),
              h('div', { className: 'dtp-simple-field' },
                h('div', { className: 'dtp-simple-field-text' },
                  h('div', { className: 'dtp-simple-field-label' }, tt(t, 'settings.simple.seconds')),
                  h('div', { className: 'dtp-simple-field-desc' }, tt(t, 'settings.simple.seconds.desc')),
                ),
                h('span', { className: 'dtp-simple-control' },
                  h('input', {
                    key: 'ss' + simple.seconds, className: 'dtp-set-num', type: 'number',
                    min: 1, max: 3600, step: 1, defaultValue: simple.seconds,
                    'aria-label': tt(t, 'settings.simple.seconds'),
                    onBlur: event => {
                      const parsed = Math.round(Number(event.target.value))
                      simpleStore.set({ seconds: Number.isFinite(parsed) ? Math.min(3600, Math.max(1, parsed)) : 30 })
                    },
                    onKeyDown: blurOnEnter,
                  }),
                  h('span', { className: 'dtp-set-unit' }, tt(t, 'settings.simple.unit.sec')),
                ),
              ),
              h('div', { className: 'dtp-simple-field' },
                h('div', { className: 'dtp-simple-field-text' },
                  h('div', { className: 'dtp-simple-field-label' }, tt(t, 'settings.simple.chars')),
                  h('div', { className: 'dtp-simple-field-desc' }, tt(t, 'settings.simple.chars.desc')),
                ),
                h('span', { className: 'dtp-simple-control' },
                  h('input', {
                    key: 'sc' + simple.chars, className: 'dtp-set-num', type: 'number',
                    min: 0, max: 100000, step: 50, defaultValue: simple.chars,
                    'aria-label': tt(t, 'settings.simple.chars'),
                    onBlur: event => {
                      const parsed = Math.round(Number(event.target.value))
                      simpleStore.set({ chars: Number.isFinite(parsed) ? Math.min(100000, Math.max(0, parsed)) : 1200 })
                    },
                    onKeyDown: blurOnEnter,
                  }),
                  h('span', { className: 'dtp-set-unit' }, tt(t, 'settings.simple.unit.chars')),
                ),
              ),
            ),
            h('div', { className: 'dtp-simple-card', key: 'debug-card' },
              h('div', { className: 'dtp-simple-card-headline' },
                h('div', { className: 'dtp-simple-card-title' }, tt(t, 'settings.debug')),
                h('span', { className: 'dtp-switch-slot' },
                  DshSwitch !== null
                    ? h(DshSwitch, { checked: debug, className: 'dtp-debug-switch', onChange: next => debugStore.set(next), label: tt(t, 'settings.debug') })
                    : h('button', {
                      type: 'button', role: 'switch', className: 'dtp-switch dtp-debug-switch',
                      'aria-checked': debug, 'aria-label': tt(t, 'settings.debug'), 'data-on': debug ? '' : undefined,
                      onClick: () => debugStore.set(!debug),
                    }, h('span', { className: 'dtp-switch-knob' })),
                ),
              ),
              h('div', { className: 'dtp-simple-card-desc' }, tt(t, 'settings.debug.desc')),
            ),
            h('section', { className: 'dtp-simple-card', key: 'changelog-card' },
              h('div', { className: 'dtp-changelog-head' },
                h('div', { className: 'dtp-changelog-copy' },
                  h('div', { className: 'dtp-simple-card-title' }, tt(t, 'settings.changelog')),
                ),
                h('button', {
                  type: 'button',
                  className: 'dtp-set-btn dtp-changelog-toggle',
                  'aria-expanded': changelogOpen,
                  'aria-controls': 'dtp-changelog-body',
                  onClick: () => setChangelogOpen(open => !open),
                },
                h('span', {
                  className: 'dtp-changelog-chevron',
                  'aria-hidden': 'true',
                  'data-open': changelogOpen ? '' : undefined,
                }, '▸'),
                tt(t, changelogOpen ? 'settings.changelog.collapse' : 'settings.changelog.expand')),
              ),
              changelogOpen
                ? h('pre', { id: 'dtp-changelog-body', className: 'dtp-set-changelog' },
                  changelog !== '' ? changelog : tt(t, 'settings.changelog.empty'))
                : null,
            ),
            h('div', { className: 'dtp-set-actions' },
              h('button', {
                type: 'button', className: 'dtp-set-btn', disabled: !overridden,
                onClick: () => { store.reset(); simpleStore.reset() },
              }, tt(t, 'settings.reset')),
            ),
          ),
        )
      }
    }

    /** The right Sidebar tab: every node of the completed turn as a card, in time order. */
    function makeNodePanel(useJudgements, sessions, useDebug) {
      return function NodePanel(props) {
        const t = props.t
        const sessionId = props.sessionId
        const judgements = useJudgements(sessionId)
        const state = React.useSyncExternalStore(
          listener => (sessions !== null && sessions !== undefined && sessions.list !== null
            && sessions.list !== undefined && typeof sessions.list.subscribe === 'function'
            ? sessions.list.subscribe(listener)
            : () => {}),
          () => (sessions !== null && sessions !== undefined && sessions.list !== null
            && sessions.list !== undefined && typeof sessions.list.getSnapshot === 'function'
            ? sessions.list.getSnapshot()
            : undefined),
        )
        const [openCards, setOpenCards] = React.useState({})
        const [storedView, setView] = React.useState('progress')
        const debug = useDebug()
        const view = !debug && storedView === 'raw' ? 'progress' : storedView
        const storedRail = sessionId !== undefined && judgements !== null && judgements !== undefined
          && judgements.rails !== null && judgements.rails !== undefined
          ? judgements.rails[sessionId]
          : undefined
        const diagnostics = sessionId !== undefined && judgements !== null && judgements !== undefined
          && judgements.diagnostics !== null && judgements.diagnostics !== undefined
          ? judgements.diagnostics[sessionId]
          : undefined
        const rawSteps = sessionId !== undefined && judgements !== null && judgements !== undefined
          && judgements.workSteps !== null && judgements.workSteps !== undefined
          ? judgements.workSteps[sessionId]
          : undefined
        const evidence = sessionId !== undefined && judgements !== null && judgements !== undefined
          && judgements.evidence !== null && judgements.evidence !== undefined
          ? judgements.evidence[sessionId]
          : undefined
        const summary = state !== null && state !== undefined && state.byId !== undefined
          ? state.byId[sessionId]
          : undefined
        const current = state !== null && state !== undefined && state.projectionsBySession !== undefined
          && state.projectionsBySession[sessionId] !== undefined
          ? state.projectionsBySession[sessionId].values
          : undefined
        const raw = current !== undefined && current.taskProgress !== undefined
          ? current.taskProgress
          : summary !== undefined && summary.projectionValues !== undefined
            ? summary.projectionValues.taskProgress
            : undefined
        const progress = mergeJudgement(
          raw,
          judgements !== null && judgements !== undefined && judgements.sessions !== undefined
            ? judgements.sessions[sessionId]
            : undefined,
          Date.now(),
        )
        // A newer projection is authoritative even before the Host's next sweep.
        // Historical sessions without a projection may still open their stored rail.
        const rail = storedRail !== undefined && storedRail !== null
          && (progress === undefined || progress === null || storedRail.turn === progress.turn)
          ? storedRail
          : undefined
        const progressTurn = progress !== undefined && progress !== null ? progress.turn : rail?.turn
        const workSteps = rawSteps !== undefined && rawSteps !== null && rawSteps.turn === progressTurn && Array.isArray(rawSteps.steps)
          ? rawSteps.steps
          : []
        const ledger = evidence !== undefined && evidence !== null && evidence.turn === progressTurn
          && Array.isArray(evidence.milestones) && evidence.milestones.length > 0
          ? evidence
          : undefined
        const diagnostic = debug && diagnostics !== undefined && diagnostics !== null
          && diagnostics.turn === progressTurn
          ? diagnostics : undefined
        // The Host closes the last node on its next sweep; the completed
        // turn's card should not read "in progress" in the meantime.
        const done = progress !== undefined && progress !== null && progress.done === true
          && rail !== null && rail !== undefined && progress.turn === rail.turn
        const doneAt = done ? (progress.updatedAt > 0 ? progress.updatedAt : Date.now()) : 0
        const endedEarly = done && progress.endedEarly === true
        const railStartedAt = rail !== null && rail !== undefined && Number(rail.startedAt) > 0
          ? Number(rail.startedAt)
          : 0
        const railEndAt = rail !== null && rail !== undefined && Number(rail.closedAt) > 0
          ? Number(rail.closedAt)
          : (done === true ? doneAt : Date.now())
        const totalMs = railStartedAt > 0 ? Math.max(0, railEndAt - railStartedAt) : 0
        const steps = rail !== null && rail !== undefined && Array.isArray(rail.steps)
          ? rail.steps.filter(step => step !== null && typeof step === 'object')
          : []
        const panelLastSeq = steps.length > 0 && Number.isFinite(Number(steps[steps.length - 1].seq))
          ? Number(steps[steps.length - 1].seq)
          : -1
        const panelTotal = panelLastSeq >= 0 ? panelLastSeq + 1 : steps.length
        const usageKind = usage => tt(t, usage !== undefined && usage.estimated === true ? 'diag.estimated' : 'diag.actual')
        const evidenceStatus = status => status === 'done' ? tt(t, 'done')
          : status === 'in_progress' ? tt(t, 'step.running')
            : status === 'removed' ? tt(t, 'evidence.removed') : tt(t, 'evidence.pending')
        const workStepsForNode = (step, index) => {
          const start = Number(step.at) || 0
          const next = steps[index + 1]
          const end = next !== undefined ? (Number(next.at) || Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER
          return workSteps.filter(event => Number(event.time) >= start && Number(event.time) < end)
        }
        const renderWorkStep = event => h('details', { className: 'dtp-work-step', key: event.id, onClick: e => e.stopPropagation(), onKeyDown: e => e.stopPropagation() },
          h('summary', null, timeText(event.time) + ' · ' + String(event.title) + (event.status === 'error' ? ' · 错误' : '')),
          event.summary !== '' ? h('div', { className: 'dtp-work-summary' }, event.summary) : null,
          debug ? h('pre', null, JSON.stringify(event.raw ?? event, null, 2)) : null,
        )
        const evidenceCards = ledger === undefined ? [] : ledger.milestones.map(milestone => h('div', { className: 'dtp-evidence-item', key: milestone.id },
          h('div', { className: 'dtp-evidence-head' },
            h('strong', null, milestone.title),
            h('span', { className: 'dtp-card-badge' }, evidenceStatus(milestone.status)),
          ),
          h('div', { className: 'dtp-evidence-id' }, tt(t, 'evidence.id', { id: milestone.id })),
          h('div', { className: 'dtp-evidence-meta' }, tt(t, 'evidence.acceptance', { x: milestone.acceptance })),
          h('details', { className: 'dtp-evidence-detail' },
            h('summary', null, tt(t, 'evidence.items', { n: milestone.evidence.length })),
            milestone.evidence.map(item => h('div', { className: 'dtp-evidence-entry', key: item.id },
              timeText(item.at) + ' · ' + String(item.summary) + (item.status === 'failed' ? ' · 失败' : (item.status === 'passed' ? ' · 已验证' : '')),
            )),
          ),
        ))
        const cards = steps.map((step, index) => {
          const closed = step.endedAt > 0
          const live = !closed && !done
          const ended = closed ? step.endedAt : (done ? Math.max(step.at, doneAt) : 0)
          const took = closed ? step.durationMs : (live ? Math.max(0, Date.now() - step.at) : Math.max(0, ended - step.at))
          const meta = [tt(t, `phase.${step.phase}`)]
          if (!live) {
            const finished = timeText(ended)
            if (finished !== '') meta.push(tt(t, 'step.finished', { t: finished }))
          }
          const percent = Math.round(Number(step.percent) || 0)
          const original = Number.isFinite(Number(step.originalPercent)) ? Math.round(Number(step.originalPercent)) : percent
          const corrections = Number(step.corrections) || 0
          const history = Array.isArray(step.correctionHistory) ? step.correctionHistory : []
          const rows = history.length > 0 ? history : (corrections > 0 ? [{ from: original, to: percent }] : [])
          const open = openCards[index] === true
          const seq = stepNumber(step, index)
          const linkedSteps = workStepsForNode(step, index)
          const nodeUsage = diagnostic !== undefined && diagnostic.nodes !== undefined ? diagnostic.nodes[String(seq)] : undefined
          const nodeEvents = diagnostic !== undefined && Array.isArray(diagnostic.events)
            ? diagnostic.events.filter(event => event.nodeSeq !== null && event.nodeSeq !== undefined && Number(event.nodeSeq) === seq)
            : []
          const toggle = () => setOpenCards(previous => ({ ...previous, [index]: !previous[index] }))
          return h(
            'div',
            {
              className: live ? 'dtp-card dtp-card-live' : 'dtp-card',
              key: `card-${index}`,
              role: 'button',
              tabIndex: 0,
              'aria-expanded': open,
              onClick: toggle,
              onKeyDown: event => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  toggle()
                }
              },
            },
            h(
              'div',
              { className: 'dtp-card-rail' },
              h('span', { className: 'dtp-card-dot' }),
              h('span', { className: 'dtp-card-line' }),
            ),
            h(
              'div',
              { className: 'dtp-card-body' },
              h(
                'div',
                { className: 'dtp-card-head' },
                h('span', { className: 'dtp-card-index' }, tt(t, 'step.index', { n: stepNumber(step, index) })),
                h(
                  'span',
                  { className: live ? 'dtp-card-badge dtp-card-badge-live' : 'dtp-card-badge' },
                  live ? tt(t, 'step.running') : tt(t, 'step.percent', { n: percent }),
                ),
                live ? h('span', { className: 'dtp-card-percent' }, tt(t, 'step.percent', { n: percent })) : null,
                h(
                  'span',
                  { className: 'dtp-card-duration' },
                  live
                    ? tt(t, 'step.elapsed', { t: durationText(t, took) })
                    : tt(t, 'step.duration', { t: durationText(t, took) }),
                ),
                view === 'steps'
                  ? h('span', { className: 'dtp-card-tokens' }, tt(t, 'view.linked', { n: linkedSteps.length }))
                  : null,
                view === 'progress' && nodeUsage !== undefined
                  ? h('span', { className: 'dtp-card-tokens' }, tt(t, 'diag.total', { n: nodeUsage.total, kind: usageKind(nodeUsage) }) + ' · ' + tt(t, 'diag.calls', { n: nodeUsage.calls }))
                  : null,
                h('span', { className: 'dtp-card-toggle', 'aria-hidden': 'true' }, open ? '▾' : '▸'),
              ),
              h('div', { className: 'dtp-card-label' }, step.label),
              h('div', { className: 'dtp-card-meta' }, meta.join(' · ')),
              open
                ? h(
                  'div',
                  { className: 'dtp-card-detail' },
                  closed
                    ? (corrections === 0
                      ? h('div', { className: 'dtp-card-correction' }, tt(t, 'card.noCorrection'))
                      : [
                        h('div', { className: 'dtp-card-correction dtp-card-correction-head' }, tt(t, 'card.correctedCount', { n: corrections })),
                        ...rows.map((item, rowIndex) => h(
                          'div', { className: 'dtp-card-correction', key: 'correction-' + rowIndex },
                          tt(t, 'card.correctionRow', { i: rowIndex + 1, from: Math.round(Number(item.from) || 0), to: Math.round(Number(item.to) || 0) }),
                        )),
                      ])
                    : null,
                  view === 'steps'
                    ? h('div', { className: 'dtp-work-links' },
                      linkedSteps.length === 0
                        ? h('div', { className: 'dtp-panel-note' }, tt(t, 'view.noLinked'))
                        : linkedSteps.map(renderWorkStep),
                    )
                    : null,
                  diagnostic !== undefined
                    ? h('div', { className: 'dtp-diag' },
                      h('div', { className: 'dtp-diag-summary' }, nodeUsage !== undefined
                        ? tt(t, 'diag.total', { n: nodeUsage.total, kind: usageKind(nodeUsage) }) + ' · ' + tt(t, 'diag.calls', { n: nodeUsage.calls })
                        : tt(t, 'diag.none')),
                      ...nodeEvents.map(event => h('details', { className: 'dtp-diag-event', key: 'eval-' + event.id, onClick: event => event.stopPropagation(), onKeyDown: event => event.stopPropagation() },
                        h('summary', null, '#' + String(event.id) + ' · ' + tt(t, 'diag.total', { n: event.usage.total, kind: usageKind(event.usage) }) + ' · ' + String(event.status)),
                        event.error !== '' ? h('div', { className: 'dtp-diag-error' }, event.error) : null,
                        h('div', { className: 'dtp-diag-caption' }, tt(t, 'diag.prompt')),
                        h('pre', null, String(event.system ?? '') + '\n\n' + String(event.prompt ?? '')),
                        h('div', { className: 'dtp-diag-caption' }, tt(t, 'diag.report')),
                        h('pre', null, String(event.raw ?? '')),
                        h('div', { className: 'dtp-diag-caption' }, tt(t, 'diag.parsed')),
                        h('pre', null, JSON.stringify(event.judgement ?? null, null, 2)),
                      )),
                    )
                    : null,
                )
                : null,
            ),
          )
        })
        return h(
          React.Fragment,
          null,
          h('style', { key: 'dtp-panel-style' }, PANEL_CSS),
          h(
            'div',
            { className: 'dtp-panel' },
            h(
              'div',
              { className: 'dtp-panel-head' },
              h('span', { className: 'dtp-panel-title' }, tt(t, 'tab.heading')),
              endedEarly ? h('span', { className: 'dtp-panel-early' }, tt(t, 'progress.endedEarly')) : null,
              done && !endedEarly ? h('span', { className: 'dtp-panel-done' }, tt(t, 'done')) : null,
              h(
                'div',
                { className: 'dtp-panel-meta' },
                h('span', { className: 'dtp-panel-count' }, tt(t, 'tab.count', { n: panelTotal })),
              ledger !== undefined ? h('span', { className: 'dtp-panel-verified' }, tt(t, 'evidence.verified', { n: ledger.verifiedPercent })) : null,
              ledger !== undefined && progress !== undefined && progress !== null && progress.source !== 'done' && progress.percent !== ledger.verifiedPercent
                ? h('span', { className: 'dtp-panel-duration' }, tt(t, 'evidence.estimated', { n: progress.percent }))
                : null,
                totalMs > 0
                  ? h('span', { className: 'dtp-panel-duration' }, tt(t, 'tab.duration', { t: totalTimeText(t, totalMs) }))
                  : null,
                (view === 'progress' || view === 'steps') && diagnostic !== undefined
                  ? h('span', { className: 'dtp-panel-tokens' }, tt(t, 'diag.total', { n: diagnostic.total.total, kind: usageKind(diagnostic.total) }) + ' · ' + tt(t, 'diag.calls', { n: diagnostic.calls ?? diagnostic.events.length }))
                  : null,
              ),
            ),
            h('div', { className: 'dtp-panel-tabs', role: 'tablist' },
              (debug ? ['progress', 'steps', 'evidence', 'raw'] : ['progress', 'steps', 'evidence']).map(mode => h('button', {
                key: mode, type: 'button', className: 'dtp-panel-tab', role: 'tab',
                'aria-selected': view === mode, 'data-active': view === mode ? '' : undefined,
                onClick: () => setView(mode),
              }, tt(t, 'view.' + mode))),
            ),
            view === 'raw' ? h('div', { className: 'dtp-panel-note' }, tt(t, 'view.rawNote')) : null,
            view === 'evidence' && ledger !== undefined ? h('div', { className: 'dtp-panel-note' }, tt(t, 'evidence.planVersion', { v: ledger.planVersion })) : null,
            diagnostic !== undefined && (view === 'progress' || view === 'steps') ? h('div', { className: 'dtp-panel-debug' }, tt(t, 'diag.local')) : null,
            diagnostic !== undefined && diagnostic.budgetExhausted === true && (view === 'progress' || view === 'steps')
              ? h('div', { className: 'dtp-diag-error' }, tt(t, 'diag.budget'))
              : null,
            view === 'evidence'
              ? (ledger === undefined
                ? h('div', { className: 'dtp-panel-empty' }, tt(t, 'evidence.empty'))
                : h('div', { className: 'dtp-evidence-list' }, evidenceCards))
              : (view === 'raw'
                ? (workSteps.length === 0
                  ? h('div', { className: 'dtp-panel-empty' }, tt(t, 'tab.empty'))
                  : h('div', { className: 'dtp-raw-steps' }, workSteps.map(renderWorkStep)))
                : (steps.length === 0
                  ? h('div', { className: 'dtp-panel-empty' }, tt(t, 'tab.empty'))
                  : h('div', { className: 'dtp-cards' }, cards))),
          ),
        )
      }
    }

    /** The tab chip's icon and label. */
    function NodeTabTitle(props) {
      return h(
        'span',
        { style: { display: 'inline-flex', alignItems: 'center', gap: '5px', minWidth: 0 } },
        h(ProgressGlyph, { size: 14 }),
        h('span', null, tt(props.t, 'tab.title')),
      )
    }

    /** The section icon in DSH Settings, addressed by the matching settings.section id. */
    function SettingsIcon(props) {
      const size = props !== null && props !== undefined && Number.isFinite(Number(props.size))
        ? Number(props.size) : 16
      return h(ProgressGlyph, {
        size,
        className: props !== null && props !== undefined ? props.className : undefined,
      })
    }

    /**
     * The progress glyph in a completed turn's action row. It is shown only
     * after the reply is final, only on the latest turn, and sits after the
     * context action and before the branch action (a high slot order).
     */
    function makeFooterNodeAction(useJudgements, sessions, openNodes, useSimple) {
      return function FooterNodeAction(props) {
        const t = props.t
        const sessionId = props.sessionId
        const judgements = useJudgements(sessionId)
        const simpleSettings = useSimple()
        const state = React.useSyncExternalStore(
          listener => (sessions !== null && sessions !== undefined && sessions.list !== null
            && sessions.list !== undefined && typeof sessions.list.subscribe === 'function'
            ? sessions.list.subscribe(listener)
            : () => {}),
          () => (sessions !== null && sessions !== undefined && sessions.list !== null
            && sessions.list !== undefined && typeof sessions.list.getSnapshot === 'function'
            ? sessions.list.getSnapshot()
            : undefined),
        )
        const [turn, setTurn] = React.useState(null)
        const anchor = React.useCallback(node => {
          if (node === null || node === undefined) return
          const holder = typeof node.closest === 'function' ? node.closest('[data-turn-tail]') : null
          setTurn(holder !== null ? holder.getAttribute('data-turn-tail') : null)
        }, [])
        const summary = state !== null && state !== undefined && state.byId !== undefined
          ? state.byId[sessionId]
          : undefined
        const live = state !== null && state !== undefined && state.projectionsBySession !== undefined
          && state.projectionsBySession[sessionId] !== undefined
          ? state.projectionsBySession[sessionId].values
          : undefined
        const raw = live !== undefined && live.taskProgress !== undefined
          ? live.taskProgress
          : summary !== undefined && summary.projectionValues !== undefined
            ? summary.projectionValues.taskProgress
            : undefined
        const progress = mergeJudgement(
          raw,
          judgements !== null && judgements !== undefined && judgements.sessions !== undefined
            ? judgements.sessions[sessionId]
            : undefined,
          Date.now(),
        )
        const simple = simpleOf(judgements, sessionId, progress, simpleSettings, Date.now())
        const known = sessionId !== undefined && progress !== undefined && progress !== null
          && progress.done === true && turn !== null && String(turn) === String(progress.turn) && !simple
        return h(
          React.Fragment,
          null,
          h('style', { key: 'dtp-footer-style' }, FOOTER_CSS),
          withTooltip(tt(t, 'footer.view'), h(
            'button',
            {
              key: 'dtp-footer-node',
              ref: anchor,
              type: 'button',
              className: 'dtp-footer-action',
              style: known ? undefined : { display: 'none' },
              'aria-label': tt(t, 'footer.view'),
              onClick: event => {
                event.preventDefault()
                event.stopPropagation()
                openNodes(sessionId)
              },
            },
            h(ProgressGlyph, { size: 17 }),
          ), 'bottom'),
        )
      }
    }

    return {
      inject: ['slots', 'locale', 'sessions', 'sidebarRightTabs', 'sidebarRight', 'layout'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, DICT), 'dsh-task-progress: dictionaries')
        const judgements = createJudgementStore(JUDGE_URL)
        const subscriptions = new Map()
        const subscribeFor = sessionId => {
          const key = typeof sessionId === 'string' && sessionId !== '' ? sessionId : ''
          if (!subscriptions.has(key)) subscriptions.set(key, listener => judgements.subscribe(listener, key || undefined))
          return subscriptions.get(key)
        }
        const useJudgements = sessionId => React.useSyncExternalStore(subscribeFor(sessionId), judgements.getSnapshot)
        const styleStore = createStyleStore()
        const useStyle = () => React.useSyncExternalStore(styleStore.subscribe, styleStore.getSnapshot)
        const simpleStore = createSimpleStore()
        const useSimple = () => React.useSyncExternalStore(simpleStore.subscribe, simpleStore.getSnapshot)
        const debugStore = createDebugStore()
        const useDebug = () => React.useSyncExternalStore(debugStore.subscribe, debugStore.getSnapshot)
        const subscribeLocale = typeof ctx.locale.subscribe === 'function'
          ? listener => ctx.locale.subscribe(listener)
          : () => () => {}
        const readLocale = () => {
          try {
            const snapshot = typeof ctx.locale.getLocale === 'function'
              ? ctx.locale.getLocale()
              : (typeof ctx.locale.getSnapshot === 'function' ? ctx.locale.getSnapshot() : undefined)
            if (snapshot !== null && snapshot !== undefined && typeof snapshot.active === 'string' && snapshot.active !== '') {
              return snapshot.active
            }
          } catch {}
          return language()
        }
        const useLocaleId = () => React.useSyncExternalStore(subscribeLocale, readLocale)
        // Keep the Host sweep in step with the Settings thresholds from the first
        // render on, so a simple turn never spends an evaluation token.
        syncSimpleSettings(simpleStore.getSnapshot())
        const t = typeof ctx.locale.bind === 'function' ? ctx.locale.bind(NS) : (key, params) => tt(null, key, params)
        const ProgressDock = makeProgressDock(useJudgements, useStyle, useSimple)
        const RowTrailing = makeRowTrailing(ctx.sessions, useJudgements, useStyle, useSimple)
        const SettingsPage = makeSettingsPage(styleStore, useStyle, useJudgements, simpleStore, useSimple, debugStore, useDebug, useLocaleId)
        const NodePanel = makeNodePanel(useJudgements, ctx.sessions, useDebug)
        const openNodePanel = sessionId => {
          try { ctx.layout.openRightbar(true, false) } catch {}
          let attempts = 0
          const tryOpen = () => {
            try { ctx.sidebarRight.openTabIn(sessionId, 'task-progress', {}) } catch {}
            attempts += 1
            const tabs = ctx.sidebarRight.openTabs !== undefined
              && typeof ctx.sidebarRight.openTabs.getSnapshot === 'function'
              ? ctx.sidebarRight.openTabs.getSnapshot()
              : []
            const opened = Array.isArray(tabs) && tabs.some(tab => tab !== null && tab !== undefined
              && tab.sessionId === sessionId && tab.kind === 'task-progress')
            if (!opened && attempts < 6) setTimeout(tryOpen, 120)
          }
          tryOpen()
        }
        const FooterNodeAction = makeFooterNodeAction(useJudgements, ctx.sessions, openNodePanel, useSimple)
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock',
          id: 'task-progress',
          order: 10,
          locale: NS,
        }, ProgressDock))
        ctx.slots.inject('sidebar.session.row.trailing', () => ctx.slots.register({
          name: 'sidebar.session.row.trailing',
          id: 'task-progress',
          order: 50,
          locale: NS,
        }, RowTrailing))
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'task-progress',
          order: 60,
          label: () => tt(null, 'settings.title'),
          locale: NS,
        }, SettingsPage))
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: 'task-progress',
          kind: 'task-progress',
          title: () => tt(t, 'tab.title'),
          keepMounted: true,
        }), 'dsh-task-progress: node tab type')
        ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: 'task-progress',
          locale: NS,
          inject: sessionId => ({ sessionId }),
        }, NodePanel))
        ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab.title',
          key: 'task-progress',
          locale: NS,
        }, NodeTabTitle))
        ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
          name: 'conversation.chat.assistant-actions',
          id: 'task-progress',
          order: 1000,
          locale: NS,
          inject: sessionId => ({ sessionId }),
        }, FooterNodeAction))
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'task-progress',
          order: 60,
          locale: NS,
        }, SettingsIcon))
      },
    }
  },
})
