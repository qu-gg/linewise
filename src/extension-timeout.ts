// Node timers clamp longer delays, so this is the practical maximum rather than a true no-timeout.
// Kept free of vscode imports so tests can read it before the VSCode loader is registered.
export const EXTENSION_HANDLER_TIMEOUT_MS = 2_147_483_647;
