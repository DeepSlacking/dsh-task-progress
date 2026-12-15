/**
 * Per-Agent tool registry for DSH's current `ctx.tools.include()` API.
 *
 * DSH 0.2.3-alpha.2 removed `ctx.tools.register(tool, { when })`; tool
 * providers now include an `AgentToolRegistry` in `ctx.tools` and call
 * `set(agent, names)` when that Agent's visibility changes. This package is
 * loaded from a linked workspace directory and intentionally has no bare
 * `@deepseek-ai/*` imports, so this is the same small, scope-gated registry
 * contract implemented locally for `ctx.tools.include()`.
 */

/**
 * Create a registry whose unscoped view lists every definition and whose
 * per-Agent view lists only names added with `set(agent, names)`.
 * @returns a registry usable with `ctx.tools.include()` plus `set()`.
 */
export function createAgentToolRegistry() {
  const tools = new Map()
  /** @type {WeakMap<object, ReadonlySet<string>>} */
  const added = new WeakMap()

  return {
    /**
     * Register one tool definition. The last disposer removes this exact entry.
     * @param {{ name: string }} tool - tool definition.
     * @returns {() => void} disposer.
     */
    register(tool) {
      if (tools.has(tool.name)) throw new Error(`tool "${tool.name}" is already registered`)
      tools.set(tool.name, tool)
      return () => {
        if (tools.get(tool.name) === tool) tools.delete(tool.name)
      }
    },

    /**
     * Read one tool as a scope sees it. Omit `scope` for the unscoped catalog
     * view; pass an Agent to apply that Agent's added-name set.
     * @param {string} name - tool name.
     * @param {object} [scope] - viewing Agent.
     * @returns {unknown} the definition, or undefined when hidden.
     */
    get(name, scope) {
      if (scope !== undefined && added.get(scope)?.has(name) !== true) return undefined
      return tools.get(name)
    },

    /**
     * List tools as a scope sees them, in registration order.
     * @param {object} [scope] - viewing Agent.
     * @returns {readonly unknown[]} visible tool definitions.
     */
    getAll(scope) {
      const all = [...tools.values()]
      if (scope === undefined) return all
      const names = added.get(scope)
      return names === undefined ? [] : all.filter(tool => names.has(tool.name))
    },

    /**
     * Replace the tools one exact Agent may see. Unknown names fail like the
     * Harness `AgentToolRegistry`.
     * @param {object} agent - exact Agent whose set changes.
     * @param {readonly string[]} names - registered names to expose.
     * @returns {void}
     */
    set(agent, names) {
      for (const name of names) {
        if (!tools.has(name)) throw new Error(`cannot add unregistered tool "${name}" to an Agent`)
      }
      added.set(agent, new Set(names))
    },
  }
}
