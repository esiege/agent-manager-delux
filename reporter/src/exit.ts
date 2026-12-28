// How agentctl ends: by itself, once its connections are closed.

/** How long something left open (a timer, a socket) can keep agentctl running after its work is done. */
export const EXIT_GRACE_MS = 3000;

/**
 * Ends the process with `code` once nothing is left to do. Calling process.exit right after a network
 * call crashed Node on Windows while it was still closing the connection ("Assertion failed:
 * !(handle->flags & UV_HANDLE_CLOSING)"), so a command that had worked looked failed. What's still
 * open after the grace is cut off, so a command never hangs over it.
 */
export function endWith(code: number, graceMs = EXIT_GRACE_MS): void {
  process.exitCode = code;
  setTimeout(() => process.exit(code), graceMs).unref();
}
