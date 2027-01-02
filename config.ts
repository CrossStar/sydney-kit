export const footerConfig = { warningPercent: 80, errorPercent: 90, shortContextWidth: 65, barWidthThreshold: 85, barCells: 10, indent: 2, icons: { model: '\uf2db', effort: '\uf0e7', context: '\uf1c0', folder: '\uf07c', branch: '\ue0a0' } };
// Entry selection controls which modules load; these legacy switches still gate each module's features.
export const features = { footer: true, compact: true, userMessage: true, appearance: true, diff: true, pasteImage: true, sessions: true, models: true, compactStyle: true, ephemeral: true, context: true, cd: true, secrets: true };
export const highlighting = { theme: 'github-dark-dimmed', preload: ['typescript','tsx','javascript','json','python','markdown','bash','powershell','yaml'], aliases: {ts:'typescript',js:'javascript',py:'python',md:'markdown',ps1:'powershell',pwsh:'powershell',sh:'bash',shell:'bash',yml:'yaml'} as Record<string,string>, maxChars: 200000, maxLineChars: 2000, cacheEntries: 64 };
export const diffs = { sideBySide: false, previewLineChars: 300, parsedCacheEntries: 16, sideBySideMinWidth: 72, contextLines: 4, wordCompareLimit: 10000 };
// cursor.mode 'terminal': the terminal draws the cursor (Pi's hardware cursor is turned on for this session), so terminal
// effects apply, e.g. Tern's rounded block, smooth blink and glide. The plugin asks for a blinking or steady block
// (DECSCUSR) and, when color is a '#rrggbb' color, sets its color (OSC 12), restoring both on exit.
// color '' (default): no color of its own, the cursor is reverse video (the terminal's default cursor in terminal mode).
// cursor.mode 'drawn': the plugin draws a colored block in the text (square; color may also be a theme token such as
// 'accent'); blinking is redrawn every blinkMs, solid while typing and after blinkIdleMs without input.
export const appearance = { cursor: { enabled: true, mode: 'terminal' as 'terminal' | 'drawn', color: '', blink: true, blinkMs: 530, blinkIdleMs: 15000 }, boxedEditor: true, borderColor: 'borderMuted' as const, statusLabels: { working: 'Working…', thinking: 'Thinking…', responding: 'Responding…', tools: 'Running tools…' }, frameIntervalMs: 90, maxHighlightChars: 80000 };
export const pasteImage = { shortcut: 'alt+v' as const, directory: '~/.pi/agent/sydney-kit/clipboard', retentionDays: 7, maxEdge: 2000, processTimeoutMs: 8000, cleanupIntervalMs: 3600000, maxFileBytes: 50 * 1024 * 1024, bridgePort: 7395, bridgeSocket: '/tmp/sydney-kit-{user}.sock', bridgeTimeoutMs: 30000,
  // Kitty clipboard protocol: read the clipboard through the terminal (works over SSH). pasteEvents turns the terminal's own paste key into image paste.
  osc5522: { enabled: true, pasteEvents: true, queryTimeoutMs: 1500, readTimeoutMs: 30000 } };
export const models = { shortcut: 'alt+m' as const, recentLimit: 8, fetchTimeoutMs: 15000, probeTimeoutMs: 45000, keepBackups: 10 };
// Ephemeral sessions (adapted from pi-ephemeral): /ephemeral or the shortcut toggles; the indicator shows in the footer status line.
export const ephemeral = { shortcut: 'alt+e' as const, indicator: '\uf1f8' };
// /context: widget above the editor. Grid of cols×rows cells (each ≈ window/cells tokens). detailLimit: items per category
// shown by plain /context (0 = summary only; /context all always lists everything); fewer when the terminal is short.
// reservedRows keeps that many terminal rows for the editor and footer.
export const context = { cols: 20, rows: 10, used: '■', free: '□', reserve: '▨', detailLimit: 0, reservedRows: 8 };
// /secret: a one-time token for a bash command's secrets is valid this long (the command fetches them at start).
export const secrets = { tokenTtlMs: 60000 };
// /cd: directory completions shown for the argument.
export const cd = { completionLimit: 30 };
export const session = { autoName: true, transcriptChars: 12000, timeoutMs: 15000 };
export const messageRules = { top: '▔', bottom: '▁' };
// enabled is the default until /compact-style saves a choice. groupHead + groupTail must be below maxGroup.
export const compactStyle = { enabled: false, maxGroup: 6, groupHead: 2, groupTail: 2, memberLimit: 512 };
export const compact = {
  showExpandedArgs: false,
  nameWidth: 7, editPreviewLines: 6, errorLines: 3, filePreviewLines: 5,
  icons: { success: '✓', failure: '✗', mutation: '✎', running: '…', cancelled: '■' },
  mutationTools: ['edit', 'write', 'apply_patch'],
  indent: '    ', ellipsis: '…',
  aliases: { powershell: 'ps', pwsh: 'ps' } as Record<string, string>,
};
