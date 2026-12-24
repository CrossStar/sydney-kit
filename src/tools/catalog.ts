/** Tool-name helpers. Only Pi's built-in tools are known by name; other extensions' formats are never parsed. */
export const toolBase = (name: string) => name.replace(/-/g, '_').split(/\.|__/).pop()!;

/** Pi's built-in tools (core, not extensions). sydney-kit restyles these deliberately. */
export const BUILTIN_TOOLS = new Set(['read', 'bash', 'powershell', 'edit', 'write', 'grep', 'find', 'ls']);
